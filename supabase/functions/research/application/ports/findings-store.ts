import {
  AuditStatusSchema,
  CoverageSchema,
  HttpUrlSchema,
  LevelSchema,
  ObservedFrequencySchema,
  PersonaViewSchema,
  PricingStatusSchema,
  ScoreDimensionSchema,
  SourceTypeSchema,
  ValidationStatusSchema,
} from "@problem-hunter/contracts";
import type {
  AuditStatus,
  ClaimType,
  Coverage,
  Level,
  LimitationCode,
  ObservedFrequency,
  PricingStatus,
  SourceType,
  ValidationStatus,
} from "@problem-hunter/contracts";
import { z } from "zod";
import type { StageCheckpoint } from "./checkpoint-store.ts";
import { ClaimInputSchema, EvidenceInputSchema } from "./evidence-store.ts";
import type { ResearchStage } from "./stage-scheduler.ts";

/**
 * Unit types of the Findings_Store.
 *
 * Placement note (task 6.1): the design places each unit type next to the handler
 * that creates it. A Port importing a handler module would make the Port depend on
 * `application/agents/`, and the handlers import the Ports, which forms a cycle.
 * The unit types are therefore defined here, in the Port module. Handlers import
 * them from this file and pass them through the Port.
 *
 * No unit carries a session identifier or a link target of another session. Link
 * targets (`painPointId`, `competitorIds`, ...) are identifiers that the store
 * resolves inside `sessionId`, so a foreign identifier is rejected, never trusted.
 * Evidence and claims are embedded and linked by index.
 */

const uuid = z.string().uuid();
const shortText = z.string().min(1).max(300);
const longText = z.string().min(1).max(2000);
const textList = (max: number) => z.array(shortText).max(max);
const evidenceList = z.array(EvidenceInputSchema).max(60);
const claimList = z.array(ClaimInputSchema).max(60);

/** A claim that cites no source: an estimate or a hypothesis of the Opportunity_Architect. */
export const UnsupportedClaimInputSchema = z
  .object({
    statement: z.string().min(1).max(500),
    claimType: z.enum(["estimate", "hypothesis"]),
  })
  .strict();
export type UnsupportedClaimInput = z.infer<typeof UnsupportedClaimInputSchema>;

export const AudienceUnitSchema = z
  .object({
    summary: longText,
    segments: textList(20),
    communities: textList(20),
    vocabulary: textList(50),
    queryPlan: z
      .array(
        z
          .object({
            stage: z.string().min(1).max(60),
            language: z.string().min(2).max(35),
            text: z.string().min(1).max(400),
            sourceType: SourceTypeSchema,
          })
          .strict(),
      )
      .max(40),
    marketPhrases: z
      .array(
        z
          .object({
            language: z.string().min(2).max(35),
            alternatives: textList(10),
            pricing: textList(10),
            complaints: textList(10),
          })
          .strict(),
      )
      .max(10),
    builtWithoutEvidence: z.boolean(),
  })
  .strict();
export type AudienceUnit = z.infer<typeof AudienceUnitSchema>;

export const PainPointUnitSchema = z
  .object({
    title: shortText,
    description: longText,
    affectedAudience: shortText,
    category: z.string().min(1).max(60),
    consequences: textList(20),
    currentSolutions: textList(20),
    evidence: evidenceList,
    claims: claimList,
  })
  .strict();
export type PainPointUnit = z.infer<typeof PainPointUnitSchema>;

export const ValidationUnitSchema = z
  .object({
    painPointId: uuid,
    /** AI estimate. Null when the model gave none. */
    estimatedIntensity: LevelSchema.nullable(),
    observedFrequency: ObservedFrequencySchema,
    validationStatus: ValidationStatusSchema.exclude(["candidate"]),
    independentSourceCount: z.number().int().nonnegative(),
    evidence: evidenceList,
    claims: claimList,
  })
  .strict();
export type ValidationUnit = z.infer<typeof ValidationUnitSchema>;

export const CompetitorUnitSchema = z
  .object({
    name: shortText,
    competitorType: z.enum(["direct", "indirect"]),
    websiteUrl: HttpUrlSchema.nullable(),
    features: textList(50),
    businessModel: shortText.nullable(),
    limitations: textList(50),
    pricingStatus: PricingStatusSchema,
    pricing: shortText.nullable(),
    /** One entry per Pain_Point the Competitor addresses. */
    painPointLinks: z
      .array(
        z
          .object({
            painPointId: uuid,
            coverage: CoverageSchema,
            limitationNote: z.string().max(500).nullable(),
            /** Competitor_Analysis summary for this Pain_Point, when one was produced. */
            analysisSummary: z.string().max(2000).nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    evidence: evidenceList,
    claims: claimList,
  })
  .strict()
  .refine((unit) => unit.pricingStatus !== "documented" || unit.pricing !== null, {
    message: "documented pricing requires a price",
    path: ["pricing"],
  });
export type CompetitorUnit = z.infer<typeof CompetitorUnitSchema>;

export const MarketContextUnitSchema = z
  .object({
    indicators: z
      .array(
        z
          .object({
            indicatorCode: z.string().min(1).max(60),
            countryCode: z.string().regex(/^[A-Z]{2,3}$/),
            year: z.number().int().nullable(),
            /** Null means unavailable. It is never replaced by zero or an estimate. */
            value: z.number().nullable(),
            sourceId: uuid,
          })
          .strict(),
      )
      .max(50),
    evidence: evidenceList,
    claims: claimList,
  })
  .strict();
export type MarketContextUnit = z.infer<typeof MarketContextUnitSchema>;

export const MarketGapUnitSchema = z
  .object({
    painPointId: uuid,
    title: shortText,
    description: longText,
    evidence: evidenceList,
    claims: claimList,
  })
  .strict();
export type MarketGapUnit = z.infer<typeof MarketGapUnitSchema>;

export const OpportunityUnitSchema = z
  .object({
    painPointId: uuid,
    name: shortText,
    shortDescription: z.string().min(1).max(500),
    description: longText,
    targetCustomers: longText,
    proposedSolution: longText,
    valueProposition: longText,
    mainFeatures: textList(50),
    differentiation: longText,
    businessModel: longText,
    monetizationStrategy: longText,
    pricingHypotheses: longText,
    goToMarketStrategy: longText,
    initialReleaseScope: longText,
    preliminaryFeasibility: longText,
    risksAndAssumptions: textList(50),
    successMetrics: textList(50),
    /** Null when the Persona was rejected by the validator. */
    persona: PersonaViewSchema.nullable(),
    /** Existing rows the Opportunity relies on. The store resolves each inside the session. */
    marketGapIds: z.array(uuid).max(20),
    competitorIds: z.array(uuid).max(50),
    claimIds: z.array(uuid).max(100),
    /** New hypothesis and estimate claims, stored with type `hypothesis` or `estimate` only. */
    hypotheses: z.array(UnsupportedClaimInputSchema).max(40),
  })
  .strict();
export type OpportunityUnit = z.infer<typeof OpportunityUnitSchema>;

export const ScoresUnitSchema = z
  .object({
    opportunities: z
      .array(
        z
          .object({
            opportunityId: uuid,
            /** At most one entry per dimension. A null value means the score is unavailable. */
            scores: z
              .array(
                z
                  .object({
                    dimension: ScoreDimensionSchema,
                    value: z.number().int().min(0).max(100).nullable(),
                    rationale: z.string().max(2000).nullable(),
                  })
                  .strict(),
              )
              .max(8),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
export type ScoresUnit = z.infer<typeof ScoresUnitSchema>;

export const OpportunityAuditUnitSchema = z
  .object({
    audits: z
      .array(
        z
          .object({
            opportunityId: uuid,
            auditStatus: AuditStatusSchema,
            confidenceLevel: LevelSchema,
            findingCodes: z.array(z.string().min(1).max(60)).max(50),
            /** Fixed wording: the audit is automated and not a guarantee. */
            summary: z.string().min(1).max(1000),
          })
          .strict(),
      )
      .max(50),
    /** Recomputed Confidence_Level of each Pain_Point. */
    painPointConfidence: z
      .array(z.object({ painPointId: uuid, confidenceLevel: LevelSchema }).strict())
      .max(100),
  })
  .strict();
export type OpportunityAuditUnit = z.infer<typeof OpportunityAuditUnitSchema>;

/** A Claim as the later stages read it. */
export interface SnapshotClaim {
  readonly claimId: string;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly auditStatus: AuditStatus;
  readonly minIndependentSources: number;
}

export interface SnapshotPainPoint {
  readonly painPointId: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly validationStatus: ValidationStatus;
  readonly observedFrequency: ObservedFrequency | null;
  readonly estimatedIntensity: Level | null;
  readonly claims: readonly SnapshotClaim[];
  /** Pool_Sources that carry its Excerpts, so validation can seek other Source_Types. */
  readonly supportingSources: readonly {
    readonly sourceId: string;
    readonly sourceType: SourceType;
  }[];
}

export interface SnapshotCompetitor {
  readonly competitorId: string;
  readonly name: string;
  readonly pricingStatus: PricingStatus;
  readonly limitations: readonly string[];
  readonly painPointLinks: readonly { readonly painPointId: string; readonly coverage: Coverage }[];
  readonly claims: readonly SnapshotClaim[];
}

export interface SnapshotMarketGap {
  readonly marketGapId: string;
  readonly painPointId: string;
  readonly title: string;
  readonly description: string;
  readonly claims: readonly SnapshotClaim[];
}

export interface SnapshotOpportunity {
  readonly opportunityId: string;
  readonly painPointId: string;
  readonly name: string;
  readonly marketGapIds: readonly string[];
  readonly competitorIds: readonly string[];
  readonly claims: readonly SnapshotClaim[];
  /** True when a linked Claim has commercial supporting evidence (Requirement 18.11). */
  readonly hasCommercialSupport: boolean;
}

/** Everything the Opportunity_Architect and the Evidence_Auditor read. Persisted rows of one session only. */
export interface FindingsSnapshot {
  readonly audienceProfile: AudienceUnit | null;
  readonly painPoints: readonly SnapshotPainPoint[];
  readonly competitors: readonly SnapshotCompetitor[];
  readonly marketGaps: readonly SnapshotMarketGap[];
  readonly opportunities: readonly SnapshotOpportunity[];
}

export interface LimitationRecord {
  readonly code: LimitationCode;
  readonly count: number;
}

/**
 * Every `persist*` method is one atomic, idempotent unit together with the
 * checkpoint update. Persisting the same unit twice leaves one set of rows and
 * returns the identifiers of the existing rows.
 */
export interface FindingsStore {
  persistAudienceProfile(
    sessionId: string,
    unit: AudienceUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  persistPainPointUnit(
    sessionId: string,
    unit: PainPointUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly painPointId: string }>;
  persistValidationUnit(
    sessionId: string,
    unit: ValidationUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  persistCompetitorUnit(
    sessionId: string,
    unit: CompetitorUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly competitorId: string }>;
  persistMarketContext(
    sessionId: string,
    unit: MarketContextUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  persistMarketGapUnit(
    sessionId: string,
    unit: MarketGapUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  persistOpportunityUnit(
    sessionId: string,
    unit: OpportunityUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly opportunityId: string }>;
  persistScoresUnit(
    sessionId: string,
    unit: ScoresUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  persistOpportunityAudit(
    sessionId: string,
    unit: OpportunityAuditUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void>;
  /** Upsert by (session, stage, code); the stored count becomes the given count. */
  recordLimitations(
    sessionId: string,
    stage: ResearchStage,
    limitations: readonly LimitationRecord[],
  ): Promise<void>;
  /** Read surface for the Opportunity_Architect and the Evidence_Auditor. */
  loadFindings(sessionId: string): Promise<FindingsSnapshot>;
}
