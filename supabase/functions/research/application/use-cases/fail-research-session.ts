import { FailureCodeSchema } from "@problem-hunter/contracts";
import type { FailureCode, SessionView } from "@problem-hunter/contracts";
import { ACTIVE_STATUS_COUNT, isTerminalStatus } from "../../domain/lifecycle.ts";
import type { Principal } from "../../domain/principal.ts";
import type { ResearchSession } from "../../domain/research-session.ts";
import { ApplicationError } from "../errors.ts";
import type { Clock } from "../ports/clock.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import { toSessionView } from "../session-view.ts";

export interface FailOutcome {
  readonly outcome: "failed" | "already_terminal";
  readonly session: SessionView;
}

export interface FailResearchSessionDeps {
  repo: ResearchSessionRepository;
  clock: Clock;
}

export function makeFailResearchSession(
  deps: FailResearchSessionDeps,
): (sessionId: string, code: FailureCode, principal: Principal) => Promise<FailOutcome> {
  return async function failSession(sessionId, code, principal) {
    if (principal.kind !== "system") throw new ApplicationError("FORBIDDEN");
    if (!FailureCodeSchema.safeParse(code).success) {
      throw new ApplicationError("VALIDATION_FAILED");
    }

    let current: ResearchSession | null = await deps.repo.findById(sessionId);
    if (!current) throw new ApplicationError("NOT_FOUND");

    // Each lost race means a concurrent Advance moved the status strictly
    // forward, so ACTIVE_STATUS_COUNT attempts bound the loop (Req 12.12).
    for (let attempt = 0; attempt < ACTIVE_STATUS_COUNT; attempt++) {
      if (isTerminalStatus(current.status)) {
        return { outcome: "already_terminal", session: toSessionView(current) };
      }
      const result = await deps.repo.conditionalUpdateStatus(
        sessionId,
        current.status,
        { status: "failed", failure: { code, failedAtStatus: current.status } },
        deps.clock.now(),
      );
      if (result.applied) {
        return { outcome: "failed", session: toSessionView(result.session) };
      }
      current = result.session ?? (await deps.repo.findById(sessionId));
      if (!current) throw new ApplicationError("NOT_FOUND");
    }
    throw new ApplicationError("INTERNAL_ERROR");
  };
}
