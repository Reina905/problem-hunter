import { LIMITATION_CODES } from "@problem-hunter/contracts";
import type { LimitationCode } from "@problem-hunter/contracts";

export { LIMITATION_CODES };
export type { LimitationCode };

export interface LimitationCount {
  readonly code: LimitationCode;
  readonly count: number;
}

/**
 * Per-stage tally of Research_Limitations: a fixed code and an integer count.
 * Discarded item text is never stored (Requirement 10.8).
 * The tally lives in memory for one handler attempt only. Counts from an attempt that is
 * interrupted before the stage finishes are lost, and the resumed attempt records its own
 * counts. This is accepted: limitations are advisory and must not block completion.
 */
export interface LimitationTally {
  add(code: LimitationCode, count?: number): void;
  count(code: LimitationCode): number;
  /** Codes with a positive count, in the fixed LIMITATION_CODES order. */
  toRecords(): readonly LimitationCount[];
}

export function makeLimitationTally(): LimitationTally {
  const counts = new Map<LimitationCode, number>();
  return {
    add(code, count = 1) {
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new RangeError("Limitation count must be a non-negative integer.");
      }
      if (count === 0) return;
      counts.set(code, (counts.get(code) ?? 0) + count);
    },
    count: (code) => counts.get(code) ?? 0,
    toRecords: () =>
      LIMITATION_CODES.filter((code) => (counts.get(code) ?? 0) > 0).map((code) => ({
        code,
        count: counts.get(code) ?? 0,
      })),
  };
}
