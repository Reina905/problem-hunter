import type {
  AuditStatus,
  ClaimType,
  Coverage,
  EvidenceClass,
  ExcerptOrigin,
  Level,
  LimitationCode,
  ObservedFrequency,
  PricingStatus,
  ScoreDimension,
  SourceAccessibility,
  SourceType,
  Stance,
  ValidationStatus,
} from "@problem-hunter/contracts";
import type { AudienceUnit } from "./findings-store.ts";

/**
 * Raw rows of persisted data for one session. The read use case maps them to the
 * response views and computes Independent_Source_Count, Observed_Frequency, and
 * Confidence_Level with the Domain_Layer functions, so a view and a stored column
 * cannot disagree. Rows hold no owner identifier, credential, checkpoint state, or
 * cache data. Every method filters on `sessionId` in addition to its own id.
 */

export interface SourceRow {
  readonly sourceId: string;
  readonly sourceType: SourceType;
  readonly url: string;
  readonly canonicalUrl: string;
  readonly title: string | null;
  readonly publishedAt: string | null;
  readonly collectedAt: string;
  readonly accessibility: SourceAccessibility;
  readonly contentHash: string | null;
  /** Used only to compute source independence. Never copied into a view. */
  readonly extractedContent: string | null;
  readonly duplicateOfSourceId: string | null;
}

export interface EvidenceRow {
  readonly evidenceId: string;
  readonly excerpt: string;
  readonly excerptOrigin: ExcerptOrigin;
  readonly evidenceClass: EvidenceClass;
  /** Stance toward the claim the row was read for. Null when read without a claim. */
  readonly stance: Stance | null;
  readonly source: SourceRow;
}

export interface ClaimRow {
  readonly claimId: string;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly auditStatus: AuditStatus;
  readonly minIndependentSources: number;
  /** Ids of the Evidence_Records linked to the claim, supporting or contradicting. */
  readonly evidenceIds: readonly string[];
}

export interface PainPointRow {
  readonly painPointId: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly validationStatus: ValidationStatus;
  /** Stored value, null before validation. */
  readonly observedFrequency: ObservedFrequency | null;
  readonly estimatedIntensity: Level | null;
  readonly claims: readonly ClaimRow[];
  readonly evidence: readonly EvidenceRow[];
}

export interface CompetitorRow {
  readonly competitorId: string;
  readonly painPointId: string;
  readonly name: string;
  readonly competitorType: "direct" | "indirect";
  readonly websiteUrl: string | null;
  readonly features: readonly string[];
  readonly businessModel: string | null;
  readonly limitations: readonly string[];
  readonly coverage: Coverage;
  readonly limitationNote: string | null;
  readonly pricingStatus: PricingStatus;
  readonly pricing: string | null;
  readonly claims: readonly ClaimRow[];
  readonly evidence: readonly EvidenceRow[];
}

export interface MarketGapRow {
  readonly marketGapId: string;
  readonly painPointId: string;
  readonly title: string;
  readonly description: string;
  readonly claims: readonly ClaimRow[];
  readonly evidence: readonly EvidenceRow[];
}

export interface MarketContextRow {
  readonly indicators: readonly {
    readonly indicatorCode: string;
    readonly countryCode: string;
    readonly year: number | null;
    readonly value: number | null;
    readonly source: SourceRow;
  }[];
  readonly claims: readonly ClaimRow[];
}

export interface OpportunityCardRow {
  readonly opportunityId: string;
  readonly painPointId: string;
  readonly painPointTitle: string;
  readonly name: string;
  readonly shortDescription: string;
  /** Null until the Evidence_Auditor has persisted the Opportunity_Audit. */
  readonly auditStatus: AuditStatus | null;
  readonly sources: readonly { readonly sourceId: string; readonly sourceType: SourceType }[];
}

export interface LimitationRow {
  readonly stage: string;
  readonly code: LimitationCode;
  readonly count: number;
}

export interface OverviewRows {
  readonly audienceProfile: AudienceUnit | null;
  readonly painPoints: readonly PainPointRow[];
  readonly opportunities: readonly OpportunityCardRow[];
  readonly limitations: readonly LimitationRow[];
  readonly competitorCount: number;
  readonly claimCountsByAuditStatus: Readonly<Record<AuditStatus, number>>;
}

export interface PainPointRows {
  readonly painPoints: readonly PainPointRow[];
}

export interface PainPointDetailRows {
  readonly painPoint: PainPointRow;
  readonly competitors: readonly CompetitorRow[];
  readonly marketGaps: readonly MarketGapRow[];
  readonly opportunities: readonly OpportunityCardRow[];
}

export interface MarketRows {
  readonly analyses: readonly {
    readonly painPointId: string;
    readonly summary: string | null;
    readonly competitors: readonly CompetitorRow[];
    readonly marketGaps: readonly MarketGapRow[];
  }[];
  readonly marketContext: MarketContextRow | null;
}

export interface OpportunityCardRows {
  readonly opportunities: readonly OpportunityCardRow[];
}

export interface ScoreRow {
  readonly dimension: ScoreDimension;
  readonly value: number | null;
  readonly rationale: string | null;
}

export interface OpportunityDetailRows {
  readonly opportunityId: string;
  readonly painPointId: string;
  readonly painPointTitle: string;
  readonly name: string;
  readonly description: string;
  readonly targetCustomers: string;
  readonly proposedSolution: string;
  readonly valueProposition: string;
  readonly mainFeatures: readonly string[];
  readonly differentiation: string;
  readonly businessModel: string;
  readonly monetizationStrategy: string;
  readonly pricingHypotheses: string;
  readonly goToMarketStrategy: string;
  readonly initialReleaseScope: string;
  readonly preliminaryFeasibility: string;
  readonly risksAndAssumptions: readonly string[];
  readonly successMetrics: readonly string[];
  readonly auditStatus: AuditStatus | null;
  /** Unvalidated stored JSON. The read use case validates it before it reaches a view. */
  readonly persona: unknown;
  readonly scores: readonly ScoreRow[];
  readonly competitors: readonly CompetitorRow[];
  readonly marketGaps: readonly MarketGapRow[];
  readonly claims: readonly ClaimRow[];
  readonly evidence: readonly EvidenceRow[];
}

/** At most one scope. `all` returns every Evidence_Record of the session. */
export type EvidenceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "claim"; readonly claimId: string }
  | { readonly kind: "painPoint"; readonly painPointId: string }
  | { readonly kind: "opportunity"; readonly opportunityId: string };

export interface EvidencePageRows {
  readonly items: readonly EvidenceRow[];
  /** Opaque. Null on the last page. */
  readonly nextCursor: string | null;
}

export interface AuditRows {
  readonly opportunityId: string;
  readonly auditStatus: AuditStatus;
  readonly confidenceLevel: Level;
  readonly findingCodes: readonly string[];
  readonly summary: string;
  readonly claims: readonly ClaimRow[];
  readonly contradictingEvidence: readonly EvidenceRow[];
  /** Every Pool_Source cited by the Opportunity, with Source_Accessibility and duplicate marks. */
  readonly sources: readonly SourceRow[];
  /** Excerpts per source, for Dependent_Source_Groups. */
  readonly excerptsBySource: readonly {
    readonly sourceId: string;
    readonly excerpts: readonly string[];
  }[];
}

export interface TraceClaim {
  readonly claimId: string;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly auditStatus: AuditStatus;
}

export interface TraceEvidence {
  readonly evidenceId: string;
  readonly sourceId: string;
  readonly claimIds: readonly string[];
  readonly excerpt: string;
  readonly excerptOrigin: ExcerptOrigin;
  readonly evidenceClass: EvidenceClass;
}

export interface TraceSource {
  readonly sourceId: string;
  readonly sourceType: SourceType;
  readonly url: string;
  readonly title: string | null;
  readonly publishedAt: string | null;
  readonly accessibility: SourceAccessibility;
}

/**
 * One Opportunity with its Pain_Point, Claims, Evidence_Records, and Pool_Sources,
 * read in one call inside one session. It holds only identifiers and fields of rows
 * that are persisted at read time (Requirement 24.5).
 */
export interface TraceBundle {
  readonly opportunityId: string;
  readonly painPoint: {
    readonly painPointId: string;
    readonly title: string;
    readonly description: string;
  };
  readonly claims: readonly TraceClaim[];
  readonly evidence: readonly TraceEvidence[];
  readonly sources: readonly TraceSource[];
}

/** Read-only. Every method returns null, or empty rows, for an id outside `sessionId`. */
export interface ResultsReader {
  overview(sessionId: string): Promise<OverviewRows>;
  painPoints(sessionId: string): Promise<PainPointRows>;
  painPointDetail(sessionId: string, painPointId: string): Promise<PainPointDetailRows | null>;
  marketAnalysis(sessionId: string, painPointId?: string): Promise<MarketRows>;
  opportunities(sessionId: string, painPointId?: string): Promise<OpportunityCardRows>;
  opportunityDetail(
    sessionId: string,
    opportunityId: string,
  ): Promise<OpportunityDetailRows | null>;
  evidencePage(
    sessionId: string,
    filter: EvidenceFilter,
    limit: number,
    cursor: string | null,
  ): Promise<EvidencePageRows>;
  opportunityAudit(sessionId: string, opportunityId: string): Promise<AuditRows | null>;
  traceBundle(sessionId: string, opportunityId: string): Promise<TraceBundle | null>;
}
