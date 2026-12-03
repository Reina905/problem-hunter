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
  SourceTypeSchema,
  StanceSchema,
  ValidationStatusSchema,
} from "@problem-hunter/contracts";
import { AudienceUnitSchema } from "../application/ports/findings-store.ts";
import type {
  AuditRows,
  EvidenceFilter,
  EvidencePageRows,
  MarketRows,
  OpportunityCardRows,
  OpportunityDetailRows,
  OverviewRows,
  PainPointDetailRows,
  PainPointRows,
  ResultsReader,
  TraceBundle,
} from "../application/ports/results-reader.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const id = z.string().min(1);
const nullableText = z.string().nullable();
const textArray = z.array(z.string());

const SourceRowSchema = z.object({
  sourceId: id,
  sourceType: SourceTypeSchema,
  url: z.string(),
  canonicalUrl: z.string(),
  title: nullableText,
  publishedAt: nullableText,
  collectedAt: z.string(),
  accessibility: SourceAccessibilitySchema,
  contentHash: nullableText,
  extractedContent: nullableText,
  duplicateOfSourceId: nullableText,
});

const EvidenceRowSchema = z.object({
  evidenceId: id,
  excerpt: z.string(),
  excerptOrigin: ExcerptOriginSchema,
  evidenceClass: EvidenceClassSchema,
  stance: StanceSchema.nullable(),
  source: SourceRowSchema,
});

const ClaimRowSchema = z.object({
  claimId: id,
  statement: z.string(),
  claimType: ClaimTypeSchema,
  auditStatus: AuditStatusSchema,
  minIndependentSources: z.number().int().nonnegative(),
  evidenceIds: z.array(id),
});

const PainPointRowSchema = z.object({
  painPointId: id,
  title: z.string(),
  description: z.string(),
  category: z.string(),
  validationStatus: ValidationStatusSchema,
  observedFrequency: ObservedFrequencySchema.nullable(),
  estimatedIntensity: LevelSchema.nullable(),
  claims: z.array(ClaimRowSchema),
  evidence: z.array(EvidenceRowSchema),
});

const CompetitorRowSchema = z.object({
  competitorId: id,
  painPointId: id,
  name: z.string(),
  competitorType: z.enum(["direct", "indirect"]),
  websiteUrl: nullableText,
  features: textArray,
  businessModel: nullableText,
  limitations: textArray,
  coverage: CoverageSchema,
  limitationNote: nullableText,
  pricingStatus: PricingStatusSchema,
  pricing: nullableText,
  claims: z.array(ClaimRowSchema),
  evidence: z.array(EvidenceRowSchema),
});

const MarketGapRowSchema = z.object({
  marketGapId: id,
  painPointId: id,
  title: z.string(),
  description: z.string(),
  claims: z.array(ClaimRowSchema),
  evidence: z.array(EvidenceRowSchema),
});

const OpportunityCardRowSchema = z.object({
  opportunityId: id,
  painPointId: id,
  painPointTitle: z.string(),
  name: z.string(),
  shortDescription: z.string(),
  auditStatus: AuditStatusSchema.nullable(),
  sources: z.array(z.object({ sourceId: id, sourceType: SourceTypeSchema })),
});

const count = z.number().int().nonnegative();

const OverviewSchema = z.object({
  audienceProfile: AudienceUnitSchema.nullable(),
  painPoints: z.array(PainPointRowSchema),
  opportunities: z.array(OpportunityCardRowSchema),
  limitations: z.array(z.object({ stage: z.string(), code: LimitationCodeSchema, count })),
  competitorCount: count,
  claimCountsByAuditStatus: z.object({
    verified: count,
    partially_supported: count,
    unsupported: count,
    contradicted: count,
    needs_review: count,
  }),
});

const PainPointsSchema = z.object({ painPoints: z.array(PainPointRowSchema) });

const PainPointDetailSchema = z.object({
  painPoint: PainPointRowSchema,
  competitors: z.array(CompetitorRowSchema),
  marketGaps: z.array(MarketGapRowSchema),
  opportunities: z.array(OpportunityCardRowSchema),
});

const MarketSchema = z.object({
  analyses: z.array(
    z.object({
      painPointId: id,
      summary: nullableText,
      competitors: z.array(CompetitorRowSchema),
      marketGaps: z.array(MarketGapRowSchema),
    }),
  ),
  marketContext: z
    .object({
      indicators: z.array(
        z.object({
          indicatorCode: z.string(),
          countryCode: z.string(),
          year: z.number().int().nullable(),
          value: z.number().nullable(),
          source: SourceRowSchema,
        }),
      ),
      claims: z.array(ClaimRowSchema),
    })
    .nullable(),
});

const OpportunitiesSchema = z.object({ opportunities: z.array(OpportunityCardRowSchema) });

const OpportunityDetailSchema = z.object({
  opportunityId: id,
  painPointId: id,
  painPointTitle: z.string(),
  name: z.string(),
  description: z.string(),
  targetCustomers: z.string(),
  proposedSolution: z.string(),
  valueProposition: z.string(),
  mainFeatures: textArray,
  differentiation: z.string(),
  businessModel: z.string(),
  monetizationStrategy: z.string(),
  pricingHypotheses: z.string(),
  goToMarketStrategy: z.string(),
  initialReleaseScope: z.string(),
  preliminaryFeasibility: z.string(),
  risksAndAssumptions: textArray,
  successMetrics: textArray,
  auditStatus: AuditStatusSchema.nullable(),
  // Unvalidated stored JSON: the read use case validates it before it reaches a view.
  persona: z.unknown(),
  scores: z.array(
    z.object({
      dimension: ScoreDimensionSchema,
      value: z.number().nullable(),
      rationale: nullableText,
    }),
  ),
  competitors: z.array(CompetitorRowSchema),
  marketGaps: z.array(MarketGapRowSchema),
  claims: z.array(ClaimRowSchema),
  evidence: z.array(EvidenceRowSchema),
});

const EvidencePageSchema = z.object({
  items: z.array(EvidenceRowSchema),
  nextCursor: nullableText,
});

const AuditSchema = z.object({
  opportunityId: id,
  auditStatus: AuditStatusSchema,
  confidenceLevel: LevelSchema,
  findingCodes: textArray,
  summary: z.string(),
  claims: z.array(ClaimRowSchema),
  contradictingEvidence: z.array(EvidenceRowSchema),
  sources: z.array(SourceRowSchema),
  excerptsBySource: z.array(z.object({ sourceId: id, excerpts: textArray })),
});

const TraceBundleSchema = z.object({
  opportunityId: id,
  painPoint: z.object({ painPointId: id, title: z.string(), description: z.string() }),
  claims: z.array(
    z.object({
      claimId: id,
      statement: z.string(),
      claimType: ClaimTypeSchema,
      auditStatus: AuditStatusSchema,
    }),
  ),
  evidence: z.array(
    z.object({
      evidenceId: id,
      sourceId: id,
      claimIds: z.array(id),
      excerpt: z.string(),
      excerptOrigin: ExcerptOriginSchema,
      evidenceClass: EvidenceClassSchema,
    }),
  ),
  sources: z.array(
    z.object({
      sourceId: id,
      sourceType: SourceTypeSchema,
      url: z.string(),
      title: nullableText,
      publishedAt: nullableText,
      accessibility: SourceAccessibilitySchema,
    }),
  ),
});

/**
 * ResultsReader over the STABLE, session-scoped `read_*` functions. Rows are
 * validated at this boundary. A malformed row raises a DatabaseError that names
 * only the operation, never SQL text or row content.
 */
export class SupabaseResultsReader implements ResultsReader {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async #read<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const data = await callRpc(this.#client, name, args);
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new DatabaseError(name, null);
    return parsed.data;
  }

  /** The detail functions answer SQL null for an id outside the session. */
  async #readOrNull<T>(
    name: string,
    args: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<T | null> {
    const data = await callRpc(this.#client, name, args);
    if (data === null || data === undefined) return null;
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new DatabaseError(name, null);
    return parsed.data;
  }

  overview(sessionId: string): Promise<OverviewRows> {
    return this.#read("read_overview", { p_session_id: sessionId }, OverviewSchema);
  }

  painPoints(sessionId: string): Promise<PainPointRows> {
    return this.#read("read_pain_points", { p_session_id: sessionId }, PainPointsSchema);
  }

  painPointDetail(sessionId: string, painPointId: string): Promise<PainPointDetailRows | null> {
    return this.#readOrNull(
      "read_pain_point_detail",
      { p_session_id: sessionId, p_pain_point_id: painPointId },
      PainPointDetailSchema,
    );
  }

  marketAnalysis(sessionId: string, painPointId?: string): Promise<MarketRows> {
    return this.#read(
      "read_market_analysis",
      { p_session_id: sessionId, p_pain_point_id: painPointId ?? null },
      MarketSchema,
    );
  }

  opportunities(sessionId: string, painPointId?: string): Promise<OpportunityCardRows> {
    return this.#read(
      "read_opportunities",
      { p_session_id: sessionId, p_pain_point_id: painPointId ?? null },
      OpportunitiesSchema,
    );
  }

  opportunityDetail(
    sessionId: string,
    opportunityId: string,
  ): Promise<OpportunityDetailRows | null> {
    return this.#readOrNull(
      "read_opportunity_detail",
      { p_session_id: sessionId, p_opportunity_id: opportunityId },
      OpportunityDetailSchema,
    );
  }

  evidencePage(
    sessionId: string,
    filter: EvidenceFilter,
    limit: number,
    cursor: string | null,
  ): Promise<EvidencePageRows> {
    let filterId: string | null = null;
    if (filter.kind === "claim") filterId = filter.claimId;
    else if (filter.kind === "painPoint") filterId = filter.painPointId;
    else if (filter.kind === "opportunity") filterId = filter.opportunityId;
    return this.#read(
      "read_evidence_page",
      {
        p_session_id: sessionId,
        p_kind: filter.kind,
        p_filter_id: filterId,
        p_limit: Math.max(0, Math.trunc(limit)),
        p_cursor: cursor,
      },
      EvidencePageSchema,
    );
  }

  opportunityAudit(sessionId: string, opportunityId: string): Promise<AuditRows | null> {
    return this.#readOrNull(
      "read_opportunity_audit",
      { p_session_id: sessionId, p_opportunity_id: opportunityId },
      AuditSchema,
    );
  }

  traceBundle(sessionId: string, opportunityId: string): Promise<TraceBundle | null> {
    return this.#readOrNull(
      "read_trace_bundle",
      { p_session_id: sessionId, p_opportunity_id: opportunityId },
      TraceBundleSchema,
    );
  }
}

export function makeSupabaseResultsReader(client: RpcClient): SupabaseResultsReader {
  return new SupabaseResultsReader(client);
}
