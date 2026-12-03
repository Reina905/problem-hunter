import {
  AuditViewSchema,
  EvidencePageSchema,
  MarketAnalysisViewSchema,
  OpportunityDetailSchema,
  OpportunityListSchema,
  PainPointDetailSchema,
  PainPointListSchema,
  ResultsEnvelopeSchema,
  ResultsOverviewSchema,
  SCORE_DIMENSIONS,
  HttpUrlSchema,
} from "@problem-hunter/contracts";
import type {
  AuditView,
  ClaimView,
  CompetitorView,
  EvidencePage,
  EvidenceView,
  MarketAnalysisView,
  MarketGapView,
  OpportunityCard,
  OpportunityDetail,
  OpportunityList,
  PainPointDetail,
  PainPointList,
  PainPointSummary,
  ResultsOverview,
  ScoreView,
  SessionStatus,
  SessionView,
  SourceRef,
  SourceType,
} from "@problem-hunter/contracts";
import type { z } from "zod";
import { painPointConfidence } from "../../domain/evidence/confidence.ts";
import { observedFrequency } from "../../domain/evidence/frequency.ts";
import { validatePersona } from "../../domain/evidence/persona.ts";
import { SCORE_DIRECTION } from "../../domain/evidence/scores.ts";
import {
  dependentGroups,
  independentSourceCount,
  type SourceEvidenceInput,
} from "../../domain/evidence/source-independence.ts";
import type { Principal } from "../../domain/principal.ts";
import { ApplicationError } from "../errors.ts";
import type {
  AuditRows,
  ClaimRow,
  CompetitorRow,
  EvidenceFilter,
  EvidenceRow,
  MarketGapRow,
  OpportunityCardRow,
  PainPointRow,
  ResultsReader,
  SourceRow,
} from "../ports/results-reader.ts";

/** Caps of the agent environment that bound every response (Requirements 22.11, 25). */
export interface ResultsReadSettings {
  readonly painPointsMax: number;
  readonly competitorsPerPainPointMax: number;
  readonly opportunitiesPerPainPointMax: number;
  readonly evidenceExcerptMaxChars: number;
  readonly resultsPageSizeMax: number;
}

export interface ReadResultsDeps {
  /**
   * The Spec 02 owner-scoped lookup (`GetResearchStatus`). It validates the id, resolves the
   * Principal, and answers a missing and a foreign session with the same `NOT_FOUND`.
   */
  readonly getResearchStatus: (sessionId: string, principal: Principal) => Promise<SessionView>;
  readonly reader: ResultsReader;
  readonly settings: ResultsReadSettings;
}

export interface ResultsEnvelope<T> {
  readonly sessionId: string;
  readonly sessionStatus: SessionStatus;
  /** True only for a `completed` session. Data is returned for any status (Decision D13). */
  readonly resultsComplete: boolean;
  readonly data: T;
}

/** At most one of the three scopes. */
export interface EvidenceQuery {
  readonly claimId?: string;
  readonly painPointId?: string;
  readonly opportunityId?: string;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface ReadResults {
  overview(sessionId: string, principal: Principal): Promise<ResultsEnvelope<ResultsOverview>>;
  painPoints(sessionId: string, principal: Principal): Promise<ResultsEnvelope<PainPointList>>;
  painPointDetail(
    sessionId: string,
    principal: Principal,
    painPointId: string,
  ): Promise<ResultsEnvelope<PainPointDetail>>;
  marketAnalysis(
    sessionId: string,
    principal: Principal,
    painPointId?: string,
  ): Promise<ResultsEnvelope<MarketAnalysisView>>;
  opportunities(
    sessionId: string,
    principal: Principal,
    painPointId?: string,
  ): Promise<ResultsEnvelope<OpportunityList>>;
  opportunityDetail(
    sessionId: string,
    principal: Principal,
    opportunityId: string,
  ): Promise<ResultsEnvelope<OpportunityDetail>>;
  evidence(
    sessionId: string,
    principal: Principal,
    query: EvidenceQuery,
  ): Promise<ResultsEnvelope<EvidencePage>>;
  opportunityAudit(
    sessionId: string,
    principal: Principal,
    opportunityId: string,
  ): Promise<ResultsEnvelope<AuditView>>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Database cursor ('<UTC timestamp>|<uuid>') or the numeric cursor of the in-memory double. */
const CURSOR_PATTERN =
  /^(?:\d{1,18}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Largest list each response schema accepts. The agent caps are tighter where they apply. */
const MAX_CLAIMS = 200;
const MAX_EVIDENCE = 200;
const MAX_GAPS = 50;
const MAX_SOURCES = 100;
const MAX_OPPORTUNITY_CARDS = 500;

const take = <T>(items: readonly T[], max: number): T[] => items.slice(0, Math.max(0, max));

function requireUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new ApplicationError("VALIDATION_FAILED");
  }
  return value;
}

/** Postgres timestamps may carry an offset; the response schema accepts ISO `Z` only. */
function toIso(value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toISOString();
}

async function guarded<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("INTERNAL_ERROR", error);
  }
}

function distinctSourceTypes(
  sources: readonly { readonly sourceType: SourceType }[],
): SourceType[] {
  return [...new Set(sources.map((source) => source.sourceType))].sort();
}

function uniqueSources(evidence: readonly EvidenceRow[]): SourceRow[] {
  const found = new Map<string, SourceRow>();
  for (const row of evidence)
    if (!found.has(row.source.sourceId)) found.set(row.source.sourceId, row.source);
  return [...found.values()];
}

function toSourceRef(row: SourceRow): SourceRef {
  return {
    sourceId: row.sourceId,
    sourceType: row.sourceType,
    url: row.url,
    title: row.title,
    publishedAt: row.publishedAt === null ? null : toIso(row.publishedAt),
    collectedAt: toIso(row.collectedAt),
    accessibility: row.accessibility,
  };
}

function toClaimView(row: ClaimRow): ClaimView {
  return {
    claimId: row.claimId,
    statement: row.statement,
    claimType: row.claimType,
    auditStatus: row.auditStatus,
    minIndependentSources: row.minIndependentSources,
  };
}

/** Evidence of one finding grouped by Pool_Source, for the Domain_Layer independence rule. */
function independenceInputs(evidence: readonly EvidenceRow[]): SourceEvidenceInput[] {
  const bySource = new Map<string, { source: SourceRow; excerpts: string[] }>();
  for (const row of evidence) {
    const entry = bySource.get(row.source.sourceId);
    if (entry === undefined)
      bySource.set(row.source.sourceId, { source: row.source, excerpts: [row.excerpt] });
    else entry.excerpts.push(row.excerpt);
  }
  return [...bySource.values()].map(({ source, excerpts }) => ({
    sourceId: source.sourceId,
    contentHash: source.contentHash ?? "",
    canonicalUrl: source.canonicalUrl,
    content: source.extractedContent,
    excerpts,
  }));
}

function makeMappers(settings: ResultsReadSettings) {
  const toEvidenceView = (row: EvidenceRow): EvidenceView => ({
    evidenceId: row.evidenceId,
    excerpt: row.excerpt.slice(0, settings.evidenceExcerptMaxChars),
    excerptOrigin: row.excerptOrigin,
    evidenceClass: row.evidenceClass,
    ...(row.stance === null ? {} : { stance: row.stance }),
    source: toSourceRef(row.source),
  });

  function toPainPointSummary(row: PainPointRow): PainPointSummary {
    const count = independentSourceCount(independenceInputs(row.evidence));
    const sourceTypes = distinctSourceTypes(uniqueSources(row.evidence));
    return {
      painPointId: row.painPointId,
      title: row.title,
      description: row.description,
      category: row.category,
      // A Pain_Point with no evidence cannot be persisted; the stored value is a fallback only.
      observedFrequency:
        count >= 1 ? observedFrequency(count) : (row.observedFrequency ?? "isolated"),
      independentSourceCount: count,
      estimatedIntensity:
        row.estimatedIntensity === null
          ? null
          : { level: row.estimatedIntensity, label: "ai_estimate" },
      confidence: {
        level: painPointConfidence({
          independentSourceCount: count,
          sourceTypeCount: sourceTypes.length,
          hasContradictedClaim: row.claims.some((claim) => claim.auditStatus === "contradicted"),
        }),
        independentSourceCount: count,
        sourceTypeCount: sourceTypes.length,
      },
      validationStatus: row.validationStatus,
      sourceTypes,
    };
  }

  function toCompetitorView(row: CompetitorRow): CompetitorView {
    const sources = uniqueSources(row.evidence);
    const websiteUrl =
      row.websiteUrl !== null && HttpUrlSchema.safeParse(row.websiteUrl).success
        ? row.websiteUrl
        : null;
    return {
      competitorId: row.competitorId,
      name: row.name,
      competitorType: row.competitorType,
      websiteUrl,
      features: row.features.slice(0, 50),
      businessModel: row.businessModel,
      limitations: row.limitations.slice(0, 50),
      coverage: row.coverage,
      limitationNote: row.limitationNote,
      pricingStatus: row.pricingStatus,
      // Unavailable pricing is never shown as an empty or zero price (Requirement 23.5).
      pricing: row.pricingStatus === "documented" ? row.pricing : null,
      claims: take(row.claims, 100).map(toClaimView),
      sources: take(sources, MAX_SOURCES).map(toSourceRef),
      sourceTypeCount: distinctSourceTypes(sources).length,
    };
  }

  const toGapView = (row: MarketGapRow): MarketGapView => ({
    marketGapId: row.marketGapId,
    painPointId: row.painPointId,
    title: row.title,
    description: row.description,
    claims: take(row.claims, 100).map(toClaimView),
    sources: take(uniqueSources(row.evidence), MAX_SOURCES).map(toSourceRef),
  });

  const toCard = (row: OpportunityCardRow): OpportunityCard => ({
    opportunityId: row.opportunityId,
    painPointId: row.painPointId,
    painPointTitle: row.painPointTitle,
    name: row.name,
    shortDescription: row.shortDescription,
    // Before the Evidence_Auditor has run, an Opportunity is unaudited: Needs Review.
    auditStatus: row.auditStatus ?? "needs_review",
    sourceIndicator: {
      sourceCount: row.sources.length,
      sourceTypes: distinctSourceTypes(row.sources),
    },
  });

  /** At most `opportunitiesPerPainPointMax` cards per Pain_Point. */
  function toCards(rows: readonly OpportunityCardRow[]): OpportunityCard[] {
    const perPainPoint = new Map<string, number>();
    const cards: OpportunityCard[] = [];
    for (const row of rows) {
      const used = perPainPoint.get(row.painPointId) ?? 0;
      if (used >= settings.opportunitiesPerPainPointMax) continue;
      perPainPoint.set(row.painPointId, used + 1);
      cards.push(toCard(row));
    }
    return take(cards, MAX_OPPORTUNITY_CARDS);
  }

  const toCompetitors = (rows: readonly CompetitorRow[]): CompetitorView[] =>
    take(rows, settings.competitorsPerPainPointMax).map(toCompetitorView);

  return { toEvidenceView, toPainPointSummary, toCompetitors, toGapView, toCards };
}

export function makeReadResults(deps: ReadResultsDeps): ReadResults {
  const { reader, settings } = deps;
  const map = makeMappers(settings);

  /** Authorizes first. Nothing is read for a missing or foreign session. */
  async function authorize(sessionId: string, principal: Principal): Promise<SessionView> {
    return deps.getResearchStatus(sessionId, principal);
  }

  function envelope<S extends z.ZodType>(
    schema: S,
    session: SessionView,
    data: unknown,
  ): ResultsEnvelope<z.infer<S>> {
    const parsed = ResultsEnvelopeSchema(schema).safeParse({
      sessionId: session.id,
      sessionStatus: session.status,
      resultsComplete: session.status === "completed",
      data,
    });
    // A schema failure sends no data (Requirement 22.6). The issues are never exposed.
    if (!parsed.success) throw new ApplicationError("INTERNAL_ERROR");
    return parsed.data as ResultsEnvelope<z.infer<S>>;
  }

  const notFound = (): never => {
    throw new ApplicationError("NOT_FOUND");
  };

  return {
    async overview(sessionId, principal) {
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.overview(session.id));
      const painPoints = take(rows.painPoints, settings.painPointsMax);
      const cardsByPainPoint = new Map<string, OpportunityCard[]>();
      for (const card of map.toCards(rows.opportunities)) {
        cardsByPainPoint.set(card.painPointId, [
          ...(cardsByPainPoint.get(card.painPointId) ?? []),
          card,
        ]);
      }
      const counts = rows.claimCountsByAuditStatus;
      const audience = rows.audienceProfile;
      const data: ResultsOverview = {
        session,
        audienceProfile:
          audience === null
            ? null
            : {
                label: "ai_synthesized",
                summary: audience.summary,
                segments: audience.segments,
                communities: audience.communities,
                vocabulary: audience.vocabulary,
                builtWithoutEvidence: audience.builtWithoutEvidence,
              },
        painPoints: painPoints.map((row) => ({
          painPoint: map.toPainPointSummary(row),
          opportunities: cardsByPainPoint.get(row.painPointId) ?? [],
        })),
        limitations: take(rows.limitations, 100).map((row) => ({
          stage: row.stage,
          code: row.code,
          count: row.count,
        })),
        counts: {
          painPoints: rows.painPoints.length,
          competitors: rows.competitorCount,
          opportunities: rows.opportunities.length,
          claimsByAuditStatus: {
            verified: counts.verified,
            partially_supported: counts.partially_supported,
            unsupported: counts.unsupported,
            contradicted: counts.contradicted,
            needs_review: counts.needs_review,
          },
        },
      };
      return envelope(ResultsOverviewSchema, session, data);
    },

    async painPoints(sessionId, principal) {
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.painPoints(session.id));
      const data: PainPointList = {
        painPoints: take(rows.painPoints, settings.painPointsMax).map(map.toPainPointSummary),
      };
      return envelope(PainPointListSchema, session, data);
    },

    async painPointDetail(sessionId, principal, painPointId) {
      const id = requireUuid(painPointId);
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.painPointDetail(session.id, id));
      if (rows === null) return notFound();
      const data: PainPointDetail = {
        summary: map.toPainPointSummary(rows.painPoint),
        claims: take(rows.painPoint.claims, MAX_CLAIMS).map(toClaimView),
        evidence: take(rows.painPoint.evidence, MAX_EVIDENCE).map(map.toEvidenceView),
        competitors: map.toCompetitors(rows.competitors),
        marketGaps: take(rows.marketGaps, MAX_GAPS).map(map.toGapView),
        opportunities: map.toCards(rows.opportunities),
      };
      return envelope(PainPointDetailSchema, session, data);
    },

    async marketAnalysis(sessionId, principal, painPointId) {
      const id = painPointId === undefined ? undefined : requireUuid(painPointId);
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.marketAnalysis(session.id, id));
      // A scoped request for a Pain_Point outside the session finds no analysis.
      if (id !== undefined && rows.analyses.length === 0) return notFound();
      const context = rows.marketContext;
      const data: MarketAnalysisView = {
        analyses: take(rows.analyses, settings.painPointsMax).map((analysis) => ({
          painPointId: analysis.painPointId,
          summary: analysis.summary,
          competitors: map.toCompetitors(analysis.competitors),
          marketGaps: take(analysis.marketGaps, MAX_GAPS).map(map.toGapView),
        })),
        marketContext:
          context === null
            ? null
            : {
                indicators: take(context.indicators, 50).map((indicator) => ({
                  indicatorCode: indicator.indicatorCode,
                  countryCode: indicator.countryCode,
                  year: indicator.year,
                  value: indicator.value,
                  source: toSourceRef(indicator.source),
                })),
                claims: take(context.claims, 100).map(toClaimView),
              },
      };
      return envelope(MarketAnalysisViewSchema, session, data);
    },

    async opportunities(sessionId, principal, painPointId) {
      const id = painPointId === undefined ? undefined : requireUuid(painPointId);
      const session = await authorize(sessionId, principal);
      if (id !== undefined) {
        const known = await guarded(() => reader.painPoints(session.id));
        if (!known.painPoints.some((row) => row.painPointId === id)) return notFound();
      }
      const rows = await guarded(() => reader.opportunities(session.id, id));
      const data: OpportunityList = { opportunities: map.toCards(rows.opportunities) };
      return envelope(OpportunityListSchema, session, data);
    },

    async opportunityDetail(sessionId, principal, opportunityId) {
      const id = requireUuid(opportunityId);
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.opportunityDetail(session.id, id));
      if (rows === null) return notFound();
      const persona = validatePersona(rows.persona);
      const scores: ScoreView[] = [...rows.scores]
        .sort(
          (a, b) => SCORE_DIMENSIONS.indexOf(a.dimension) - SCORE_DIMENSIONS.indexOf(b.dimension),
        )
        .map((score) => ({
          dimension: score.dimension,
          value: score.value,
          direction: SCORE_DIRECTION[score.dimension],
          rationale: score.rationale,
          label: "ai_estimate",
        }));
      const data: OpportunityDetail = {
        opportunityId: rows.opportunityId,
        painPointId: rows.painPointId,
        painPointTitle: rows.painPointTitle,
        name: rows.name,
        description: rows.description,
        targetCustomers: rows.targetCustomers,
        proposedSolution: rows.proposedSolution,
        valueProposition: rows.valueProposition,
        mainFeatures: rows.mainFeatures.slice(0, 50),
        differentiation: rows.differentiation,
        businessModel: rows.businessModel,
        monetizationStrategy: rows.monetizationStrategy,
        pricingHypotheses: rows.pricingHypotheses,
        goToMarketStrategy: rows.goToMarketStrategy,
        initialReleaseScope: rows.initialReleaseScope,
        preliminaryFeasibility: rows.preliminaryFeasibility,
        risksAndAssumptions: rows.risksAndAssumptions.slice(0, 50),
        successMetrics: rows.successMetrics.slice(0, 50),
        auditStatus: rows.auditStatus ?? "needs_review",
        // A stored Persona that fails the validator is withheld, never shown.
        persona: persona.ok ? persona.persona : null,
        scores,
        competitors: map.toCompetitors(rows.competitors),
        marketGaps: take(rows.marketGaps, MAX_GAPS).map(map.toGapView),
        claims: take(rows.claims, MAX_CLAIMS).map(toClaimView),
        evidence: take(rows.evidence, MAX_EVIDENCE).map(map.toEvidenceView),
      };
      return envelope(OpportunityDetailSchema, session, data);
    },

    async evidence(sessionId, principal, query) {
      const scopes = [query.claimId, query.painPointId, query.opportunityId].filter(
        (value) => value !== undefined,
      );
      if (scopes.length > 1) throw new ApplicationError("VALIDATION_FAILED");
      const limit = query.limit ?? settings.resultsPageSizeMax;
      if (!Number.isInteger(limit) || limit < 1 || limit > settings.resultsPageSizeMax) {
        throw new ApplicationError("VALIDATION_FAILED");
      }
      const cursor = query.cursor ?? null;
      if (cursor !== null && !CURSOR_PATTERN.test(cursor)) {
        throw new ApplicationError("VALIDATION_FAILED");
      }
      let filter: EvidenceFilter = { kind: "all" };
      if (query.claimId !== undefined)
        filter = { kind: "claim", claimId: requireUuid(query.claimId) };
      else if (query.painPointId !== undefined) {
        filter = { kind: "painPoint", painPointId: requireUuid(query.painPointId) };
      } else if (query.opportunityId !== undefined) {
        filter = { kind: "opportunity", opportunityId: requireUuid(query.opportunityId) };
      }

      const session = await authorize(sessionId, principal);
      // The reader answers an id outside the session with an empty page, so the id is
      // confirmed inside the session first and a miss is the same NOT_FOUND.
      if (filter.kind === "painPoint") {
        const target = filter.painPointId;
        const known = await guarded(() => reader.painPoints(session.id));
        if (!known.painPoints.some((row) => row.painPointId === target)) return notFound();
      } else if (filter.kind === "opportunity") {
        const target = filter.opportunityId;
        const known = await guarded(() => reader.opportunities(session.id));
        if (!known.opportunities.some((row) => row.opportunityId === target)) return notFound();
      }
      const page = await guarded(() => reader.evidencePage(session.id, filter, limit, cursor));
      // No claim listing exists, so a claim that yields no first page is treated as absent:
      // a claim with no linked Evidence_Record has nothing to show.
      if (filter.kind === "claim" && cursor === null && page.items.length === 0) return notFound();
      const data: EvidencePage = {
        items: take(page.items, limit).map(map.toEvidenceView),
        nextCursor: page.nextCursor,
      };
      return envelope(EvidencePageSchema, session, data);
    },

    async opportunityAudit(sessionId, principal, opportunityId) {
      const id = requireUuid(opportunityId);
      const session = await authorize(sessionId, principal);
      const rows = await guarded(() => reader.opportunityAudit(session.id, id));
      if (rows === null) return notFound();
      return envelope(AuditViewSchema, session, toAuditView(rows, map.toEvidenceView));
    },
  };
}

function toAuditView(
  rows: AuditRows,
  toEvidenceView: (row: EvidenceRow) => EvidenceView,
): AuditView {
  const excerpts = new Map(rows.excerptsBySource.map((entry) => [entry.sourceId, entry.excerpts]));
  const groups = dependentGroups(
    rows.sources.map((source) => ({
      sourceId: source.sourceId,
      contentHash: source.contentHash ?? "",
      canonicalUrl: source.canonicalUrl,
      content: source.extractedContent,
      excerpts: excerpts.get(source.sourceId) ?? [],
    })),
  );
  return {
    opportunityId: rows.opportunityId,
    auditStatus: rows.auditStatus,
    confidenceLevel: rows.confidenceLevel,
    findingCodes: take(rows.findingCodes, 50),
    summary: rows.summary,
    claims: take(rows.claims, MAX_CLAIMS).map((claim) => ({
      claimId: claim.claimId,
      auditStatus: claim.auditStatus,
    })),
    duplicateSources: rows.sources.flatMap((source) =>
      source.duplicateOfSourceId === null
        ? []
        : [{ sourceId: source.sourceId, duplicateOfSourceId: source.duplicateOfSourceId }],
    ),
    // A group of one source is no dependency.
    dependentSourceGroups: groups
      .filter((group) => group.length >= 2)
      .map((sourceIds) => ({ sourceIds })),
    contradictingEvidence: take(rows.contradictingEvidence, MAX_EVIDENCE).map(toEvidenceView),
    sources: take(rows.sources, 200).map(toSourceRef),
  };
}
