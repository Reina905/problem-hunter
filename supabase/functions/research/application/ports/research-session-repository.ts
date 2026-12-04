import type { SessionStatus } from "@problem-hunter/contracts";
import type { FailureRecord } from "../../domain/failure.ts";
import type { Owner } from "../../domain/owner.ts";
import type { ResearchSession } from "../../domain/research-session.ts";

/**
 * Result of a conditional operation. A lost race is a value, never a thrown
 * error, and carries the current session (null when it does not exist) so
 * callers need no second read.
 */
export type ConditionalResult =
  | { readonly applied: true; readonly session: ResearchSession }
  | { readonly applied: false; readonly session: ResearchSession | null };

export type DeleteSessionOutcome = "deleted" | "not_found" | "active";

export interface ResearchSessionRepository {
  /** Atomically inserts only if the owner has fewer active sessions than `maxActiveForOwner`. */
  insertIfUnderActiveCap(
    session: ResearchSession,
    maxActiveForOwner: number,
  ): Promise<
    { readonly applied: true } | { readonly applied: false; readonly reason: "LIMIT_EXCEEDED" }
  >;

  findById(id: string): Promise<ResearchSession | null>;

  countActiveForOwner(owner: Owner): Promise<number>;

  /** Writes `next` only if the stored status still equals `expectedStatus`. */
  conditionalUpdateStatus(
    id: string,
    expectedStatus: SessionStatus,
    next: { readonly status: SessionStatus; readonly failure: FailureRecord | null },
    now: Date,
  ): Promise<ConditionalResult>;

  /** Writes `nextOwner` only if the stored owner still equals `expectedOwner`. */
  conditionalChangeOwner(
    id: string,
    expectedOwner: Owner,
    nextOwner: Owner,
    now: Date,
  ): Promise<ConditionalResult>;

  setSaved(id: string, isSaved: boolean, now: Date): Promise<ResearchSession | null>;
  /**
   * Permanently deletes the session with all its dependent rows, only when `userId` owns it
   * (a user, never an anonymous owner) and its status is terminal. A missing session and
   * another owner's session are both `not_found`. Atomic: a status change cannot race it.
   */
  deleteTerminalForUser(id: string, userId: string): Promise<DeleteSessionOutcome>;
}
