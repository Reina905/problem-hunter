import type { BudgetCounter, ProgressCounterPort } from "../application/budget-enforcer.ts";

export interface ProgressCounts {
  readonly queriesUsed: number;
  readonly extractionsUsed: number;
  readonly analysesUsed: number;
}

/**
 * In-memory ProgressCounterPort. The check and the increment run in one
 * synchronous block (a compare-and-swap), so concurrent reservations grant
 * exactly as many units as remain below the limit.
 */
export class InMemoryProgressCounter implements ProgressCounterPort {
  readonly #sessions = new Map<string, { query: number; extraction: number; analysis: number }>();

  /** Test-side stand-in for the research_progress row of a session. */
  createSession(sessionId: string): void {
    if (this.#sessions.has(sessionId)) throw new Error("Duplicate session id");
    this.#sessions.set(sessionId, { query: 0, extraction: 0, analysis: 0 });
  }

  tryReserve(sessionId: string, counter: BudgetCounter, limit: number): Promise<boolean> {
    const counts = this.#sessions.get(sessionId);
    if (counts === undefined) return Promise.reject(new Error("Unknown research session"));
    // --- synchronous compare-and-swap ---
    if (counts[counter] >= limit) return Promise.resolve(false);
    counts[counter] += 1;
    // --- end synchronous block ---
    return Promise.resolve(true);
  }

  counts(sessionId: string): ProgressCounts {
    const counts = this.#sessions.get(sessionId);
    if (counts === undefined) throw new Error("Unknown research session");
    return {
      queriesUsed: counts.query,
      extractionsUsed: counts.extraction,
      analysesUsed: counts.analysis,
    };
  }
}
