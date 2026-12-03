import { describe, expect, it } from "vitest";
import { computeAllotments } from "./stage-allotment.ts";
import type { Allotment, AllotmentKey } from "./stage-allotment.ts";

const REFERENCE = { maxQueries: 24, maxExtractions: 20, maxAnalyses: 16, maxSources: 40 };

// Reference table of Decision D3, written out literally (independent of ALLOTMENT_WEIGHTS).
const D3_TABLE: Record<AllotmentKey, Allotment> = {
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

const LIMIT_LIST = [
  REFERENCE,
  { maxQueries: 48, maxExtractions: 40, maxAnalyses: 32, maxSources: 80 },
  { maxQueries: 7, maxExtractions: 5, maxAnalyses: 3, maxSources: 11 }, // smaller than the stage count
  { maxQueries: 1, maxExtractions: 1, maxAnalyses: 1, maxSources: 1 },
  { maxQueries: 0, maxExtractions: 0, maxAnalyses: 0, maxSources: 0 },
  { maxQueries: 13, maxExtractions: 29, maxAnalyses: 8, maxSources: 57 },
];

const FIELDS: readonly (keyof Allotment)[] = ["queries", "extractions", "analyses", "sources"];
const LIMIT_FIELD: Record<keyof Allotment, keyof typeof REFERENCE> = {
  queries: "maxQueries",
  extractions: "maxExtractions",
  analyses: "maxAnalyses",
  sources: "maxSources",
};

// Feature: evidence-and-opportunities, Property 2: Allotments never exceed the Scope_Limits and reproduce the reference table
describe("computeAllotments", () => {
  it("returns exactly the Decision D3 table at the reference limits", () => {
    expect(computeAllotments(REFERENCE)).toEqual(D3_TABLE);
  });

  it.each(LIMIT_LIST)("sums (including Reserve) exactly to each limit: %j", (limits) => {
    const result = computeAllotments(limits);
    for (const field of FIELDS) {
      const sum = Object.values(result).reduce((total, entry) => total + entry[field], 0);
      expect(sum).toBe(limits[LIMIT_FIELD[field]]);
    }
  });

  it.each(LIMIT_LIST)("keeps zero-weight entries at zero: %j", (limits) => {
    const result = computeAllotments(limits);
    for (const key of Object.keys(D3_TABLE) as AllotmentKey[]) {
      for (const field of FIELDS) {
        if (D3_TABLE[key][field] === 0) expect(result[key][field]).toBe(0);
      }
    }
  });
});
