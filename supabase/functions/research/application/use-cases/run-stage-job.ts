import type { FailureCode } from "@problem-hunter/contracts";
import { isTerminalStatus } from "../../domain/lifecycle.ts";
import type { Principal } from "../../domain/principal.ts";
import type { AgentRunRepository } from "../ports/agent-run-repository.ts";
import type { Clock } from "../ports/clock.ts";
import type { JobRepository } from "../ports/job-repository.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import type {
  StageAbortSignal,
  StageContext,
  StageHandler,
  StageOutcome,
  StageServices,
} from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import type { HandlerRegistry } from "../handler-registry.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import {
  classifyStageFailure,
  decideRetry,
  StageTimeoutError,
  type StageErrorCode,
} from "../retry-policy.ts";
import { ProviderError } from "../provider-error.ts";
import type { makeAdvanceResearchSession } from "./advance-research-session.ts";
import type { makeFailResearchSession } from "./fail-research-session.ts";

/** The Stage_Runner always acts as the system, never on behalf of a caller (INT-1). */
const SYSTEM_PRINCIPAL: Principal = { kind: "system" };

export interface RunStageJobDeps {
  readonly sessionRepo: ResearchSessionRepository;
  readonly jobs: JobRepository;
  readonly agentRuns: AgentRunRepository;
  readonly handlers: HandlerRegistry;
  /** Binds the Facades, pool, and limiter to one session and stage. */
  readonly servicesFactory: (sessionId: string, stage: ResearchStage) => StageServices;
  readonly advance: ReturnType<typeof makeAdvanceResearchSession>;
  readonly fail: ReturnType<typeof makeFailResearchSession>;
  readonly clock: Clock;
  readonly settings: Pick<PipelineSettings, "job" | "scopeLimits">;
  /** Receives identifiers and kinds only, never values. */
  readonly log?: (entry: StageRunLogEntry) => void;
}

export type StageRunLogEntry =
  | {
      readonly event: "agent_run_record_failed";
      readonly operation: "finish";
      readonly sessionId: string;
      readonly stage: ResearchStage;
    }
  | {
      /**
       * One entry per failed stage attempt. Carries fixed codes and the error class name only:
       * never the error message, provider payload, configuration value, or credential.
       */
      readonly event: "stage_attempt_failed";
      readonly sessionId: string;
      readonly stage: ResearchStage;
      readonly attempt: number;
      readonly errorCode: StageErrorCode;
      readonly errorClass: string;
      readonly provider?: string;
      readonly providerCode?: string;
      readonly providerOperation?: string;
      readonly decision: "retry" | "fail";
    };

/** Reads only typed fields of a thrown value; the message is never read. */
function describeError(error: unknown): {
  readonly errorClass: string;
  readonly provider?: string;
  readonly providerCode?: string;
  readonly providerOperation?: string;
} {
  if (error instanceof ProviderError) {
    return {
      errorClass: "ProviderError",
      provider: error.provider,
      providerCode: error.code,
      providerOperation: error.operation,
    };
  }
  if (error instanceof Error) {
    // Constructor names are code identifiers, not data; cap the length defensively.
    return { errorClass: error.name.slice(0, 64) || "Error" };
  }
  return { errorClass: typeof error };
}

/** A job the Stage_Worker has already claimed; `leaseOwner` is the token it claimed with. */
export interface RunStageJobInput {
  readonly jobId: string;
  readonly sessionId: string;
  readonly stage: ResearchStage;
  /** The pgmq message of the job, whose visibility timeout a retry moves. */
  readonly messageId: string;
  readonly leaseOwner: string;
  /** The attempt number the claim produced. */
  readonly attempt: number;
  /** Fires when the worker invocation budget is spent. */
  readonly abortSignal: StageAbortSignal;
}

/**
 * `executed`: the stage finished and the session was advanced (or the advance was a
 * harmless duplicate). `continued` and `retried`: the job was re-queued. `failed`: the
 * job was failed. `skipped`: nothing ran, or another invocation owns the bookkeeping.
 */
export type RunStageJobResult = "executed" | "retried" | "failed" | "skipped" | "continued";

interface FailureOutcome {
  readonly failureCode: FailureCode;
  readonly errorCode: StageErrorCode;
}

/**
 * The Stage_Runner (Requirement 8). Each write to the job is conditional on the lease
 * owner, so a duplicate delivery or a worker whose lease was taken over applies no
 * bookkeeping; such a loser reports `skipped` and calls nothing further.
 */
export function makeRunStageJob(
  deps: RunStageJobDeps,
): (input: RunStageJobInput) => Promise<RunStageJobResult> {
  const { jobs, settings } = deps;

  async function failJobAndSession(
    input: RunStageJobInput,
    failure: FailureOutcome,
  ): Promise<RunStageJobResult> {
    const written = await jobs.failJob({
      jobId: input.jobId,
      leaseOwner: input.leaseOwner,
      failureCode: failure.failureCode,
      errorCode: failure.errorCode,
      now: deps.clock.now(),
    });
    if (!written.applied) return "skipped";
    // `already_terminal` is success (Requirement 10.8): the outcome is not inspected.
    await deps.fail(input.sessionId, failure.failureCode, SYSTEM_PRINCIPAL);
    return "failed";
  }

  async function requeue(
    input: RunStageJobInput,
    delaySeconds: number,
    errorCode: StageErrorCode | null,
    result: "retried" | "continued",
  ): Promise<RunStageJobResult> {
    const written = await jobs.requeueJob({
      jobId: input.jobId,
      leaseOwner: input.leaseOwner,
      messageId: input.messageId,
      delaySeconds,
      errorCode,
      now: deps.clock.now(),
    });
    return written.applied ? result : "skipped";
  }

  async function finishRun(
    input: RunStageJobInput,
    runId: string | null,
    status: "completed" | "failed",
    errorCode: StageErrorCode | null,
  ): Promise<void> {
    if (runId === null) return;
    try {
      await deps.agentRuns.finish({ runId, status, errorCode, now: deps.clock.now() });
    } catch {
      // Recording is auxiliary: a failed write must not change the stage outcome.
      deps.log?.({
        event: "agent_run_record_failed",
        operation: "finish",
        sessionId: input.sessionId,
        stage: input.stage,
      });
    }
  }

  /** Runs the handler; rejects with a StageTimeoutError as soon as the abort signal fires. */
  async function executeUnderBudget(
    handler: StageHandler,
    context: StageContext,
  ): Promise<StageOutcome> {
    const signal = context.abortSignal;
    if (signal.aborted) throw new StageTimeoutError();
    let onAbort: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new StageTimeoutError());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([handler.execute(context), aborted]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  function logStageFailure(
    input: RunStageJobInput,
    errorCode: StageErrorCode,
    error: unknown,
  ): void {
    if (deps.log === undefined) return;
    const decision = decideRetry(error, input.attempt, settings.job.maxAttempts, {
      retryBaseDelaySeconds: settings.job.retryBaseDelaySeconds,
      retryMaxDelaySeconds: settings.job.retryMaxDelaySeconds,
    });
    try {
      deps.log({
        event: "stage_attempt_failed",
        sessionId: input.sessionId,
        stage: input.stage,
        attempt: input.attempt,
        errorCode,
        ...describeError(error),
        decision: decision.action,
      });
    } catch {
      // Logging never changes the outcome of a stage.
    }
  }

  async function applyRetryPolicy(
    input: RunStageJobInput,
    error: unknown,
  ): Promise<RunStageJobResult> {
    const decision = decideRetry(error, input.attempt, settings.job.maxAttempts, {
      retryBaseDelaySeconds: settings.job.retryBaseDelaySeconds,
      retryMaxDelaySeconds: settings.job.retryMaxDelaySeconds,
    });
    if (decision.action === "retry") {
      return requeue(input, decision.delaySeconds, decision.errorCode, "retried");
    }
    return failJobAndSession(input, decision);
  }

  return async function runStageJob(input) {
    const { jobId, sessionId, stage } = input;
    const cancelJob = async (): Promise<RunStageJobResult> => {
      await jobs.cancelJob(jobId, input.leaseOwner, deps.clock.now());
      return "skipped";
    };

    // 8.1/8.2: re-read the stored session before any handler runs.
    const session = await deps.sessionRepo.findById(sessionId);
    if (session === null || isTerminalStatus(session.status)) return cancelJob();

    // 8.3: first-stage entry. `already_advanced` is success; the re-read below decides.
    if (stage === "audience_research" && session.status === "pending") {
      await deps.advance(sessionId, "pending", SYSTEM_PRINCIPAL);
    }

    // 8.4: a message for any stage other than the session's current one is stale.
    const current = await deps.sessionRepo.findById(sessionId);
    if (current === null || current.status !== stage) return cancelJob();

    // 9.4: no handler means no stage runs, and the session cannot reach `completed`.
    const handler = deps.handlers.get(stage);
    if (handler === null) {
      logStageFailure(
        input,
        "STAGE_INTERNAL_ERROR",
        Object.assign(new Error(), { name: "MissingStageHandler" }),
      );
      return failJobAndSession(input, {
        failureCode: "internal_error",
        errorCode: "STAGE_INTERNAL_ERROR",
      });
    }

    let runId: string | null = null;
    let outcome: StageOutcome;
    try {
      // 8.5, 8.14: one agent_runs row per attempt, with the handler's declared agent type.
      runId = await deps.agentRuns.start({
        sessionId,
        stage,
        agentType: handler.agentType,
        now: deps.clock.now(),
      });
      // 9.2/INT-2: the context carries no owner, credential, or Principal.
      outcome = await executeUnderBudget(handler, {
        sessionId,
        configuration: current.configuration,
        scopeLimits: settings.scopeLimits,
        abortSignal: input.abortSignal,
        attempt: input.attempt,
        services: deps.servicesFactory(sessionId, stage),
      });
    } catch (error) {
      // 8.10: no advance. 10: retry or fail, storing only fixed codes.
      const classification = classifyStageFailure(error);
      await finishRun(input, runId, "failed", classification.errorCode);
      logStageFailure(input, classification.errorCode, error);
      return applyRetryPolicy(input, error);
    }

    if (outcome === "continue") {
      await finishRun(input, runId, "completed", null);
      // 8.15: re-queue the same stage, bounded by max_attempts like any retry.
      if (input.attempt >= settings.job.maxAttempts) {
        return failJobAndSession(input, { failureCode: "timeout", errorCode: "STAGE_TIMEOUT" });
      }
      return requeue(input, 0, null, "continued");
    }

    // 8.6: the job is `completed` strictly before the session advances.
    const completed = await jobs.completeJob(jobId, input.leaseOwner, deps.clock.now());
    if (!completed.applied) return "skipped";
    await finishRun(input, runId, "completed", null);
    // 8.7/8.8/8.11: the Spec 02 use case requests the next stage; `already_advanced` is success.
    await deps.advance(sessionId, stage, SYSTEM_PRINCIPAL);
    return "executed";
  };
}
