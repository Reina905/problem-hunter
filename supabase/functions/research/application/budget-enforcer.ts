export type BudgetCounter = "query" | "extraction" | "analysis";
export type BudgetLimitName = "maxQueries" | "maxExtractions" | "maxAnalyses";

const LIMIT_NAME_BY_COUNTER: Readonly<Record<BudgetCounter, BudgetLimitName>> = {
  query: "maxQueries",
  extraction: "maxExtractions",
  analysis: "maxAnalyses",
};

/** Raised when a reservation is refused; names the Scope_Limits limit that was reached (12.2). */
export class BudgetExceededError extends Error {
  readonly limitName: BudgetLimitName;

  constructor(limitName: BudgetLimitName) {
    super(`Research budget exhausted: ${limitName}`);
    this.name = "BudgetExceededError";
    this.limitName = limitName;
  }
}

/**
 * Counter Port over `research_progress`. One call is one atomic conditional
 * increment (reserve_budget, ID5): it increments the matching counter only
 * while it is below `limit` and reports whether it did. A refusal changes
 * nothing. There is deliberately no release operation: a reservation is spent
 * once the request is sent, even if the request fails (12.7).
 *
 * The `maxSources` cap is not a counter here: the Research_Pool refuses to add
 * a Pool_Source at the cap and always accepts an already-pooled URL (12.5).
 */
export interface ProgressCounterPort {
  tryReserve(sessionId: string, counter: BudgetCounter, limit: number): Promise<boolean>;
}

export interface BudgetEnforcer {
  /** Atomic reservation; throws BudgetExceededError with no side effect on refusal (12.2). */
  reserve(sessionId: string, counter: BudgetCounter, limit: number): Promise<void>;
}

export function makeBudgetEnforcer(counters: ProgressCounterPort): BudgetEnforcer {
  return {
    async reserve(sessionId, counter, limit): Promise<void> {
      const granted = await counters.tryReserve(sessionId, counter, limit);
      if (!granted) throw new BudgetExceededError(LIMIT_NAME_BY_COUNTER[counter]);
    },
  };
}
