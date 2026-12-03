import { z } from "zod";
import {
  ClaimTypeSchema,
  CoverageSchema,
  EVIDENCE_EXCERPT_CEILING,
  EvidenceClassSchema,
  ExcerptOriginSchema,
  PricingStatusSchema,
} from "@problem-hunter/contracts";
import { noUrl, noUrlDeep } from "../shared/no-url.ts";

/**
 * Market Hunter Output_Schemas (Requirements 9.4, 9.9, 16.4, 17.2).
 * Strict objects, bounded strings and arrays, no URL-bearing field, `schemaVersion` and
 * `insufficientEvidence` on every output. Sources are cited only by Source_Handle (S01, ...),
 * pain points by P01, ..., competitors by C01, ... in the prompt parts.
 */

export const COMPETITORS_SCHEMA_VERSION = 1;
export const MARKET_GAPS_SCHEMA_VERSION = 1;

export const MAX_COMPETITORS_PER_OUTPUT = 20;
export const MAX_COVERAGES_PER_COMPETITOR = 10;
export const MAX_STATEMENTS_PER_COMPETITOR = 12;
export const MAX_EVIDENCE_PER_ITEM = 12;
export const MAX_REFS_PER_STATEMENT = 6;
export const MAX_GAPS_PER_OUTPUT = 10;
export const MAX_CLAIMS_PER_GAP_OUTPUT = 30;

const shortText = noUrl(z.string().trim().min(1).max(200));
const longText = noUrl(z.string().trim().min(1).max(1000));
const statementText = noUrl(z.string().trim().min(1).max(500));
const name = noUrl(z.string().trim().min(1).max(120));
const excerptText = noUrl(z.string().min(1).max(EVIDENCE_EXCERPT_CEILING));

const sourceHandle = z.string().regex(/^S\d{2,4}$/);
const painPointHandle = z.string().regex(/^P\d{2,4}$/);
const competitorHandle = z.string().regex(/^C\d{2,4}$/);

/** Evidence cited by handle with a verbatim excerpt. The handler verifies it before persistence. */
export const MarketEvidenceSchema = z
  .object({
    handle: sourceHandle,
    excerpt: excerptText,
    origin: ExcerptOriginSchema,
    class: EvidenceClassSchema,
  })
  .strict();
export type MarketEvidence = z.infer<typeof MarketEvidenceSchema>;

/** How well one competitor addresses one pain point. */
export const CompetitorCoverageSchema = z
  .object({
    painPoint: painPointHandle,
    coverage: CoverageSchema,
    limitationNote: noUrl(z.string().trim().min(1).max(500)).nullable(),
  })
  .strict();

/** A statement about a competitor. `evidenceRefs` are indices into the competitor's `evidence`. */
export const CompetitorStatementSchema = z
  .object({
    kind: z.enum(["pricing", "feature", "limitation", "business_model"]),
    text: statementText,
    type: ClaimTypeSchema,
    evidenceRefs: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(MAX_EVIDENCE_PER_ITEM - 1),
      )
      .min(1)
      .max(MAX_REFS_PER_STATEMENT),
  })
  .strict();

export const CompetitorItemSchema = z
  .object({
    name,
    type: z.enum(["direct", "indirect"]),
    summary: longText.nullable(),
    features: z.array(shortText).max(15),
    businessModel: shortText.nullable(),
    limitations: z.array(statementText).max(15),
    /** `unavailable` requires a null `pricingText`. `documented` requires a text. Never zero. */
    pricingStatus: PricingStatusSchema,
    pricingText: noUrl(z.string().trim().min(1).max(300)).nullable(),
    coverage: z.array(CompetitorCoverageSchema).min(1).max(MAX_COVERAGES_PER_COMPETITOR),
    evidence: z.array(MarketEvidenceSchema).max(MAX_EVIDENCE_PER_ITEM),
    statements: z.array(CompetitorStatementSchema).max(MAX_STATEMENTS_PER_COMPETITOR),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (item.pricingStatus === "documented" && item.pricingText === null) {
      ctx.addIssue({
        code: "custom",
        path: ["pricingText"],
        message: "documented pricing requires a text",
      });
    }
    if (item.pricingStatus === "unavailable" && item.pricingText !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["pricingText"],
        message: "unavailable pricing must be null",
      });
    }
    item.statements.forEach((statement, statementIndex) => {
      statement.evidenceRefs.forEach((ref, refIndex) => {
        if (ref >= item.evidence.length) {
          ctx.addIssue({
            code: "custom",
            path: ["statements", statementIndex, "evidenceRefs", refIndex],
            message: "evidence reference out of range",
          });
        }
      });
    });
  });
export type CompetitorItem = z.infer<typeof CompetitorItemSchema>;

export const CompetitorsOutputSchema = noUrlDeep(
  z
    .object({
      schemaVersion: z.literal(COMPETITORS_SCHEMA_VERSION),
      insufficientEvidence: z.boolean(),
      competitors: z.array(CompetitorItemSchema).max(MAX_COMPETITORS_PER_OUTPUT),
    })
    .strict(),
);
export type CompetitorsOutput = z.infer<typeof CompetitorsOutputSchema>;

/** A claim supporting a gap. It is always an interpretation, never a fact (Requirement 17.3). */
export const GapClaimSchema = z
  .object({
    statement: statementText,
    type: z.literal("interpretation"),
    evidence: z.array(MarketEvidenceSchema).min(1).max(MAX_EVIDENCE_PER_ITEM),
  })
  .strict();

export const MarketGapItemSchema = z
  .object({
    painPoint: painPointHandle,
    title: noUrl(z.string().trim().min(1).max(200)),
    description: longText,
    /** Indices into the output's `claims`. At least one (Requirement 17.2). */
    claimRefs: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(MAX_CLAIMS_PER_GAP_OUTPUT - 1),
      )
      .min(1)
      .max(6),
    /** Competitors whose documented limitation the gap rests on. */
    competitors: z.array(competitorHandle).max(10),
  })
  .strict();
export type MarketGapItem = z.infer<typeof MarketGapItemSchema>;

export const MarketGapsOutputSchema = noUrlDeep(
  z
    .object({
      schemaVersion: z.literal(MARKET_GAPS_SCHEMA_VERSION),
      insufficientEvidence: z.boolean(),
      claims: z.array(GapClaimSchema).max(MAX_CLAIMS_PER_GAP_OUTPUT),
      gaps: z.array(MarketGapItemSchema).max(MAX_GAPS_PER_OUTPUT),
    })
    .strict()
    .superRefine((output, ctx) => {
      const seen = new Set<string>();
      output.gaps.forEach((gap, gapIndex) => {
        // At most one gap per pain point (Requirement 17.5).
        if (seen.has(gap.painPoint)) {
          ctx.addIssue({
            code: "custom",
            path: ["gaps", gapIndex, "painPoint"],
            message: "duplicate gap for a pain point",
          });
        }
        seen.add(gap.painPoint);
        gap.claimRefs.forEach((ref, refIndex) => {
          if (ref >= output.claims.length) {
            ctx.addIssue({
              code: "custom",
              path: ["gaps", gapIndex, "claimRefs", refIndex],
              message: "claim reference out of range",
            });
          }
        });
      });
    }),
);
export type MarketGapsOutput = z.infer<typeof MarketGapsOutputSchema>;
