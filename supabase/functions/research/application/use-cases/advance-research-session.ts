import type { SessionStatus, SessionView } from "@problem-hunter/contracts";
import { nextAdvanceStatus } from "../../domain/lifecycle.ts";
import type { Principal } from "../../domain/principal.ts";
import { ApplicationError } from "../errors.ts";
import type { Clock } from "../ports/clock.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import type { ResearchStage, StageScheduler } from "../ports/stage-scheduler.ts";
import { toSessionView } from "../session-view.ts";

export interface AdvanceOutcome {
  readonly outcome: "advanced" | "already_advanced";
  readonly session: SessionView;
}

export interface AdvanceResearchSessionDeps {
  repo: ResearchSessionRepository;
  scheduler: StageScheduler;
  clock: Clock;
}

/** Engine entry point: moves a session one step forward, only for the system principal. */
export function makeAdvanceResearchSession(
  deps: AdvanceResearchSessionDeps,
): (
  sessionId: string,
  expectedStatus: SessionStatus,
  principal: Principal,
) => Promise<AdvanceOutcome> {
  return async function advance(sessionId, expectedStatus, principal) {
    // Authorization first: no state is read or written for other principals (Req 8.3).
    if (principal.kind !== "system") throw new ApplicationError("FORBIDDEN");

    const move = nextAdvanceStatus(expectedStatus);
    if (!move.ok) throw new ApplicationError("INVALID_TRANSITION");

    const result = await deps.repo.conditionalUpdateStatus(
      sessionId,
      expectedStatus,
      { status: move.next, failure: null },
      deps.clock.now(),
    );

    if (!result.applied) {
      // Duplicate delivery (Req 12.4) or a concurrent fail got there first (Req 12.11):
      // change nothing, request no stage, report the current state.
      if (!result.session) throw new ApplicationError("NOT_FOUND");
      return { outcome: "already_advanced", session: toSessionView(result.session) };
    }

    // Completion requests no stage (Req 12.3).
    if (move.next !== "completed") {
      // Stage execution, retries and the failed-session check belong to Spec 04;
      // the status is already committed, so a scheduling failure is not reverted here.
      await deps.scheduler.requestStage(sessionId, move.next as ResearchStage);
    }
    return { outcome: "advanced", session: toSessionView(result.session) };
  };
}
