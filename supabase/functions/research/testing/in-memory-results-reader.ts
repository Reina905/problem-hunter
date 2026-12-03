import { AUDIT_STATUSES } from "@problem-hunter/contracts";
import type { AuditStatus, Stance } from "@problem-hunter/contracts";
import type {
  AuditRows,
  ClaimRow,
  CompetitorRow,
  EvidenceFilter,
  EvidencePageRows,
  EvidenceRow,
  MarketGapRow,
  MarketRows,
  OpportunityCardRow,
  OpportunityCardRows,
  OpportunityDetailRows,
  OverviewRows,
  PainPointDetailRows,
  PainPointRow,
  PainPointRows,
  ResultsReader,
  SourceRow,
  TraceBundle,
} from "../application/ports/results-reader.ts";
import type {
  EvidenceRec,
  EvidenceTables,
  InMemoryEvidenceData,
  LinkRec,
  OpportunityRec,
  PainPointRec,
  SourceRec,
} from "./in-memory-evidence-data.ts";

/**
 * Test double of the ResultsReader. Reads only. Every method filters on `sessionId`
 * in addition to its own id, so an id of another session answers like a missing one.
 */
export class InMemoryResultsReader implements ResultsReader {
  readonly #data: InMemoryEvidenceData;

  constructor(data: InMemoryEvidenceData) {
    this.#data = data;
  }

  overview(sessionId: string): Promise<OverviewRows> {
    return this.#data.read("overview", () => {
      const t = this.#data.tables;
      const counts = Object.fromEntries(AUDIT_STATUSES.map((status) => [status, 0])) as Record<
        AuditStatus,
        number
      >;
      for (const claim of t.claims.values()) {
        if (claim.sessionId === sessionId) counts[claim.auditStatus] += 1;
      }
      return {
        audienceProfile: t.audiences.get(sessionId)?.unit ?? null,
        painPoints: this.#painPointRows(t, sessionId),
        opportunities: this.#cards(t, sessionId, undefined),
        limitations: [...t.limitations.values()]
          .filter((row) => row.sessionId === sessionId)
          .map((row) => ({ stage: row.stage, code: row.code, count: row.count })),
        competitorCount: [...t.competitors.values()].filter((row) => row.sessionId === sessionId)
          .length,
        claimCountsByAuditStatus: counts,
      };
    });
  }

  painPoints(sessionId: string): Promise<PainPointRows> {
    return this.#data.read("painPoints", () => ({
      painPoints: this.#painPointRows(this.#data.tables, sessionId),
    }));
  }

  painPointDetail(sessionId: string, painPointId: string): Promise<PainPointDetailRows | null> {
    return this.#data.read("painPointDetail", () => {
      const t = this.#data.tables;
      const painPoint = this.#own(t.painPoints, sessionId, painPointId);
      if (painPoint === null) return null;
      return {
        painPoint: this.#painPointRow(t, painPoint),
        competitors: this.#competitorsOf(t, sessionId, painPoint.id),
        marketGaps: this.#gapsOf(t, sessionId, painPoint.id),
        opportunities: this.#cards(t, sessionId, painPoint.id),
      };
    });
  }

  marketAnalysis(sessionId: string, painPointId?: string): Promise<MarketRows> {
    return this.#data.read("marketAnalysis", () => {
      const t = this.#data.tables;
      const scope = [...t.painPoints.values()].filter(
        (row) =>
          row.sessionId === sessionId && (painPointId === undefined || row.id === painPointId),
      );
      const context = t.marketContexts.get(sessionId);
      return {
        analyses: scope.map((painPoint) => ({
          painPointId: painPoint.id,
          summary: t.analyses.get(painPoint.id)?.summary ?? null,
          competitors: this.#competitorsOf(t, sessionId, painPoint.id),
          marketGaps: this.#gapsOf(t, sessionId, painPoint.id),
        })),
        marketContext:
          context === undefined || (painPointId !== undefined && scope.length === 0)
            ? null
            : {
                indicators: context.indicators.flatMap((indicator) => {
                  const source = t.sources.get(indicator.sourceId);
                  return source === undefined
                    ? []
                    : [
                        {
                          indicatorCode: indicator.indicatorCode,
                          countryCode: indicator.countryCode,
                          year: indicator.year,
                          value: indicator.value,
                          source: this.#sourceRow(source),
                        },
                      ];
                }),
                claims: this.#linked(t.marketContextClaims, sessionId, sessionId).flatMap((id) =>
                  this.#claimRowById(t, id),
                ),
              },
      };
    });
  }

  opportunities(sessionId: string, painPointId?: string): Promise<OpportunityCardRows> {
    return this.#data.read("opportunities", () => ({
      opportunities: this.#cards(this.#data.tables, sessionId, painPointId),
    }));
  }

  opportunityDetail(
    sessionId: string,
    opportunityId: string,
  ): Promise<OpportunityDetailRows | null> {
    return this.#data.read("opportunityDetail", () => {
      const t = this.#data.tables;
      const opportunity = this.#own(t.opportunities, sessionId, opportunityId);
      if (opportunity === null) return null;
      const painPoint = t.painPoints.get(opportunity.painPointId);
      const unit = opportunity.unit;
      const claimIds = this.#linked(t.opportunityClaims, sessionId, opportunity.id);
      return {
        opportunityId: opportunity.id,
        painPointId: opportunity.painPointId,
        painPointTitle: painPoint?.title ?? "",
        name: unit.name,
        description: unit.description,
        targetCustomers: unit.targetCustomers,
        proposedSolution: unit.proposedSolution,
        valueProposition: unit.valueProposition,
        mainFeatures: unit.mainFeatures,
        differentiation: unit.differentiation,
        businessModel: unit.businessModel,
        monetizationStrategy: unit.monetizationStrategy,
        pricingHypotheses: unit.pricingHypotheses,
        goToMarketStrategy: unit.goToMarketStrategy,
        initialReleaseScope: unit.initialReleaseScope,
        preliminaryFeasibility: unit.preliminaryFeasibility,
        risksAndAssumptions: unit.risksAndAssumptions,
        successMetrics: unit.successMetrics,
        auditStatus: t.audits.get(opportunity.id)?.auditStatus ?? null,
        persona: structuredClone(unit.persona),
        scores: [...t.scores.values()]
          .filter((row) => row.sessionId === sessionId && row.opportunityId === opportunity.id)
          .map((row) => ({ dimension: row.dimension, value: row.value, rationale: row.rationale })),
        competitors: this.#linked(t.opportunityCompetitors, sessionId, opportunity.id).flatMap(
          (id) => this.#competitorRowById(t, id, opportunity.painPointId),
        ),
        marketGaps: this.#linked(t.opportunityMarketGaps, sessionId, opportunity.id).flatMap((id) =>
          this.#gapRowById(t, id),
        ),
        claims: claimIds.flatMap((id) => this.#claimRowById(t, id)),
        evidence: this.#evidenceOfClaims(t, sessionId, claimIds).map(({ evidence }) =>
          this.#evidenceRow(t, evidence, null),
        ),
      };
    });
  }

  evidencePage(
    sessionId: string,
    filter: EvidenceFilter,
    limit: number,
    cursor: string | null,
  ): Promise<EvidencePageRows> {
    return this.#data.read("evidencePage", () => {
      const t = this.#data.tables;
      const scoped = this.#evidenceInScope(t, sessionId, filter);
      const after = cursor === null ? 0 : Number.parseInt(cursor, 10);
      const rest = scoped.filter(
        ({ evidence }) => evidence.seq > (Number.isNaN(after) ? 0 : after),
      );
      const page = rest.slice(0, Math.max(0, limit));
      const last = page[page.length - 1];
      return {
        items: page.map(({ evidence, stance }) => this.#evidenceRow(t, evidence, stance)),
        nextCursor:
          page.length < rest.length && last !== undefined ? String(last.evidence.seq) : null,
      };
    });
  }

  opportunityAudit(sessionId: string, opportunityId: string): Promise<AuditRows | null> {
    return this.#data.read("opportunityAudit", () => {
      const t = this.#data.tables;
      const opportunity = this.#own(t.opportunities, sessionId, opportunityId);
      const audit = t.audits.get(opportunityId);
      if (opportunity === null || audit === undefined || audit.sessionId !== sessionId) return null;
      const claimIds = this.#linked(t.opportunityClaims, sessionId, opportunity.id);
      const entries = this.#evidenceOfClaims(t, sessionId, claimIds);
      const sources = new Map<string, SourceRec>();
      const excerpts = new Map<string, string[]>();
      for (const { evidence } of entries) {
        const source = t.sources.get(evidence.sourceId);
        if (source === undefined) continue;
        sources.set(source.id, source);
        excerpts.set(source.id, [...(excerpts.get(source.id) ?? []), evidence.excerpt]);
      }
      return {
        opportunityId: opportunity.id,
        auditStatus: audit.auditStatus,
        confidenceLevel: audit.confidenceLevel,
        findingCodes: audit.findingCodes,
        summary: audit.summary,
        claims: claimIds.flatMap((id) => this.#claimRowById(t, id)),
        contradictingEvidence: entries
          .filter(({ stance }) => stance === "contradicts")
          .map(({ evidence }) => this.#evidenceRow(t, evidence, "contradicts")),
        sources: [...sources.values()].map((source) => this.#sourceRow(source)),
        excerptsBySource: [...excerpts].map(([sourceId, list]) => ({ sourceId, excerpts: list })),
      };
    });
  }

  /** One opportunity with its pain point, claims, evidence, and sources, read inside one session. */
  traceBundle(sessionId: string, opportunityId: string): Promise<TraceBundle | null> {
    return this.#data.read("traceBundle", () => {
      const t = this.#data.tables;
      const opportunity = this.#own(t.opportunities, sessionId, opportunityId);
      const painPoint =
        opportunity === null ? null : this.#own(t.painPoints, sessionId, opportunity.painPointId);
      if (opportunity === null || painPoint === null) return null;
      const claimIds = this.#linked(t.opportunityClaims, sessionId, opportunity.id);
      const claims = claimIds.flatMap((id) => {
        const claim = t.claims.get(id);
        return claim === undefined || claim.sessionId !== sessionId
          ? []
          : [
              {
                claimId: claim.id,
                statement: claim.statement,
                claimType: claim.claimType,
                auditStatus: claim.auditStatus,
              },
            ];
      });
      const entries = this.#evidenceOfClaims(t, sessionId, claimIds);
      const sources = new Map<string, SourceRec>();
      for (const { evidence } of entries) {
        const source = t.sources.get(evidence.sourceId);
        if (source !== undefined && source.sessionId === sessionId) sources.set(source.id, source);
      }
      return {
        opportunityId: opportunity.id,
        painPoint: {
          painPointId: painPoint.id,
          title: painPoint.title,
          description: painPoint.description,
        },
        claims,
        evidence: entries
          .filter(({ evidence }) => sources.has(evidence.sourceId))
          .map(({ evidence }) => ({
            evidenceId: evidence.id,
            sourceId: evidence.sourceId,
            claimIds: claimIds.filter((claimId) =>
              t.claimEvidence.has(`${claimId}|${evidence.id}`),
            ),
            excerpt: evidence.excerpt,
            excerptOrigin: evidence.excerptOrigin,
            evidenceClass: evidence.evidenceClass,
          })),
        sources: [...sources.values()].map((source) => ({
          sourceId: source.id,
          sourceType: source.sourceType,
          url: source.url,
          title: source.title,
          publishedAt: source.publishedAt,
          accessibility: source.accessibility,
        })),
      };
    });
  }

  // --- row builders ------------------------------------------------------

  /** A row of the given table, only when it belongs to `sessionId`. */
  #own<T extends { readonly sessionId: string }>(
    table: Map<string, T>,
    sessionId: string,
    id: string,
  ): T | null {
    const row = table.get(id);
    return row !== undefined && row.sessionId === sessionId ? row : null;
  }

  /** Right-hand ids of the links whose left side is `leftId`. */
  #linked(table: Map<string, LinkRec>, sessionId: string, leftId: string): string[] {
    return [...table.values()]
      .filter((link) => link.sessionId === sessionId && link.left === leftId)
      .map((link) => link.right);
  }

  #sourceRow(source: SourceRec): SourceRow {
    return {
      sourceId: source.id,
      sourceType: source.sourceType,
      url: source.url,
      canonicalUrl: source.canonicalUrl,
      title: source.title,
      publishedAt: source.publishedAt,
      collectedAt: source.collectedAt,
      accessibility: source.accessibility,
      contentHash: source.contentHash,
      extractedContent: source.extractedContent,
      duplicateOfSourceId: source.duplicateOfSourceId,
    };
  }

  #evidenceRow(t: EvidenceTables, evidence: EvidenceRec, stance: Stance | null): EvidenceRow {
    const source = t.sources.get(evidence.sourceId);
    if (source === undefined) throw new Error("Evidence without a source");
    return {
      evidenceId: evidence.id,
      excerpt: evidence.excerpt,
      excerptOrigin: evidence.excerptOrigin,
      evidenceClass: evidence.evidenceClass,
      stance,
      source: this.#sourceRow(source),
    };
  }

  #claimRowById(t: EvidenceTables, claimId: string): ClaimRow[] {
    const claim = t.claims.get(claimId);
    if (claim === undefined) return [];
    return [
      {
        claimId: claim.id,
        statement: claim.statement,
        claimType: claim.claimType,
        auditStatus: claim.auditStatus,
        minIndependentSources: claim.minIndependentSources,
        evidenceIds: [...t.claimEvidence.values()]
          .filter((link) => link.left === claim.id)
          .map((link) => link.right),
      },
    ];
  }

  /** Evidence linked to the claims, each once, in creation order, with the first link's stance. */
  #evidenceOfClaims(
    t: EvidenceTables,
    sessionId: string,
    claimIds: readonly string[],
  ): { evidence: EvidenceRec; stance: Stance | null }[] {
    const found = new Map<string, { evidence: EvidenceRec; stance: Stance | null }>();
    for (const claimId of claimIds) {
      for (const link of t.claimEvidence.values()) {
        if (link.sessionId !== sessionId || link.left !== claimId) continue;
        const evidence = t.evidence.get(link.right);
        if (evidence !== undefined && !found.has(evidence.id)) {
          found.set(evidence.id, { evidence, stance: link.stance ?? null });
        }
      }
    }
    return [...found.values()].sort((a, b) => a.evidence.seq - b.evidence.seq);
  }

  #evidenceInScope(
    t: EvidenceTables,
    sessionId: string,
    filter: EvidenceFilter,
  ): { evidence: EvidenceRec; stance: Stance | null }[] {
    switch (filter.kind) {
      case "all":
        return [...t.evidence.values()]
          .filter((row) => row.sessionId === sessionId)
          .sort((a, b) => a.seq - b.seq)
          .map((evidence) => ({ evidence, stance: null }));
      case "claim":
        return this.#own(t.claims, sessionId, filter.claimId) === null
          ? []
          : this.#evidenceOfClaims(t, sessionId, [filter.claimId]);
      case "painPoint": {
        if (this.#own(t.painPoints, sessionId, filter.painPointId) === null) return [];
        return this.#linked(t.painPointEvidence, sessionId, filter.painPointId)
          .flatMap((id) => {
            const evidence = t.evidence.get(id);
            return evidence === undefined ? [] : [{ evidence, stance: null }];
          })
          .sort((a, b) => a.evidence.seq - b.evidence.seq);
      }
      case "opportunity":
        return this.#own(t.opportunities, sessionId, filter.opportunityId) === null
          ? []
          : this.#evidenceOfClaims(
              t,
              sessionId,
              this.#linked(t.opportunityClaims, sessionId, filter.opportunityId),
            );
    }
  }

  #painPointRows(t: EvidenceTables, sessionId: string): PainPointRow[] {
    return [...t.painPoints.values()]
      .filter((row) => row.sessionId === sessionId)
      .map((row) => this.#painPointRow(t, row));
  }

  #painPointRow(t: EvidenceTables, painPoint: PainPointRec): PainPointRow {
    return {
      painPointId: painPoint.id,
      title: painPoint.title,
      description: painPoint.description,
      category: painPoint.category,
      validationStatus: painPoint.validationStatus,
      observedFrequency: painPoint.observedFrequency,
      estimatedIntensity: painPoint.estimatedIntensity,
      claims: this.#linked(t.painPointClaims, painPoint.sessionId, painPoint.id).flatMap((id) =>
        this.#claimRowById(t, id),
      ),
      evidence: this.#linked(t.painPointEvidence, painPoint.sessionId, painPoint.id)
        .flatMap((id) => {
          const evidence = t.evidence.get(id);
          return evidence === undefined ? [] : [evidence];
        })
        .sort((a, b) => a.seq - b.seq)
        .map((evidence) => this.#evidenceRow(t, evidence, null)),
    };
  }

  #competitorsOf(t: EvidenceTables, sessionId: string, painPointId: string): CompetitorRow[] {
    return [...t.competitorPainPoints.values()]
      .filter((link) => link.sessionId === sessionId && link.right === painPointId)
      .flatMap((link) => this.#competitorRowById(t, link.left, painPointId));
  }

  #competitorRowById(
    t: EvidenceTables,
    competitorId: string,
    painPointId: string,
  ): CompetitorRow[] {
    const competitor = t.competitors.get(competitorId);
    if (competitor === undefined) return [];
    const link = t.competitorPainPoints.get(`${competitorId}|${painPointId}`);
    const claimIds = this.#linked(t.competitorClaims, competitor.sessionId, competitor.id);
    return [
      {
        competitorId: competitor.id,
        painPointId,
        name: competitor.name,
        competitorType: competitor.competitorType,
        websiteUrl: competitor.websiteUrl,
        features: competitor.features,
        businessModel: competitor.businessModel,
        limitations: competitor.limitations,
        coverage: link?.coverage ?? "none",
        limitationNote: link?.limitationNote ?? null,
        pricingStatus: competitor.pricingStatus,
        pricing: competitor.pricing,
        claims: claimIds.flatMap((id) => this.#claimRowById(t, id)),
        evidence: this.#evidenceOfClaims(t, competitor.sessionId, claimIds).map(({ evidence }) =>
          this.#evidenceRow(t, evidence, null),
        ),
      },
    ];
  }

  #gapsOf(t: EvidenceTables, sessionId: string, painPointId: string): MarketGapRow[] {
    return [...t.marketGaps.values()]
      .filter((gap) => gap.sessionId === sessionId && gap.painPointId === painPointId)
      .flatMap((gap) => this.#gapRowById(t, gap.id));
  }

  #gapRowById(t: EvidenceTables, gapId: string): MarketGapRow[] {
    const gap = t.marketGaps.get(gapId);
    if (gap === undefined) return [];
    const claimIds = this.#linked(t.marketGapClaims, gap.sessionId, gap.id);
    return [
      {
        marketGapId: gap.id,
        painPointId: gap.painPointId,
        title: gap.title,
        description: gap.description,
        claims: claimIds.flatMap((id) => this.#claimRowById(t, id)),
        evidence: this.#evidenceOfClaims(t, gap.sessionId, claimIds).map(({ evidence }) =>
          this.#evidenceRow(t, evidence, null),
        ),
      },
    ];
  }

  #cards(
    t: EvidenceTables,
    sessionId: string,
    painPointId: string | undefined,
  ): OpportunityCardRow[] {
    return [...t.opportunities.values()]
      .filter(
        (row: OpportunityRec) =>
          row.sessionId === sessionId &&
          (painPointId === undefined || row.painPointId === painPointId),
      )
      .map((opportunity) => {
        const claimIds = this.#linked(t.opportunityClaims, sessionId, opportunity.id);
        const sources = new Map<
          string,
          { sourceId: string; sourceType: SourceRec["sourceType"] }
        >();
        for (const { evidence } of this.#evidenceOfClaims(t, sessionId, claimIds)) {
          const source = t.sources.get(evidence.sourceId);
          if (source !== undefined) {
            sources.set(source.id, { sourceId: source.id, sourceType: source.sourceType });
          }
        }
        return {
          opportunityId: opportunity.id,
          painPointId: opportunity.painPointId,
          painPointTitle: t.painPoints.get(opportunity.painPointId)?.title ?? "",
          name: opportunity.unit.name,
          shortDescription: opportunity.unit.shortDescription,
          auditStatus: t.audits.get(opportunity.id)?.auditStatus ?? null,
          sources: [...sources.values()],
        };
      });
  }
}

// The core tsconfig has no DOM or Node lib; the test runtime provides structuredClone.
declare const structuredClone: <T>(value: T) => T;
