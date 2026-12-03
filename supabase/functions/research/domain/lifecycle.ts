import { SessionStatusSchema } from "@problem-hunter/contracts";
import type { FailureCode, SessionStatus } from "@problem-hunter/contracts";
import type { ResearchSession } from "./research-session.ts";

/**
 * Session_Status values come from the contracts schema, in lifecycle order:
 * pending, the eight research stages, completed, failed.
 */
const ALL_STATUSES: readonly SessionStatus[] = SessionStatusSchema.options;

const FIRST_STAGE_INDEX = ALL_STATUSES.indexOf("pending") + 1;
const COMPLETED_INDEX = ALL_STATUSES.indexOf("completed");

/** The eight Research_Stage values in execution order. */
export const RESEARCH_STAGES: readonly SessionStatus[] = ALL_STATUSES.slice(
  FIRST_STAGE_INDEX,
  COMPLETED_INDEX,
);

/** Active statuses: `pending` plus the eight stages. */
const ACTIVE_STATUSES: readonly SessionStatus[] = ALL_STATUSES.slice(0, COMPLETED_INDEX);

export const ACTIVE_STATUS_COUNT = ACTIVE_STATUSES.length;

export type TransitionResult =
  | { readonly ok: true; readonly next: SessionStatus }
  | { readonly ok: false; readonly reason: "INVALID_TRANSITION" };

export type TransitionOutcome =
  | { readonly ok: true; readonly session: ResearchSession }
  | { readonly ok: false; readonly reason: "INVALID_TRANSITION" };

const INVALID = { ok: false, reason: "INVALID_TRANSITION" } as const;

export function isActiveStatus(status: SessionStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export function isTerminalStatus(status: SessionStatus): boolean {
  return !isActiveStatus(status);
}

/** pending -> first stage, stage[i] -> stage[i+1], last stage -> completed. */
export function nextAdvanceStatus(current: SessionStatus): TransitionResult {
  const index = ACTIVE_STATUSES.indexOf(current);
  if (index === -1) return INVALID;
  return { ok: true, next: ALL_STATUSES[ALL_STATUSES.indexOf(current) + 1] as SessionStatus };
}

export function canFail(current: SessionStatus): boolean {
  return isActiveStatus(current);
}

/** Advances the session one step. Returns a new value; never mutates `session`. */
export function transition(session: ResearchSession, now: Date): TransitionOutcome {
  const result = nextAdvanceStatus(session.status);
  if (!result.ok) return INVALID;
  return { ok: true, session: { ...session, status: result.next, failure: null, updatedAt: now } };
}

/** Fails the session, recording the status held before the change. */
export function fail(session: ResearchSession, code: FailureCode, now: Date): TransitionOutcome {
  if (!canFail(session.status)) return INVALID;
  return {
    ok: true,
    session: {
      ...session,
      status: "failed",
      failure: { code, failedAtStatus: session.status },
      updatedAt: now,
    },
  };
}
