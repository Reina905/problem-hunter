import type { AuditStatus, ClaimType } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { deriveOpportunityStatus } from "./claim-status.ts";

type Pair = readonly [ClaimType, AuditStatus];

const toClaims = (pairs: readonly Pair[]) =>
  pairs.map(([claimType, status]) => ({ claimType, status }));

// Feature: evidence-and-opportunities, Property 7: Opportunity status derivation follows the ordered rules
// **Validates: Requirements 20.8**
describe("deriveOpportunityStatus", () => {
  describe("each rule", () => {
    it.each<[string, readonly Pair[], AuditStatus]>([
      [
        "any contradicted claim",
        [
          ["fact", "verified"],
          ["interpretation", "contradicted"],
        ],
        "contradicted",
      ],
      [
        "a fact in needs_review",
        [
          ["fact", "needs_review"],
          ["fact", "verified"],
        ],
        "needs_review",
      ],
      [
        "all facts verified, at least one fact",
        [
          ["fact", "verified"],
          ["fact", "verified"],
        ],
        "verified",
      ],
      [
        "all facts verified plus a non-fact unsupported",
        [
          ["fact", "verified"],
          ["hypothesis", "unsupported"],
        ],
        "verified",
      ],
      [
        "verified non-fact only (no facts)",
        [["interpretation", "verified"]],
        "partially_supported",
      ],
      ["partially_supported claim only", [["fact", "partially_supported"]], "partially_supported"],
      [
        "fact unsupported with a verified fact",
        [
          ["fact", "verified"],
          ["fact", "unsupported"],
        ],
        "partially_supported",
      ],
      [
        "only unsupported claims",
        [
          ["fact", "unsupported"],
          ["hypothesis", "unsupported"],
        ],
        "unsupported",
      ],
      ["no claims", [], "unsupported"],
      ["non-fact needs_review only", [["hypothesis", "needs_review"]], "unsupported"],
    ])("%s", (_name, pairs, expected) => {
      expect(deriveOpportunityStatus(toClaims(pairs))).toBe(expected);
    });
  });

  describe("rule-order conflicts", () => {
    it("contradicted wins over a fact in needs_review", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["fact", "needs_review"],
            ["fact", "contradicted"],
          ]),
        ),
      ).toBe("contradicted");
    });

    it("contradicted wins over all-verified facts", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["fact", "verified"],
            ["hypothesis", "contradicted"],
          ]),
        ),
      ).toBe("contradicted");
    });

    it("fact needs_review wins over verified facts", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["fact", "verified"],
            ["fact", "needs_review"],
          ]),
        ),
      ).toBe("needs_review");
    });

    it("fact needs_review wins over partially_supported", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["interpretation", "partially_supported"],
            ["fact", "needs_review"],
          ]),
        ),
      ).toBe("needs_review");
    });

    it("a non-fact needs_review does not block verified", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["fact", "verified"],
            ["interpretation", "needs_review"],
          ]),
        ),
      ).toBe("verified");
    });

    it("verified only applies when a fact exists", () => {
      expect(
        deriveOpportunityStatus(
          toClaims([
            ["estimate", "verified"],
            ["hypothesis", "verified"],
          ]),
        ),
      ).toBe("partially_supported");
    });
  });
});
