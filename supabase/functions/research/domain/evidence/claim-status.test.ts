// Feature: evidence-and-opportunities, Property 6: Claim status derivation follows the ordered rules and never verifies without accessible support
// Validates: Requirements 15.8, 20.7, 20.11
import {
  AUDIT_STATUSES,
  CLAIM_TYPES,
  EXCERPT_ORIGINS,
  SOURCE_ACCESSIBILITY,
  type AuditStatus,
  type ClaimType,
} from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  deriveClaimStatus,
  type ClaimStatusInput,
  type ClaimSupport,
  type ExcerptJudgment,
} from "./claim-status.ts";

const JUDGMENTS: readonly ExcerptJudgment[] = [
  "entails",
  "partially_supports",
  "does_not_support",
  "contradicts",
];

/** Builds a support on its own source; distinct ids give distinct, independent sources. */
const support = (id: string, over: Partial<ClaimSupport> = {}): ClaimSupport => ({
  source: {
    sourceId: id,
    contentHash: `hash-${id}`,
    canonicalUrl: `https://example.com/${id}`,
    content: null,
    excerpts: [`unique wording that only appears within source ${id} alpha beta gamma`],
  },
  accessibility: "accessible",
  excerptOrigin: "extracted_content",
  excerptVerified: true,
  judgment: "entails",
  ...over,
});

const claim = (over: Partial<ClaimStatusInput> = {}): ClaimStatusInput => ({
  claimType: "fact",
  minIndependentSources: 1,
  verificationComplete: true,
  supports: [],
  ...over,
});

describe("deriveClaimStatus fixed table", () => {
  const table: readonly { name: string; input: ClaimStatusInput; expected: AuditStatus }[] = [
    {
      name: "incomplete verification is needs_review",
      input: claim({ verificationComplete: false, supports: [support("a")] }),
      expected: "needs_review",
    },
    {
      name: "incomplete verification wins over a contradiction",
      input: claim({
        verificationComplete: false,
        supports: [support("a", { judgment: "contradicts" })],
      }),
      expected: "needs_review",
    },
    {
      name: "verified: fact, accessible, extracted, entailing, enough independent sources",
      input: claim({ minIndependentSources: 2, supports: [support("a"), support("b")] }),
      expected: "verified",
    },
    {
      name: "contradicted wins over verified inputs",
      input: claim({ supports: [support("a"), support("b", { judgment: "contradicts" })] }),
      expected: "contradicted",
    },
    {
      name: "contradiction on an inaccessible source does not contradict",
      input: claim({
        supports: [support("a", { judgment: "contradicts", accessibility: "inaccessible" })],
      }),
      expected: "unsupported",
    },
    {
      name: "contradiction with an unverified excerpt does not contradict",
      input: claim({
        supports: [support("a", { judgment: "contradicts", excerptVerified: false })],
      }),
      expected: "unsupported",
    },
    {
      name: "verified inputs on inaccessible sources are needs_review, not verified",
      input: claim({ supports: [support("a", { accessibility: "inaccessible" })] }),
      expected: "needs_review",
    },
    {
      name: "verified-looking input mixed with inaccessible support stays below verified when short",
      input: claim({
        minIndependentSources: 2,
        supports: [support("a"), support("b", { accessibility: "inaccessible" })],
      }),
      expected: "partially_supported",
    },
    {
      name: "unchecked source cannot verify",
      input: claim({ supports: [support("a", { accessibility: "unchecked" })] }),
      expected: "partially_supported",
    },
    {
      name: "snippet-only support cannot verify",
      input: claim({ supports: [support("a", { excerptOrigin: "search_snippet" })] }),
      expected: "partially_supported",
    },
    {
      name: "two copies of one article count once",
      input: claim({
        minIndependentSources: 2,
        supports: [
          support("a"),
          support("b", { source: { ...support("b").source, contentHash: "hash-a" } }),
        ],
      }),
      expected: "partially_supported",
    },
    {
      name: "partial judgment is partially_supported",
      input: claim({ supports: [support("a", { judgment: "partially_supports" })] }),
      expected: "partially_supported",
    },
    {
      name: "unverified excerpt does not count as support",
      input: claim({ supports: [support("a", { excerptVerified: false })] }),
      expected: "unsupported",
    },
    {
      name: "non-supporting judgment is unsupported",
      input: claim({ supports: [support("a", { judgment: "does_not_support" })] }),
      expected: "unsupported",
    },
    { name: "no supports is unsupported", input: claim(), expected: "unsupported" },
  ];

  it.each(table)("$name", ({ input, expected }) => {
    expect(AUDIT_STATUSES).toContain(expected);
    expect(deriveClaimStatus(input)).toBe(expected);
  });

  it("produces each of the five audit statuses", () => {
    const produced = new Set(table.map(({ input }) => deriveClaimStatus(input)));
    expect([...produced].sort()).toEqual([...AUDIT_STATUSES].sort());
  });
});

describe("deriveClaimStatus claim types", () => {
  it.each(CLAIM_TYPES)("%s with fully qualifying support", (claimType: ClaimType) => {
    const status = deriveClaimStatus(claim({ claimType, supports: [support("a")] }));
    expect(status).toBe(claimType === "fact" ? "verified" : "partially_supported");
  });

  it("requires minIndependentSources independent sources", () => {
    expect(
      deriveClaimStatus(
        claim({ minIndependentSources: 3, supports: [support("a"), support("b")] }),
      ),
    ).toBe("partially_supported");
  });
});

describe("deriveClaimStatus never verifies without accessible support", () => {
  it("verifies only a verified, entailing, extracted, accessible fact over every combination", () => {
    for (const claimType of CLAIM_TYPES) {
      for (const accessibility of SOURCE_ACCESSIBILITY) {
        for (const excerptOrigin of EXCERPT_ORIGINS) {
          for (const judgment of JUDGMENTS) {
            for (const excerptVerified of [true, false]) {
              const status = deriveClaimStatus(
                claim({
                  claimType,
                  supports: [
                    support("a", { accessibility, excerptOrigin, judgment, excerptVerified }),
                  ],
                }),
              );
              const qualifies =
                claimType === "fact" &&
                accessibility === "accessible" &&
                excerptOrigin === "extracted_content" &&
                judgment === "entails" &&
                excerptVerified;
              expect(status === "verified").toBe(qualifies);
            }
          }
        }
      }
    }
  });

  it("never verifies with empty support", () => {
    for (const claimType of CLAIM_TYPES) {
      expect(deriveClaimStatus(claim({ claimType }))).not.toBe("verified");
    }
  });
});
