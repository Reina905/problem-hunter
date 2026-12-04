import type { SessionStatus } from "@problem-hunter/contracts";
import type {
  ConditionalResult,
  DeleteSessionOutcome,
  ResearchSessionRepository,
} from "../application/ports/research-session-repository.ts";
import type { FailureRecord } from "../domain/failure.ts";
import { isActiveStatus, isTerminalStatus } from "../domain/lifecycle.ts";
import { type Owner, sameOwner } from "../domain/owner.ts";
import { assertFailureInvariant, type ResearchSession } from "../domain/research-session.ts";

export type RepositoryOperationName =
  | "insertIfUnderActiveCap"
  | "findById"
  | "countActiveForOwner"
  | "conditionalUpdateStatus"
  | "conditionalChangeOwner"
  | "setSaved"
  | "deleteTerminalForUser";

/**
 * Failure injection points. `before` runs strictly before an operation's read
 * and is synchronous so it cannot open a gap. `after` runs strictly after the
 * write (also on not-applied branches) and may delay or throw.
 */
export interface FailureHooks {
  before(operation: RepositoryOperationName): void;
  after(operation: RepositoryOperationName): Promise<void> | void;
}

const noopHooks: FailureHooks = { before: () => {}, after: () => {} };

/**
 * In-memory double. Each conditional operation reads and writes inside one
 * synchronous block (no `await` between them), so concurrent calls started via
 * `Promise.all` cannot interleave there and no lock is needed.
 */
export class InMemoryResearchSessionRepository implements ResearchSessionRepository {
  readonly #sessions = new Map<string, ResearchSession>();
  readonly #hooks: FailureHooks;

  constructor(hooks: FailureHooks = noopHooks) {
    this.#hooks = hooks;
  }

  async insertIfUnderActiveCap(
    session: ResearchSession,
    maxActiveForOwner: number,
  ): Promise<
    { readonly applied: true } | { readonly applied: false; readonly reason: "LIMIT_EXCEEDED" }
  > {
    this.#hooks.before("insertIfUnderActiveCap");

    // --- synchronous compare-and-swap: no await until the end ---
    let result:
      { readonly applied: true } | { readonly applied: false; readonly reason: "LIMIT_EXCEEDED" };
    if (this.#countActive(session.owner) >= maxActiveForOwner) {
      result = { applied: false, reason: "LIMIT_EXCEEDED" };
    } else {
      if (this.#sessions.has(session.id)) {
        throw new Error("Duplicate session id");
      }
      assertFailureInvariant(session.status, session.failure);
      this.#sessions.set(session.id, session);
      result = { applied: true };
    }
    // --- end synchronous block ---

    await this.#hooks.after("insertIfUnderActiveCap");
    return result;
  }

  async findById(id: string): Promise<ResearchSession | null> {
    this.#hooks.before("findById");
    const found = this.#sessions.get(id) ?? null;
    await this.#hooks.after("findById");
    return found;
  }

  async countActiveForOwner(owner: Owner): Promise<number> {
    this.#hooks.before("countActiveForOwner");
    const count = this.#countActive(owner);
    await this.#hooks.after("countActiveForOwner");
    return count;
  }

  async conditionalUpdateStatus(
    id: string,
    expectedStatus: SessionStatus,
    next: { readonly status: SessionStatus; readonly failure: FailureRecord | null },
    now: Date,
  ): Promise<ConditionalResult> {
    this.#hooks.before("conditionalUpdateStatus");

    // --- synchronous compare-and-swap ---
    let result: ConditionalResult;
    const current = this.#sessions.get(id) ?? null;
    if (current === null || current.status !== expectedStatus) {
      result = { applied: false, session: current };
    } else {
      assertFailureInvariant(next.status, next.failure);
      const updated: ResearchSession = {
        ...current,
        status: next.status,
        failure: next.failure,
        updatedAt: now,
      };
      this.#sessions.set(id, updated);
      result = { applied: true, session: updated };
    }
    // --- end synchronous block ---

    await this.#hooks.after("conditionalUpdateStatus");
    return result;
  }

  async conditionalChangeOwner(
    id: string,
    expectedOwner: Owner,
    nextOwner: Owner,
    now: Date,
  ): Promise<ConditionalResult> {
    this.#hooks.before("conditionalChangeOwner");

    // --- synchronous compare-and-swap ---
    let result: ConditionalResult;
    const current = this.#sessions.get(id) ?? null;
    if (current === null || !sameOwner(current.owner, expectedOwner)) {
      result = { applied: false, session: current };
    } else {
      assertFailureInvariant(current.status, current.failure);
      const updated: ResearchSession = { ...current, owner: nextOwner, updatedAt: now };
      this.#sessions.set(id, updated);
      result = { applied: true, session: updated };
    }
    // --- end synchronous block ---

    await this.#hooks.after("conditionalChangeOwner");
    return result;
  }

  async setSaved(id: string, isSaved: boolean, now: Date): Promise<ResearchSession | null> {
    this.#hooks.before("setSaved");

    // --- synchronous read-write ---
    const current = this.#sessions.get(id) ?? null;
    let result: ResearchSession | null = null;
    if (current !== null) {
      assertFailureInvariant(current.status, current.failure);
      result = { ...current, isSaved, updatedAt: now };
      this.#sessions.set(id, result);
    }
    // --- end synchronous block ---

    await this.#hooks.after("setSaved");
    return result;
  }

  async deleteTerminalForUser(id: string, userId: string): Promise<DeleteSessionOutcome> {
    this.#hooks.before("deleteTerminalForUser");
    // --- synchronous check-and-delete ---
    const current = this.#sessions.get(id) ?? null;
    let outcome: DeleteSessionOutcome = "not_found";
    if (current !== null && current.owner.kind === "user" && current.owner.userId === userId) {
      if (isTerminalStatus(current.status)) {
        this.#sessions.delete(id);
        outcome = "deleted";
      } else {
        outcome = "active";
      }
    }
    // --- end synchronous block ---
    await this.#hooks.after("deleteTerminalForUser");
    return outcome;
  }

  #countActive(owner: Owner): number {
    let count = 0;
    for (const session of this.#sessions.values()) {
      if (sameOwner(session.owner, owner) && isActiveStatus(session.status)) count += 1;
    }
    return count;
  }
}
