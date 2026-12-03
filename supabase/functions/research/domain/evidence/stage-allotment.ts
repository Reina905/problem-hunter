import type { SessionStatus } from "@problem-hunter/contracts";

export interface Allotment {
  readonly queries: number;
  readonly extractions: number;
  readonly analyses: number;
  readonly sources: number;
}

export type ResearchStageKey = Exclude<SessionStatus, "pending" | "completed" | "failed">;
export type AllotmentKey = ResearchStageKey | "reserve";

/** The Scope_Limits fields that are divided among stages. */
export interface AllotmentLimits {
  readonly maxQueries: number;
  readonly maxExtractions: number;
  readonly maxAnalyses: number;
  readonly maxSources: number;
}

/**
 * Integer weights of Decision D3, in table order (ties in remainders resolve by this order).
 * At the reference limits (24 queries, 20 extractions, 16 analyses, 40 sources) they
 * reproduce the reference table exactly. The Reserve is an ordinary entry.
 */
export const ALLOTMENT_WEIGHTS: Readonly<Record<AllotmentKey, Allotment>> = {
  audience_research: { queries: 4, extractions: 0, analyses: 1, sources: 6 },
  pain_discovery: { queries: 6, extractions: 6, analyses: 3, sources: 10 },
  pain_validation: { queries: 2, extractions: 2, analyses: 2, sources: 4 },
  market_research: { queries: 6, extractions: 6, analyses: 3, sources: 12 },
  market_gap_analysis: { queries: 2, extractions: 0, analyses: 1, sources: 2 },
  opportunity_generation: { queries: 0, extractions: 0, analyses: 2, sources: 0 },
  opportunity_evaluation: { queries: 0, extractions: 0, analyses: 1, sources: 0 },
  evidence_audit: { queries: 2, extractions: 4, analyses: 2, sources: 2 },
  reserve: { queries: 2, extractions: 2, analyses: 1, sources: 4 },
};

const KEYS = Object.keys(ALLOTMENT_WEIGHTS) as readonly AllotmentKey[];

/** Floor plus largest-remainder distribution. Zero weights stay zero; the sum equals `limit`. */
function distribute(limit: number, weights: readonly number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (total === 0) return weights.map(() => 0);

  const shares = weights.map((weight) => Math.floor((safeLimit * weight) / total));
  const remainders = weights.map((weight, index) => ({
    index,
    remainder: safeLimit * weight - (shares[index] ?? 0) * total,
  }));
  let leftover = safeLimit - shares.reduce((sum, share) => sum + share, 0);
  const ranked = remainders
    .filter((entry) => (weights[entry.index] ?? 0) > 0)
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const entry of ranked) {
    if (leftover <= 0) break;
    shares[entry.index] = (shares[entry.index] ?? 0) + 1;
    leftover -= 1;
  }
  return shares;
}

export function computeAllotments(
  limits: AllotmentLimits,
): Readonly<Record<AllotmentKey, Allotment>> {
  const queries = distribute(
    limits.maxQueries,
    KEYS.map((key) => ALLOTMENT_WEIGHTS[key].queries),
  );
  const extractions = distribute(
    limits.maxExtractions,
    KEYS.map((key) => ALLOTMENT_WEIGHTS[key].extractions),
  );
  const analyses = distribute(
    limits.maxAnalyses,
    KEYS.map((key) => ALLOTMENT_WEIGHTS[key].analyses),
  );
  const sources = distribute(
    limits.maxSources,
    KEYS.map((key) => ALLOTMENT_WEIGHTS[key].sources),
  );

  const result = {} as Record<AllotmentKey, Allotment>;
  KEYS.forEach((key, index) => {
    result[key] = {
      queries: queries[index] ?? 0,
      extractions: extractions[index] ?? 0,
      analyses: analyses[index] ?? 0,
      sources: sources[index] ?? 0,
    };
  });
  return result;
}
