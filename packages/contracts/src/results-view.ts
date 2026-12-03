import { z } from "zod";

import {
  AuditStatusSchema,
  ClaimTypeSchema,
  CoverageSchema,
  EvidenceClassSchema,
  ExcerptOriginSchema,
  LevelSchema,
  LimitationCodeSchema,
  ObservedFrequencySchema,
  PricingStatusSchema,
  ScoreDimensionSchema,
  SourceAccessibilitySchema,
  StanceSchema,
  ValidationStatusSchema,
} from "./evidence-enums.ts";
import { SessionStatusSchema } from "./session-status.ts";
import { SessionViewSchema } from "./session-view.ts";
import { SourceTypeSchema } from "./source-type.ts";

/**
 * Response schemas of the eight Results_Routes. Every object is strict. No
 * schema defines a field for markup, an owner identifier, an anonymous
 * credential or its hash, checkpoint state, a query plan, prompt text, or cache
 * data. All text is plain text and must be rendered escaped.
 */

/** Fixed upper bound of an Excerpt; the configured maximum may not exceed it. */
export const EVIDENCE_EXCERPT_CEILING = 2000;

const id = z.string().uuid();
const isoDate = z.string().datetime();
const shortText = z.string().max(300);
const longText = z.string().max(2000);

/** Source links are shown to users, so only the http and https schemes are accepted. */
export const HttpUrlSchema = z
  .string()
  .max(2048)
  .regex(/^https?:\/\/[^\s/?#][^\s]*$/i, "must be an http or https URL");

export const ScoreDirectionSchema = z.enum(["higher_is_better", "higher_is_worse"]);
export type ScoreDirection = z.infer<typeof ScoreDirectionSchema>;

export const SourceRefSchema = z.strictObject({
  sourceId: id,
  sourceType: SourceTypeSchema,
  url: HttpUrlSchema,
  title: shortText.nullable(),
  publishedAt: isoDate.nullable(),
  collectedAt: isoDate,
  accessibility: SourceAccessibilitySchema,
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

export const EvidenceViewSchema = z.strictObject({
  evidenceId: id,
  excerpt: z.string().max(EVIDENCE_EXCERPT_CEILING),
  excerptOrigin: ExcerptOriginSchema,
  evidenceClass: EvidenceClassSchema,
  stance: StanceSchema.optional(),
  source: SourceRefSchema,
});
export type EvidenceView = z.infer<typeof EvidenceViewSchema>;

export const ClaimViewSchema = z.strictObject({
  claimId: id,
  statement: z.string().max(500),
  claimType: ClaimTypeSchema,
  auditStatus: AuditStatusSchema,
  minIndependentSources: z.number().int().positive(),
});
export type ClaimView = z.infer<typeof ClaimViewSchema>;

export const ConfidenceViewSchema = z.strictObject({
  level: LevelSchema,
  independentSourceCount: z.number().int().nonnegative(),
  sourceTypeCount: z.number().int().nonnegative(),
});
export type ConfidenceView = z.infer<typeof ConfidenceViewSchema>;

export const ScoreViewSchema = z.strictObject({
  dimension: ScoreDimensionSchema,
  value: z.number().int().min(0).max(100).nullable(),
  direction: ScoreDirectionSchema,
  rationale: longText.nullable(),
  label: z.literal("ai_estimate"),
});
export type ScoreView = z.infer<typeof ScoreViewSchema>;

export const SourceIndicatorSchema = z.strictObject({
  sourceCount: z.number().int().nonnegative(),
  sourceTypes: z.array(SourceTypeSchema).max(10),
});

export const OpportunityCardSchema = z.strictObject({
  opportunityId: id,
  painPointId: id,
  painPointTitle: shortText,
  name: shortText,
  shortDescription: z.string().max(500),
  auditStatus: AuditStatusSchema,
  sourceIndicator: SourceIndicatorSchema,
});
export type OpportunityCard = z.infer<typeof OpportunityCardSchema>;

export const IntensityViewSchema = z.strictObject({
  level: LevelSchema,
  label: z.literal("ai_estimate"),
});

export const PainPointSummarySchema = z.strictObject({
  painPointId: id,
  title: shortText,
  description: longText,
  category: z.string().max(60),
  observedFrequency: ObservedFrequencySchema,
  independentSourceCount: z.number().int().nonnegative(),
  estimatedIntensity: IntensityViewSchema.nullable(),
  confidence: ConfidenceViewSchema,
  validationStatus: ValidationStatusSchema,
  sourceTypes: z.array(SourceTypeSchema).max(10),
});
export type PainPointSummary = z.infer<typeof PainPointSummarySchema>;

/** Data of the `pain-points` route. */
export const PainPointListSchema = z.strictObject({
  painPoints: z.array(PainPointSummarySchema).max(100),
});
export type PainPointList = z.infer<typeof PainPointListSchema>;

/** Data of the `opportunities` route. */
export const OpportunityListSchema = z.strictObject({
  opportunities: z.array(OpportunityCardSchema).max(500),
});
export type OpportunityList = z.infer<typeof OpportunityListSchema>;

export const CompetitorViewSchema = z.strictObject({
  competitorId: id,
  name: shortText,
  competitorType: z.enum(["direct", "indirect"]),
  websiteUrl: HttpUrlSchema.nullable(),
  features: z.array(shortText).max(50),
  businessModel: shortText.nullable(),
  limitations: z.array(shortText).max(50),
  coverage: CoverageSchema,
  limitationNote: z.string().max(500).nullable(),
  /** `unavailable` means the price is unknown. It is never shown as empty or zero. */
  pricingStatus: PricingStatusSchema,
  pricing: shortText.nullable(),
  claims: z.array(ClaimViewSchema).max(100),
  sources: z.array(SourceRefSchema).max(100),
  sourceTypeCount: z.number().int().nonnegative(),
});
export type CompetitorView = z.infer<typeof CompetitorViewSchema>;

export const MarketGapViewSchema = z.strictObject({
  marketGapId: id,
  painPointId: id,
  title: shortText,
  description: longText,
  /** A Market_Gap is an interpretation, never a documented fact. */
  claims: z.array(ClaimViewSchema).max(100),
  sources: z.array(SourceRefSchema).max(100),
});
export type MarketGapView = z.infer<typeof MarketGapViewSchema>;

export const IndicatorViewSchema = z.strictObject({
  indicatorCode: z.string().max(60),
  countryCode: z.string().max(10),
  year: z.number().int().nullable(),
  /** Null means unavailable. It is never replaced by zero or an estimate. */
  value: z.number().nullable(),
  source: SourceRefSchema,
});

export const MarketContextViewSchema = z.strictObject({
  indicators: z.array(IndicatorViewSchema).max(50),
  claims: z.array(ClaimViewSchema).max(100),
});

export const CompetitorAnalysisViewSchema = z.strictObject({
  painPointId: id,
  summary: longText.nullable(),
  competitors: z.array(CompetitorViewSchema).max(50),
  marketGaps: z.array(MarketGapViewSchema).max(50),
});

export const MarketAnalysisViewSchema = z.strictObject({
  analyses: z.array(CompetitorAnalysisViewSchema).max(100),
  marketContext: MarketContextViewSchema.nullable(),
});
export type MarketAnalysisView = z.infer<typeof MarketAnalysisViewSchema>;

export const PainPointDetailSchema = z.strictObject({
  summary: PainPointSummarySchema,
  claims: z.array(ClaimViewSchema).max(200),
  evidence: z.array(EvidenceViewSchema).max(200),
  competitors: z.array(CompetitorViewSchema).max(50),
  marketGaps: z.array(MarketGapViewSchema).max(50),
  opportunities: z.array(OpportunityCardSchema).max(50),
});
export type PainPointDetail = z.infer<typeof PainPointDetailSchema>;

export const PersonaViewSchema = z.strictObject({
  label: z.literal("ai_synthesized"),
  descriptiveLabel: shortText,
  summary: z.string().max(1000),
  goals: z.array(shortText).max(20),
  frustrations: z.array(shortText).max(20),
  currentWorkarounds: z.array(shortText).max(20),
});
export type PersonaView = z.infer<typeof PersonaViewSchema>;

export const OpportunityDetailSchema = z.strictObject({
  opportunityId: id,
  painPointId: id,
  painPointTitle: shortText,
  name: shortText,
  description: longText,
  targetCustomers: longText,
  proposedSolution: longText,
  valueProposition: longText,
  mainFeatures: z.array(shortText).max(50),
  differentiation: longText,
  businessModel: longText,
  monetizationStrategy: longText,
  pricingHypotheses: longText,
  goToMarketStrategy: longText,
  initialReleaseScope: longText,
  preliminaryFeasibility: longText,
  risksAndAssumptions: z.array(shortText).max(50),
  successMetrics: z.array(shortText).max(50),
  auditStatus: AuditStatusSchema,
  persona: PersonaViewSchema.nullable(),
  scores: z.array(ScoreViewSchema).max(8),
  competitors: z.array(CompetitorViewSchema).max(50),
  marketGaps: z.array(MarketGapViewSchema).max(50),
  claims: z.array(ClaimViewSchema).max(200),
  evidence: z.array(EvidenceViewSchema).max(200),
});
export type OpportunityDetail = z.infer<typeof OpportunityDetailSchema>;

export const AuditClaimViewSchema = z.strictObject({
  claimId: id,
  auditStatus: AuditStatusSchema,
});

export const DependentSourceGroupSchema = z.strictObject({
  sourceIds: z.array(id).min(2).max(100),
});

export const DuplicateSourceSchema = z.strictObject({
  sourceId: id,
  duplicateOfSourceId: id,
});

/** The audit is an automated check. A `verified` status is not a guarantee. */
export const AuditViewSchema = z.strictObject({
  opportunityId: id,
  auditStatus: AuditStatusSchema,
  confidenceLevel: LevelSchema,
  findingCodes: z.array(z.string().max(60)).max(50),
  summary: z.string().max(1000),
  claims: z.array(AuditClaimViewSchema).max(200),
  duplicateSources: z.array(DuplicateSourceSchema).max(100),
  dependentSourceGroups: z.array(DependentSourceGroupSchema).max(100),
  contradictingEvidence: z.array(EvidenceViewSchema).max(200),
  sources: z.array(SourceRefSchema).max(200),
});
export type AuditView = z.infer<typeof AuditViewSchema>;

export const AudienceProfileViewSchema = z.strictObject({
  label: z.literal("ai_synthesized"),
  summary: longText,
  segments: z.array(shortText).max(20),
  communities: z.array(shortText).max(20),
  vocabulary: z.array(shortText).max(50),
  builtWithoutEvidence: z.boolean(),
});

export const LimitationViewSchema = z.strictObject({
  stage: z.string().max(60),
  code: LimitationCodeSchema,
  count: z.number().int().nonnegative(),
});

export const AuditStatusCountsSchema = z.strictObject({
  verified: z.number().int().nonnegative(),
  partially_supported: z.number().int().nonnegative(),
  unsupported: z.number().int().nonnegative(),
  contradicted: z.number().int().nonnegative(),
  needs_review: z.number().int().nonnegative(),
});

export const PainPointWithOpportunitiesSchema = z.strictObject({
  painPoint: PainPointSummarySchema,
  opportunities: z.array(OpportunityCardSchema).max(50),
});

export const ResultsOverviewSchema = z.strictObject({
  session: SessionViewSchema,
  audienceProfile: AudienceProfileViewSchema.nullable(),
  painPoints: z.array(PainPointWithOpportunitiesSchema).max(100),
  limitations: z.array(LimitationViewSchema).max(100),
  counts: z.strictObject({
    painPoints: z.number().int().nonnegative(),
    competitors: z.number().int().nonnegative(),
    opportunities: z.number().int().nonnegative(),
    claimsByAuditStatus: AuditStatusCountsSchema,
  }),
});
export type ResultsOverview = z.infer<typeof ResultsOverviewSchema>;

/** Page of Evidence_Records returned by the `evidence` route. */
export const EvidencePageSchema = z.strictObject({
  items: z.array(EvidenceViewSchema).max(1000),
  nextCursor: z.string().max(200).nullable(),
});
export type EvidencePage = z.infer<typeof EvidencePageSchema>;

/** Common envelope of every Results_Route response. */
export function ResultsEnvelopeSchema<T extends z.ZodType>(data: T) {
  return z.strictObject({
    sessionId: id,
    sessionStatus: SessionStatusSchema,
    resultsComplete: z.boolean(),
    data,
  });
}
