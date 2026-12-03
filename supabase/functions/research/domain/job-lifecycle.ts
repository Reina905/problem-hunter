import type { FailureCode } from "./failure.ts";

export const JOB_STATES = ["queued", "running", "completed", "failed", "cancelled"] as const;
export type JobState = (typeof JOB_STATES)[number];

const TERMINAL_JOB_STATES: ReadonlySet<JobState> = new Set(["completed", "failed", "cancelled"]);

export function isTerminalJobState(state: JobState): boolean {
  return TERMINAL_JOB_STATES.has(state);
}

export interface JobSnapshot {
  readonly state: JobState;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly finishedAt: Date | null;
  readonly failureCode: FailureCode | null;
}

export type JobEvent =
  | { readonly type: "claim"; readonly leaseOwner: string }
  | { readonly type: "lease_takeover"; readonly leaseOwner: string }
  | { readonly type: "complete" }
  | { readonly type: "schedule_retry" }
  | { readonly type: "fail"; readonly failureCode: FailureCode }
  | { readonly type: "cancel" };

export type JobTransitionRejection =
  "INVALID_TRANSITION" | "ATTEMPTS_EXHAUSTED" | "LEASE_NOT_EXPIRED";

export type JobTransitionResult =
  | { readonly ok: true; readonly job: JobSnapshot }
  | { readonly ok: false; readonly reason: JobTransitionRejection };

const reject = (reason: JobTransitionRejection): JobTransitionResult => ({ ok: false, reason });

/**
 * Pure. Never mutates `job`. `now` and `leaseSeconds` are supplied by the
 * caller so this module needs no Clock port and imports nothing outside
 * `domain/` and the contracts package.
 *
 * ATTEMPTS_EXHAUSTED rejects the claim or takeover (Requirement 5.4); the
 * caller then applies a `fail` event to produce the transition to `failed`.
 */
export function applyJobEvent(
  job: JobSnapshot,
  event: JobEvent,
  now: Date,
  leaseSeconds: number,
): JobTransitionResult {
  // Terminal states are absorbing (Requirement 5.3).
  if (isTerminalJobState(job.state)) return reject("INVALID_TRANSITION");

  switch (event.type) {
    case "claim": {
      if (job.state !== "queued") return reject("INVALID_TRANSITION");
      if (job.attempts + 1 > job.maxAttempts) return reject("ATTEMPTS_EXHAUSTED");
      return {
        ok: true,
        job: {
          ...job,
          state: "running",
          attempts: job.attempts + 1,
          leaseOwner: event.leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
        },
      };
    }
    case "lease_takeover": {
      if (job.state !== "running") return reject("INVALID_TRANSITION");
      if (job.leaseExpiresAt === null || job.leaseExpiresAt.getTime() > now.getTime()) {
        return reject("LEASE_NOT_EXPIRED");
      }
      if (job.attempts + 1 > job.maxAttempts) return reject("ATTEMPTS_EXHAUSTED");
      return {
        ok: true,
        job: {
          ...job,
          attempts: job.attempts + 1,
          leaseOwner: event.leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
        },
      };
    }
    case "complete": {
      if (job.state !== "running") return reject("INVALID_TRANSITION");
      return {
        ok: true,
        job: {
          ...job,
          state: "completed",
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: now,
        },
      };
    }
    case "schedule_retry": {
      if (job.state !== "running") return reject("INVALID_TRANSITION");
      return { ok: true, job: { ...job, state: "queued", leaseOwner: null, leaseExpiresAt: null } };
    }
    case "fail": {
      // A Failure_Code is required (Requirement 5.6); guard against untyped callers.
      if (!event.failureCode) return reject("INVALID_TRANSITION");
      return {
        ok: true,
        job: {
          ...job,
          state: "failed",
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: now,
          failureCode: event.failureCode,
        },
      };
    }
    case "cancel": {
      return {
        ok: true,
        job: {
          ...job,
          state: "cancelled",
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: now,
        },
      };
    }
  }
}

const PERMITTED_PAIRS: ReadonlySet<string> = new Set([
  "queued>running",
  "running>running",
  "running>completed",
  "running>queued",
  "running>failed",
  "queued>failed",
  "queued>cancelled",
  "running>cancelled",
]);

/**
 * Pair check (Requirement 5.9): is `(from, to)` one of the eight permitted
 * moves, ignoring event-level preconditions (attempts, lease expiry)?
 */
export function canTransition(from: JobState, to: JobState): boolean {
  return PERMITTED_PAIRS.has(`${from}>${to}`);
}
