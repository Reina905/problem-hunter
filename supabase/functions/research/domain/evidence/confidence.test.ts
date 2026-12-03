import { describe, expect, it } from "vitest";
import type { AuditStatus } from "@problem-hunter/contracts";
import {
  auditConfidence,
  auditStatusLevel,
  painPointConfidence,
  type ConfidenceLevel,
} from "./confidence.ts";

// Feature: evidence-and-opportunities, Property 5: Derived levels follow the fixed tables
// **Validates: Requirements 19.1, 19.2, 19.4**
describe("painPointConfidence", () => {
  it.each([
    [0, 0, false, "low"],
    [1, 3, false, "low"],
    [2, 1, false, "medium"],
    [2, 2, false, "medium"],
    [3, 1, false, "medium"],
    [3, 2, false, "high"],
    [6, 4, false, "high"],
    [3, 2, true, "low"],
    [6, 4, true, "low"],
    [2, 2, true, "low"],
  ] as const)("(%i, %i, contradicted=%s) is %s", (independent, types, contradicted, expected) => {
    expect(
      painPointConfidence({
        independentSourceCount: independent,
        sourceTypeCount: types,
        hasContradictedClaim: contradicted,
      }),
    ).toBe(expected);
  });
});

describe("auditConfidence", () => {
  const levels: readonly ConfidenceLevel[] = ["low", "medium", "high"];
  const statuses: readonly AuditStatus[] = [
    "verified",
    "partially_supported",
    "unsupported",
    "contradicted",
    "needs_review",
  ];
  const rank = { low: 0, medium: 1, high: 2 } as const;

  for (const level of levels) {
    for (const status of statuses) {
      it(`${level} + ${status} is the lower of the two`, () => {
        const mapped = auditStatusLevel(status);
        const expected = rank[level] <= rank[mapped] ? level : mapped;
        expect(auditConfidence(level, status)).toBe(expected);
        expect(rank[auditConfidence(level, status)]).toBeLessThanOrEqual(rank[level]);
        expect(rank[auditConfidence(level, status)]).toBeLessThanOrEqual(rank[mapped]);
      });
    }
  }

  it("maps statuses to the fixed levels", () => {
    expect(auditStatusLevel("verified")).toBe("high");
    expect(auditStatusLevel("partially_supported")).toBe("medium");
    expect(auditStatusLevel("unsupported")).toBe("low");
    expect(auditStatusLevel("contradicted")).toBe("low");
    expect(auditStatusLevel("needs_review")).toBe("low");
  });
});
