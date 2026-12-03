import { z } from "zod";
import { SCORE_DIMENSIONS, ScoreDimensionSchema } from "@problem-hunter/contracts";
import { noUrl, noUrlDeep } from "../shared/no-url.ts";
/**
 * Opportunity Architect Output_Schemas (Requirements 9.4, 9.9, 18.3, 18.5, 18.7, 18.8, 18.12).
 * Strict objects, bounded strings and arrays, no URL-bearing field, `schemaVersion` and
 * `insufficientEvidence` on every output. The prompt parts name persisted rows by handle:
 * pain points P01, ..., claims L01, ..., competitors C01, ..., market gaps G01, ...,
 * opportunities O01, ... (evaluation only). No source is cited here: opportunities rely on
 * existing Claims, and the model never reads search results or extracted content.
 * Scores are AI estimates; the handler later overrides `frequency` and `competition` and
 * nulls unsupported dimensions (Requirements 18.10, 18.11).
 */
export const OPPORTUNITY_GENERATION_SCHEMA_VERSION = 1;
export const OPPORTUNITY_EVALUATION_SCHEMA_VERSION = 1;
export const MAX_OPPORTUNITIES_PER_OUTPUT = 30;
export const MAX_OPPORTUNITIES_PER_PAIN_POINT_OUTPUT = 10;
export const MAX_HYPOTHESES_PER_OPPORTUNITY = 8;
export const MAX_RELIES_ON_PER_KIND = 20;
export const MAX_EVALUATED_OPPORTUNITIES_PER_OUTPUT = 30;
const shortText = noUrl(z.string().trim().min(1).max(300));
const mediumText = noUrl(z.string().trim().min(1).max(600));
const longText = noUrl(z.string().trim().min(1).max(2000));
const name = noUrl(z.string().trim().min(1).max(120));
const painPointHandle = z.string().regex(/^P\d{2,4}$/);
const claimHandle = z.string().regex(/^L\d{2,4}$/);
const competitorHandle = z.string().regex(/^C\d{2,4}$/);
const gapHandle = z.string().regex(/^G\d{2,4}$/);
const opportunityHandle = z.string().regex(/^O\d{2,4}$/);
/** Persona shape of `PersonaViewSchema`. The domain `validatePersona` still decides acceptance (18.6). */
export const PersonaOutputSchema = z
  .object({
    label: z.literal("ai_synthesized"),
    descriptiveLabel: shortText,
    summary: noUrl(z.string().trim().min(1).max(1000)),
    goals: z.array(shortText).max(20),
    frustrations: z.array(shortText).max(20),
    currentWorkarounds: z.array(shortText).max(20),
  })
  .strict();
export type PersonaOutput = z.infer<typeof PersonaOutputSchema>;
/** Existing rows an opportunity relies on, by handle. The handler discards an item with an unknown handle. */
export const ReliesOnSchema = z
  .object({
    claims: z.array(claimHandle).max(MAX_RELIES_ON_PER_KIND),
    competitors: z.array(competitorHandle).max(MAX_RELIES_ON_PER_KIND),
    gaps: z.array(gapHandle).max(MAX_RELIES_ON_PER_KIND),
  })
  .strict();
export const HYPOTHESIS_KINDS = [
  "pricing",
  "monetization",
  "differentiation",
  "go_to_market",
] as const;
export const HypothesisKindSchema = z.enum(HYPOTHESIS_KINDS);
/** An unverified statement. It is never a fact (Requirement 18.4); the handler persists it as a Claim of this type. */
export const OpportunityHypothesisSchema = z
  .object({
    kind: HypothesisKindSchema,
    statement: noUrl(z.string().trim().min(1).max(500)),
    type: z.enum(["hypothesis", "estimate"]),
  })
  .strict();
export type OpportunityHypothesis = z.infer<typeof OpportunityHypothesisSchema>;
export const OpportunityItemSchema = z
  .object({
    painPoint: painPointHandle,
    name,
    description: longText,
    targetCustomers: longText,
    proposedSolution: longText,
    valueProposition: longText,
    mainFeatures: z.array(shortText).min(1).max(15),
    differentiation: longText,
    businessModel: longText,
    monetizationStrategy: longText,
    pricingHypotheses: longText,
    goToMarketStrategy: longText,
    initialReleaseScope: longText,
    preliminaryFeasibility: longText,
    risksAndAssumptions: z.array(mediumText).min(1).max(15),
    successMetrics: z.array(shortText).min(1).max(15),
    reliesOn: ReliesOnSchema,
    hypotheses: z.array(OpportunityHypothesisSchema).max(MAX_HYPOTHESES_PER_OPPORTUNITY),
    persona: PersonaOutputSchema,
  })
  .strict();
export type OpportunityItem = z.infer<typeof OpportunityItemSchema>;
export const OpportunityGenerationOutputSchema = noUrlDeep(
  z
    .object({
      schemaVersion: z.literal(OPPORTUNITY_GENERATION_SCHEMA_VERSION),
      insufficientEvidence: z.boolean(),
      opportunities: z.array(OpportunityItemSchema).max(MAX_OPPORTUNITIES_PER_OUTPUT),
    })
    .strict()
    .superRefine((output, ctx) => {
      const perPainPoint = new Map<string, number>();
      output.opportunities.forEach((item, index) => {
        const count = (perPainPoint.get(item.painPoint) ?? 0) + 1;
        perPainPoint.set(item.painPoint, count);
        if (count > MAX_OPPORTUNITIES_PER_PAIN_POINT_OUTPUT) {
          ctx.addIssue({
            code: "custom",
            path: ["opportunities", index, "painPoint"],
            message: "too many opportunities for a pain point",
          });
        }
      });
    }),
);
export type OpportunityGenerationOutput = z.infer<typeof OpportunityGenerationOutputSchema>;
/**
 * One Score_Dimension: an integer 0 to 100 or null (Requirement 18.9), with a rationale and the
 * Claims it relies on. Every value is an AI estimate (label `ai_estimate`, applied by the handler).
 */
export const DimensionScoreSchema = z
  .object({
    dimension: ScoreDimensionSchema,
    value: z.number().int().min(0).max(100).nullable(),
    rationale: noUrl(z.string().trim().min(1).max(600)).nullable(),
    claims: z.array(claimHandle).max(MAX_RELIES_ON_PER_KIND),
  })
  .strict()
  .superRefine((score, ctx) => {
    if (score.value !== null && score.rationale === null) {
      ctx.addIssue({
        code: "custom",
        path: ["rationale"],
        message: "a non-null score requires a rationale",
      });
    }
  });
export type DimensionScore = z.infer<typeof DimensionScoreSchema>;
export const OpportunityEvaluationItemSchema = z
  .object({
    opportunity: opportunityHandle,
    scores: z.array(DimensionScoreSchema).max(SCORE_DIMENSIONS.length),
  })
  .strict()
  .superRefine((item, ctx) => {
    const seen = new Set<string>();
    item.scores.forEach((score, index) => {
      if (seen.has(score.dimension)) {
        ctx.addIssue({
          code: "custom",
          path: ["scores", index, "dimension"],
          message: "duplicate dimension",
        });
      }
      seen.add(score.dimension);
    });
  });
export type OpportunityEvaluationItem = z.infer<typeof OpportunityEvaluationItemSchema>;
export const OpportunityEvaluationOutputSchema = noUrlDeep(
  z
    .object({
      schemaVersion: z.literal(OPPORTUNITY_EVALUATION_SCHEMA_VERSION),
      insufficientEvidence: z.boolean(),
      evaluations: z
        .array(OpportunityEvaluationItemSchema)
        .max(MAX_EVALUATED_OPPORTUNITIES_PER_OUTPUT),
    })
    .strict()
    .superRefine((output, ctx) => {
      const seen = new Set<string>();
      output.evaluations.forEach((item, index) => {
        if (seen.has(item.opportunity)) {
          ctx.addIssue({
            code: "custom",
            path: ["evaluations", index, "opportunity"],
            message: "duplicate opportunity",
          });
        }
        seen.add(item.opportunity);
      });
    }),
);
export type OpportunityEvaluationOutput = z.infer<typeof OpportunityEvaluationOutputSchema>;
