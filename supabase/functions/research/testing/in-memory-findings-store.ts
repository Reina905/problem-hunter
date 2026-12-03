import type { SourceType } from "@problem-hunter/contracts";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type {
  AudienceUnit,
  CompetitorUnit,
  FindingsSnapshot,
  FindingsStore,
  LimitationRecord,
  MarketContextUnit,
  MarketGapUnit,
  OpportunityAuditUnit,
  OpportunityUnit,
  PainPointUnit,
  ScoresUnit,
  SnapshotClaim,
  ValidationUnit,
} from "../application/ports/findings-store.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import { normalizeKey } from "../domain/evidence/text-normalize.ts";
import {
  type ClaimRec,
  EvidenceDataError,
  type InMemoryEvidenceData,
} from "./in-memory-evidence-data.ts";

export function toSnapshotClaim(claim: ClaimRec): SnapshotClaim {
  return {
    claimId: claim.id,
    statement: claim.statement,
    claimType: claim.claimType,
    auditStatus: claim.auditStatus,
    minIndependentSources: claim.minIndependentSources,
  };
}

/**
 * Test double of the FindingsStore. Each `persist*` call is one atomic unit with its
 * checkpoint write. A repeated unit leaves one set of rows and returns the existing ids.
 */
export class InMemoryFindingsStore implements FindingsStore {
  readonly #data: InMemoryEvidenceData;

  constructor(data: InMemoryEvidenceData) {
    this.#data = data;
  }

  persistAudienceProfile(
    sessionId: string,
    unit: AudienceUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistAudienceProfile", () => {
      this.#data.requireSession(sessionId);
      this.#data.tables.audiences.set(sessionId, { sessionId, unit: structuredClone(unit) });
      this.#data.saveCheckpoint(sessionId, checkpoint);
    });
  }

  persistPainPointUnit(
    sessionId: string,
    unit: PainPointUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly painPointId: string }> {
    return this.#data.write("persistPainPointUnit", () => {
      const d = this.#data;
      const t = d.tables;
      const { evidenceIds, claimIds } = d.upsertEmbedded(sessionId, unit.evidence, unit.claims);
      const dedupeKey = normalizeKey(unit.title);
      let painPoint = [...t.painPoints.values()].find(
        (row) => row.sessionId === sessionId && row.dedupeKey === dedupeKey,
      );
      if (painPoint === undefined) {
        painPoint = {
          id: d.newId(),
          sessionId,
          dedupeKey,
          title: unit.title,
          description: unit.description,
          category: unit.category,
          validationStatus: "candidate",
          observedFrequency: null,
          estimatedIntensity: null,
          confidenceLevel: null,
          independentSourceCount: 0,
        };
        t.painPoints.set(painPoint.id, painPoint);
      }
      this.#linkPainPoint(sessionId, painPoint.id, evidenceIds, claimIds);
      d.saveCheckpoint(sessionId, checkpoint);
      return { painPointId: painPoint.id };
    });
  }

  persistValidationUnit(
    sessionId: string,
    unit: ValidationUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistValidationUnit", () => {
      const d = this.#data;
      const painPoint = d.resolve(d.tables.painPoints, sessionId, unit.painPointId);
      const { evidenceIds, claimIds } = d.upsertEmbedded(sessionId, unit.evidence, unit.claims);
      painPoint.estimatedIntensity = unit.estimatedIntensity;
      painPoint.observedFrequency = unit.observedFrequency;
      painPoint.validationStatus = unit.validationStatus;
      painPoint.independentSourceCount = unit.independentSourceCount;
      this.#linkPainPoint(sessionId, painPoint.id, evidenceIds, claimIds);
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }

  persistCompetitorUnit(
    sessionId: string,
    unit: CompetitorUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly competitorId: string }> {
    return this.#data.write("persistCompetitorUnit", () => {
      const d = this.#data;
      const t = d.tables;
      const painPoints = unit.painPointLinks.map((link) =>
        d.resolve(t.painPoints, sessionId, link.painPointId),
      );
      const { claimIds } = d.upsertEmbedded(sessionId, unit.evidence, unit.claims);
      const nameKey = normalizeKey(unit.name);
      let competitor = [...t.competitors.values()].find(
        (row) => row.sessionId === sessionId && row.nameKey === nameKey,
      );
      if (competitor === undefined) {
        competitor = {
          id: d.newId(),
          sessionId,
          nameKey,
          name: unit.name,
          competitorType: unit.competitorType,
          websiteUrl: unit.websiteUrl,
          features: [...unit.features],
          businessModel: unit.businessModel,
          limitations: [...unit.limitations],
          pricingStatus: unit.pricingStatus,
          pricing: unit.pricing,
        };
        t.competitors.set(competitor.id, competitor);
      }
      unit.painPointLinks.forEach((link, index) => {
        const painPoint = painPoints[index];
        if (painPoint === undefined) return;
        d.link(t.competitorPainPoints, sessionId, competitor, painPoint, {
          coverage: link.coverage,
          limitationNote: link.limitationNote,
        });
        if (link.analysisSummary !== null) {
          t.analyses.set(painPoint.id, {
            sessionId,
            painPointId: painPoint.id,
            summary: link.analysisSummary,
          });
        }
      });
      for (const claimId of claimIds) {
        d.link(t.competitorClaims, sessionId, competitor, d.resolve(t.claims, sessionId, claimId));
      }
      d.saveCheckpoint(sessionId, checkpoint);
      return { competitorId: competitor.id };
    });
  }

  persistMarketContext(
    sessionId: string,
    unit: MarketContextUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistMarketContext", () => {
      const d = this.#data;
      const t = d.tables;
      for (const indicator of unit.indicators) d.resolve(t.sources, sessionId, indicator.sourceId);
      const { claimIds } = d.upsertEmbedded(sessionId, unit.evidence, unit.claims);
      t.marketContexts.set(sessionId, {
        sessionId,
        indicators: unit.indicators.map((indicator) => ({ ...indicator })),
      });
      for (const claimId of claimIds) {
        d.linkToSession(t.marketContextClaims, sessionId, d.resolve(t.claims, sessionId, claimId));
      }
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }

  persistMarketGapUnit(
    sessionId: string,
    unit: MarketGapUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistMarketGapUnit", () => {
      const d = this.#data;
      const t = d.tables;
      const painPoint = d.resolve(t.painPoints, sessionId, unit.painPointId);
      const { claimIds } = d.upsertEmbedded(sessionId, unit.evidence, unit.claims);
      const dedupeKey = normalizeKey(unit.title);
      let gap = [...t.marketGaps.values()].find(
        (row) =>
          row.sessionId === sessionId &&
          row.painPointId === painPoint.id &&
          row.dedupeKey === dedupeKey,
      );
      if (gap === undefined) {
        gap = {
          id: d.newId(),
          sessionId,
          painPointId: painPoint.id,
          dedupeKey,
          title: unit.title,
          description: unit.description,
        };
        t.marketGaps.set(gap.id, gap);
      }
      for (const claimId of claimIds) {
        d.link(t.marketGapClaims, sessionId, gap, d.resolve(t.claims, sessionId, claimId));
      }
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }

  persistOpportunityUnit(
    sessionId: string,
    unit: OpportunityUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly opportunityId: string }> {
    return this.#data.write("persistOpportunityUnit", () => {
      const d = this.#data;
      const t = d.tables;
      const painPoint = d.resolve(t.painPoints, sessionId, unit.painPointId);
      const gaps = unit.marketGapIds.map((id) => d.resolve(t.marketGaps, sessionId, id));
      const competitors = unit.competitorIds.map((id) => d.resolve(t.competitors, sessionId, id));
      const claims = unit.claimIds.map((id) => d.resolve(t.claims, sessionId, id));
      for (const hypothesis of unit.hypotheses) {
        if (hypothesis.claimType !== "hypothesis" && hypothesis.claimType !== "estimate") {
          throw new EvidenceDataError("INVALID_UNIT");
        }
      }
      const hypothesisIds = d.upsertClaimRows(
        sessionId,
        unit.hypotheses.map((hypothesis) => ({
          statement: hypothesis.statement,
          claimType: hypothesis.claimType,
          minIndependentSources: 1,
          evidenceIds: [],
        })),
      );
      const dedupeKey = normalizeKey(unit.name);
      let opportunity = [...t.opportunities.values()].find(
        (row) =>
          row.sessionId === sessionId &&
          row.painPointId === painPoint.id &&
          row.dedupeKey === dedupeKey,
      );
      if (opportunity === undefined) {
        opportunity = {
          id: d.newId(),
          sessionId,
          painPointId: painPoint.id,
          dedupeKey,
          unit: structuredClone(unit),
        };
        t.opportunities.set(opportunity.id, opportunity);
      }
      for (const gap of gaps) d.link(t.opportunityMarketGaps, sessionId, opportunity, gap);
      for (const competitor of competitors) {
        d.link(t.opportunityCompetitors, sessionId, opportunity, competitor);
      }
      for (const claim of claims) d.link(t.opportunityClaims, sessionId, opportunity, claim);
      for (const claimId of hypothesisIds) {
        d.link(
          t.opportunityClaims,
          sessionId,
          opportunity,
          d.resolve(t.claims, sessionId, claimId),
        );
      }
      d.saveCheckpoint(sessionId, checkpoint);
      return { opportunityId: opportunity.id };
    });
  }

  persistScoresUnit(
    sessionId: string,
    unit: ScoresUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistScoresUnit", () => {
      const d = this.#data;
      for (const entry of unit.opportunities) {
        const opportunity = d.resolve(d.tables.opportunities, sessionId, entry.opportunityId);
        for (const score of entry.scores) {
          const key = `${opportunity.id}|${score.dimension}`;
          const existing = d.tables.scores.get(key);
          if (existing === undefined) {
            d.tables.scores.set(key, {
              sessionId,
              opportunityId: opportunity.id,
              dimension: score.dimension,
              value: score.value,
              rationale: score.rationale,
            });
          } else {
            existing.value = score.value;
            existing.rationale = score.rationale;
          }
        }
      }
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }

  persistOpportunityAudit(
    sessionId: string,
    unit: OpportunityAuditUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("persistOpportunityAudit", () => {
      const d = this.#data;
      const t = d.tables;
      const opportunities = unit.audits.map((audit) =>
        d.resolve(t.opportunities, sessionId, audit.opportunityId),
      );
      const painPoints = unit.painPointConfidence.map((entry) =>
        d.resolve(t.painPoints, sessionId, entry.painPointId),
      );
      unit.audits.forEach((audit, index) => {
        const opportunity = opportunities[index];
        if (opportunity === undefined) return;
        t.audits.set(opportunity.id, {
          sessionId,
          opportunityId: opportunity.id,
          auditStatus: audit.auditStatus,
          confidenceLevel: audit.confidenceLevel,
          findingCodes: [...audit.findingCodes],
          summary: audit.summary,
        });
      });
      unit.painPointConfidence.forEach((entry, index) => {
        const painPoint = painPoints[index];
        if (painPoint !== undefined) painPoint.confidenceLevel = entry.confidenceLevel;
      });
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }

  recordLimitations(
    sessionId: string,
    stage: ResearchStage,
    limitations: readonly LimitationRecord[],
  ): Promise<void> {
    return this.#data.write("recordLimitations", () => {
      const t = this.#data.tables;
      this.#data.requireSession(sessionId);
      for (const item of limitations) {
        const key = `${sessionId}|${stage}|${item.code}`;
        const existing = t.limitations.get(key);
        if (existing === undefined) {
          t.limitations.set(key, { sessionId, stage, code: item.code, count: item.count });
        } else {
          existing.count = item.count;
        }
      }
    });
  }

  loadFindings(sessionId: string): Promise<FindingsSnapshot> {
    return this.#data.read("loadFindings", () => {
      const t = this.#data.tables;
      const inSession = <T extends { readonly sessionId: string }>(rows: Iterable<T>): T[] =>
        [...rows].filter((row) => row.sessionId === sessionId);
      const claimsOf = (
        links: Iterable<{ left: string; right: string; sessionId: string }>,
        owner: string,
      ) =>
        inSession(links)
          .filter((link) => link.left === owner)
          .flatMap((link) => {
            const claim = t.claims.get(link.right);
            return claim === undefined ? [] : [toSnapshotClaim(claim)];
          });
      const evidenceOfClaim = (claimId: string) =>
        inSession(t.claimEvidence.values())
          .filter((link) => link.left === claimId)
          .flatMap((link) => {
            const evidence = t.evidence.get(link.right);
            return evidence === undefined ? [] : [{ evidence, stance: link.stance }];
          });
      return {
        audienceProfile: t.audiences.get(sessionId)?.unit ?? null,
        painPoints: inSession(t.painPoints.values()).map((painPoint) => {
          const sources = new Map<string, { sourceId: string; sourceType: SourceType }>();
          for (const link of inSession(t.painPointEvidence.values())) {
            if (link.left !== painPoint.id) continue;
            const evidence = t.evidence.get(link.right);
            const source = evidence === undefined ? undefined : t.sources.get(evidence.sourceId);
            if (source !== undefined) {
              sources.set(source.id, { sourceId: source.id, sourceType: source.sourceType });
            }
          }
          return {
            painPointId: painPoint.id,
            title: painPoint.title,
            description: painPoint.description,
            category: painPoint.category,
            validationStatus: painPoint.validationStatus,
            observedFrequency: painPoint.observedFrequency,
            estimatedIntensity: painPoint.estimatedIntensity,
            claims: claimsOf(t.painPointClaims.values(), painPoint.id),
            supportingSources: [...sources.values()],
          };
        }),
        competitors: inSession(t.competitors.values()).map((competitor) => ({
          competitorId: competitor.id,
          name: competitor.name,
          pricingStatus: competitor.pricingStatus,
          limitations: competitor.limitations,
          painPointLinks: inSession(t.competitorPainPoints.values())
            .filter((link) => link.left === competitor.id)
            .map((link) => ({ painPointId: link.right, coverage: link.coverage ?? "none" })),
          claims: claimsOf(t.competitorClaims.values(), competitor.id),
        })),
        marketGaps: inSession(t.marketGaps.values()).map((gap) => ({
          marketGapId: gap.id,
          painPointId: gap.painPointId,
          title: gap.title,
          description: gap.description,
          claims: claimsOf(t.marketGapClaims.values(), gap.id),
        })),
        opportunities: inSession(t.opportunities.values()).map((opportunity) => {
          const claims = claimsOf(t.opportunityClaims.values(), opportunity.id);
          return {
            opportunityId: opportunity.id,
            painPointId: opportunity.painPointId,
            name: opportunity.unit.name,
            marketGapIds: inSession(t.opportunityMarketGaps.values())
              .filter((link) => link.left === opportunity.id)
              .map((link) => link.right),
            competitorIds: inSession(t.opportunityCompetitors.values())
              .filter((link) => link.left === opportunity.id)
              .map((link) => link.right),
            claims,
            hasCommercialSupport: claims.some((claim) =>
              evidenceOfClaim(claim.claimId).some(
                (entry) =>
                  entry.stance === "supports" && entry.evidence.evidenceClass === "commercial",
              ),
            ),
          };
        }),
      };
    });
  }

  #linkPainPoint(
    sessionId: string,
    painPointId: string,
    evidenceIds: readonly string[],
    claimIds: readonly string[],
  ): void {
    const d = this.#data;
    const t = d.tables;
    const painPoint = d.resolve(t.painPoints, sessionId, painPointId);
    for (const id of evidenceIds) {
      d.link(t.painPointEvidence, sessionId, painPoint, d.resolve(t.evidence, sessionId, id));
    }
    for (const id of claimIds) {
      d.link(t.painPointClaims, sessionId, painPoint, d.resolve(t.claims, sessionId, id));
    }
  }
}

// The core tsconfig has no DOM or Node lib; the test runtime provides structuredClone.
declare const structuredClone: <T>(value: T) => T;
