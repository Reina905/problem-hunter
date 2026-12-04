import type { SessionView } from "@problem-hunter/contracts";
import type { Principal } from "../../domain/principal.ts";
import { isTerminalStatus } from "../../domain/lifecycle.ts";
import type { FailOutcome } from "./fail-research-session.ts";

const SYSTEM_PRINCIPAL: Principal = { kind: "system" };

export interface CancelResearchSessionDeps {
  /** Authorizes the caller: throws NOT_FOUND for a missing or foreign session. */
  readonly getResearchStatus: (sessionId: string, principal: Principal) => Promise<SessionView>;
  readonly failResearchSession: (
    sessionId: string,
    code: "cancelled",
    principal: Principal,
  ) => Promise<FailOutcome>;
}

export interface CancelOutcome {
  readonly outcome: "cancelled" | "already_terminal";
  readonly session: SessionView;
}

/**
 * Stops a running research for its owner. Ownership is checked exactly like reading the status,
 * so a foreign session is indistinguishable from a missing one. The session ends as Failed with
 * the code `cancelled`; queued stage jobs see a terminal session and do nothing, and findings
 * persisted before the stop stay available. Stopping a finished research changes nothing.
 */
export function makeCancelResearchSession(
  deps: CancelResearchSessionDeps,
): (sessionId: string, principal: Principal) => Promise<CancelOutcome> {
  return async function cancel(sessionId, principal) {
    const session = await deps.getResearchStatus(sessionId, principal);
    if (isTerminalStatus(session.status)) return { outcome: "already_terminal", session };
    const result = await deps.failResearchSession(sessionId, "cancelled", SYSTEM_PRINCIPAL);
    return {
      outcome: result.outcome === "failed" ? "cancelled" : "already_terminal",
      session: result.session,
    };
  };
}
