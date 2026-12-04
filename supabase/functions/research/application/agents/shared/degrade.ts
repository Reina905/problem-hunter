import { BudgetExceededError } from "../../budget-enforcer.ts";
import { isMalformedModelOutput, ProviderError } from "../../provider-error.ts";
import type { AgentRuntime } from "./agent-runtime.ts";

/**
 * How a stage keeps going when one provider operation cannot give a usable answer.
 *
 * A research has eight stages and costs real provider credits. One malformed answer, one
 * refused budget reservation, or one provider outage on the final attempt must not throw away
 * the stages that already finished. Each rule below drops only the unit of work that failed,
 * records a Research_Limitation so the results page says the findings are partial, and lets
 * the stage finish with what it has. Anything else is rethrown to the stage retry policy.
 */

/** Provider errors that a later attempt may cure: the provider was busy, slow, or unreachable. */
export function isTransientProviderFailure(error: unknown): boolean {
  return (
    error instanceof ProviderError &&
    (error.code === "UNAVAILABLE" ||
      error.code === "RATE_LIMITED" ||
      error.code === "TIMEOUT" ||
      error.code === "NETWORK_ERROR")
  );
}

/** The session's search, extraction, or analysis budget refused a reservation. */
export function isBudgetRefusal(error: unknown): error is BudgetExceededError {
  return error instanceof BudgetExceededError;
}

function recordExhausted(runtime: AgentRuntime): void {
  if (runtime.limitations.count("allotment_exhausted") === 0) {
    runtime.limitations.add("allotment_exhausted");
  }
}

/**
 * An analysis that produced nothing usable. Returns what the stage does next, or `null` when
 * the error must propagate to the stage retry policy:
 *  - `skip`: the answer was malformed. A second answer breaks the same rules, so this unit is
 *    dropped and the next unit still runs;
 *  - `stop`: the budget refused the reservation, or the provider is down on the last attempt.
 *    The next unit would fail the same way, so the stage works with what it has.
 * A busy or unreachable provider on an earlier attempt returns `null`, so the stage retries.
 */
export function degradeAnalysis(error: unknown, runtime: AgentRuntime): "skip" | "stop" | null {
  if (isMalformedModelOutput(error)) {
    runtime.discard();
    return "skip";
  }
  if (isBudgetRefusal(error)) {
    recordExhausted(runtime);
    return "stop";
  }
  if (runtime.isLastAttempt && isTransientProviderFailure(error)) {
    runtime.limitations.add("stage_truncated");
    return "stop";
  }
  return null;
}

/**
 * A page extraction that failed.
 *  - `skip`: this page cannot be read (blocked or unsafe). Try the next page.
 *  - `stop`: no more extraction is possible in this stage. Work with the pages already read.
 * Any other failure is rethrown so the stage retries.
 */
export function onExtractionFailure(error: unknown, runtime: AgentRuntime): "skip" | "stop" {
  if (
    error instanceof ProviderError &&
    (error.code === "CONTENT_BLOCKED" || error.code === "UNSAFE_URL")
  ) {
    return "skip";
  }
  if (isBudgetRefusal(error)) {
    recordExhausted(runtime);
    return "stop";
  }
  if (runtime.isLastAttempt && isTransientProviderFailure(error)) {
    runtime.limitations.add("stage_truncated");
    return "stop";
  }
  throw error;
}

/**
 * A search that failed. Returns normally when the stage may stop searching and continue with
 * the sources it already has; rethrows when a later attempt should retry the stage.
 */
export function onSearchFailure(error: unknown, runtime: AgentRuntime): void {
  if (isBudgetRefusal(error)) {
    recordExhausted(runtime);
    return;
  }
  if (runtime.isLastAttempt && isTransientProviderFailure(error)) {
    runtime.limitations.add("stage_truncated");
    return;
  }
  throw error;
}
