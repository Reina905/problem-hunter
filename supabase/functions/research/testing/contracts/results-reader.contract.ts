import { beforeEach, describe, expect, it } from "vitest";
import {
  type ContractHarness,
  type ContractHarnessFactory,
  first,
  seedResearch,
  type SeededResearch,
  snapshotSession,
  UNKNOWN_ID,
} from "./contract-harness.ts";

/**
 * Behavior every ResultsReader implementation must satisfy (Requirements 14.2, 14.9,
 * 21.2, 21.3, 21.4, 21.11, 24.5, 27.8). The data is built through the write Ports, so
 * the suite proves that what the stores persist is what the reader returns. Every
 * method filters on the session, so an identifier of another session answers like a
 * missing one.
 */
export function runResultsReaderContractSuite(createImplementation: ContractHarnessFactory): void {
  describe("ResultsReader contract", () => {
    let h: ContractHarness;
    let sessionA: string;
    let sessionB: string;
    let empty: string;
    let a: SeededResearch;
    let b: SeededResearch;

    beforeEach(async () => {
      h = await createImplementation();
      sessionA = await h.createSession();
      sessionB = await h.createSession();
      empty = await h.createSession();
      a = await seedResearch(h, sessionA, { audited: true });
      b = await seedResearch(h, sessionB, { audited: true });
    });

    const allEvidence = async (sessionId: string) =>
      (await h.resultsReader.evidencePage(sessionId, { kind: "all" }, 1000, null)).items;

    describe("a session without findings", () => {
      it("returns empty rows and null for every method", async () => {
        const r = h.resultsReader;
        expect(await r.overview(empty)).toMatchObject({
          audienceProfile: null,
          painPoints: [],
          opportunities: [],
          limitations: [],
          competitorCount: 0,
        });
        expect(await r.painPoints(empty)).toEqual({ painPoints: [] });
        expect(await r.painPointDetail(empty, UNKNOWN_ID)).toBeNull();
        expect((await r.marketAnalysis(empty)).analyses).toEqual([]);
        expect(await r.opportunities(empty)).toEqual({ opportunities: [] });
        expect(await r.opportunityDetail(empty, UNKNOWN_ID)).toBeNull();
        expect(await r.evidencePage(empty, { kind: "all" }, 10, null)).toEqual({
          items: [],
          nextCursor: null,
        });
        expect(await r.opportunityAudit(empty, UNKNOWN_ID)).toBeNull();
        expect(await r.traceBundle(empty, UNKNOWN_ID)).toBeNull();
      });
    });

    describe("overview", () => {
      it("counts the rows of the session, with every audit status present", async () => {
        const overview = await h.resultsReader.overview(sessionA);
        expect(overview.painPoints.map((row) => row.painPointId)).toEqual([a.painPointId]);
        expect(overview.opportunities.map((row) => row.opportunityId)).toEqual([a.opportunityId]);
        expect(overview.competitorCount).toBe(1);
        const counts = overview.claimCountsByAuditStatus;
        expect(counts.verified).toBe(1);
        expect(counts.contradicted).toBe(1);
        const claims = await h.evidenceStore.listClaimsForAudit(sessionA, null, 100);
        expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(claims.length);
      });
    });

    describe("painPoints and painPointDetail", () => {
      it("returns the pain point with its stored validation, claims, and evidence", async () => {
        const { painPoints } = await h.resultsReader.painPoints(sessionA);
        const row = first(painPoints, "pain point");
        expect(row).toMatchObject({
          painPointId: a.painPointId,
          validationStatus: "validated",
          observedFrequency: "recurring",
          estimatedIntensity: "high",
        });
        expect(row.claims).toHaveLength(2);
        expect(row.evidence).toHaveLength(2);
        expect(row.evidence.every((item) => a.sourceIds.includes(item.source.sourceId))).toBe(true);
      });

      it("returns the competitors, market gaps, and opportunities of the pain point", async () => {
        const detail = await h.resultsReader.painPointDetail(sessionA, a.painPointId);
        expect(detail?.painPoint.painPointId).toBe(a.painPointId);
        expect(detail?.competitors.map((row) => row.competitorId)).toEqual([a.competitorId]);
        expect(detail?.marketGaps.map((row) => row.marketGapId)).toEqual([a.marketGapId]);
        expect(detail?.opportunities.map((row) => row.opportunityId)).toEqual([a.opportunityId]);
      });

      it("answers an identifier of another session like a missing one", async () => {
        expect(await h.resultsReader.painPointDetail(sessionA, b.painPointId)).toBeNull();
        expect(await h.resultsReader.painPointDetail(sessionA, UNKNOWN_ID)).toBeNull();
      });
    });

    describe("marketAnalysis", () => {
      it("returns one analysis per pain point with its competitors, gaps, and market context", async () => {
        const market = await h.resultsReader.marketAnalysis(sessionA);
        const analysis = first(market.analyses, "analysis");
        expect(analysis.painPointId).toBe(a.painPointId);
        expect(analysis.summary).not.toBeNull();
        expect(analysis.competitors).toHaveLength(1);
        expect(analysis.marketGaps).toHaveLength(1);
        expect(market.marketContext?.indicators).toHaveLength(1);
        expect(market.marketContext?.indicators[0]?.source.sourceId).toBe(a.sourceIds[2]);
      });

      it("scopes to one pain point and returns nothing for a pain point of another session", async () => {
        const scoped = await h.resultsReader.marketAnalysis(sessionA, a.painPointId);
        expect(scoped.analyses.map((row) => row.painPointId)).toEqual([a.painPointId]);
        const foreign = await h.resultsReader.marketAnalysis(sessionA, b.painPointId);
        expect(foreign.analyses).toEqual([]);
        expect(foreign.marketContext).toBeNull();
      });
    });

    describe("opportunities and opportunityDetail", () => {
      it("returns the card with the audit status and the sources of its claims", async () => {
        const { opportunities } = await h.resultsReader.opportunities(sessionA);
        const card = first(opportunities, "opportunity");
        expect(card).toMatchObject({
          opportunityId: a.opportunityId,
          painPointId: a.painPointId,
          auditStatus: "partially_supported",
        });
        expect(card.sources.length).toBeGreaterThan(0);
        expect(card.sources.every((source) => a.sourceIds.includes(source.sourceId))).toBe(true);
      });

      it("filters the cards by pain point and returns none for a pain point of another session", async () => {
        const scoped = await h.resultsReader.opportunities(sessionA, a.painPointId);
        expect(scoped.opportunities).toHaveLength(1);
        expect(
          (await h.resultsReader.opportunities(sessionA, b.painPointId)).opportunities,
        ).toEqual([]);
      });

      it("returns the full opportunity with scores, competitors, gaps, claims, and evidence", async () => {
        const detail = await h.resultsReader.opportunityDetail(sessionA, a.opportunityId);
        expect(detail).toMatchObject({
          opportunityId: a.opportunityId,
          painPointId: a.painPointId,
          auditStatus: "partially_supported",
          persona: null,
        });
        expect(detail?.scores).toHaveLength(2);
        expect(detail?.competitors.map((row) => row.competitorId)).toEqual([a.competitorId]);
        expect(detail?.marketGaps.map((row) => row.marketGapId)).toEqual([a.marketGapId]);
        expect(detail?.claims.length).toBe(4);
        expect(detail?.evidence.every((item) => a.sourceIds.includes(item.source.sourceId))).toBe(
          true,
        );
      });

      it("answers an identifier of another session like a missing one", async () => {
        expect(await h.resultsReader.opportunityDetail(sessionA, b.opportunityId)).toBeNull();
      });
    });

    describe("evidencePage", () => {
      it("pages through every Evidence_Record of the session exactly once", async () => {
        const total = await allEvidence(sessionA);
        expect(total.length).toBeGreaterThanOrEqual(4);
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 50; guard += 1) {
          const page = await h.resultsReader.evidencePage(sessionA, { kind: "all" }, 2, cursor);
          expect(page.items.length).toBeLessThanOrEqual(2);
          seen.push(...page.items.map((item) => item.evidenceId));
          cursor = page.nextCursor;
          if (cursor === null) break;
        }
        expect(cursor).toBeNull();
        expect(seen).toEqual(total.map((item) => item.evidenceId));
        expect(new Set(seen).size).toBe(seen.length);
      });

      it("never returns evidence of another session", async () => {
        const idsOfB = new Set((await allEvidence(sessionB)).map((item) => item.evidenceId));
        const idsOfA = (await allEvidence(sessionA)).map((item) => item.evidenceId);
        expect(idsOfA.some((id) => idsOfB.has(id))).toBe(false);
      });

      it("filters by claim, pain point, and opportunity", async () => {
        const byClaim = await h.resultsReader.evidencePage(
          sessionA,
          { kind: "claim", claimId: a.verifiedClaimId },
          100,
          null,
        );
        expect(byClaim.items).toHaveLength(1);
        expect(byClaim.items[0]?.stance).toBe("supports");
        const contradicted = await h.resultsReader.evidencePage(
          sessionA,
          { kind: "claim", claimId: a.contradictedClaimId },
          100,
          null,
        );
        expect(contradicted.items.map((item) => item.stance).sort()).toEqual([
          "contradicts",
          "supports",
        ]);
        const byPainPoint = await h.resultsReader.evidencePage(
          sessionA,
          { kind: "painPoint", painPointId: a.painPointId },
          100,
          null,
        );
        expect(byPainPoint.items).toHaveLength(2);
        const byOpportunity = await h.resultsReader.evidencePage(
          sessionA,
          { kind: "opportunity", opportunityId: a.opportunityId },
          100,
          null,
        );
        expect(byOpportunity.items.length).toBeGreaterThanOrEqual(3);
      });

      it("returns an empty page for a scope of another session", async () => {
        const filters = [
          { kind: "claim", claimId: b.verifiedClaimId },
          { kind: "painPoint", painPointId: b.painPointId },
          { kind: "opportunity", opportunityId: b.opportunityId },
        ] as const;
        for (const filter of filters) {
          expect(await h.resultsReader.evidencePage(sessionA, filter, 100, null)).toEqual({
            items: [],
            nextCursor: null,
          });
        }
      });
    });

    describe("opportunityAudit", () => {
      it("returns the audit with its claims, contradicting evidence, and cited sources", async () => {
        const audit = await h.resultsReader.opportunityAudit(sessionA, a.opportunityId);
        expect(audit).toMatchObject({
          opportunityId: a.opportunityId,
          auditStatus: "partially_supported",
          confidenceLevel: "medium",
          findingCodes: ["single_source_type"],
        });
        expect(audit?.claims).toHaveLength(4);
        expect(audit?.contradictingEvidence).toHaveLength(1);
        expect(audit?.contradictingEvidence[0]?.source.sourceId).toBe(a.contradictingSourceId);
        const sourceIds = audit?.sources.map((source) => source.sourceId) ?? [];
        expect(sourceIds.length).toBeGreaterThan(0);
        expect(sourceIds.every((id) => a.sourceIds.includes(id))).toBe(true);
        expect(audit?.excerptsBySource.map((entry) => entry.sourceId).sort()).toEqual(
          [...sourceIds].sort(),
        );
        expect(
          audit?.sources.find((source) => source.sourceId === a.sourceIds[0])?.accessibility,
        ).toBe("accessible");
      });

      it("returns null before the audit is persisted and for an opportunity of another session", async () => {
        const fresh = await h.createSession();
        const unaudited = await seedResearch(h, fresh);
        expect(await h.resultsReader.opportunityAudit(fresh, unaudited.opportunityId)).toBeNull();
        expect(await h.resultsReader.opportunityAudit(sessionA, b.opportunityId)).toBeNull();
      });
    });

    describe("traceBundle (Requirement 24.5)", () => {
      it("returns the opportunity with its pain point, claims, evidence, and sources", async () => {
        const bundle = await h.resultsReader.traceBundle(sessionA, a.opportunityId);
        expect(bundle?.opportunityId).toBe(a.opportunityId);
        expect(bundle?.painPoint.painPointId).toBe(a.painPointId);
        expect(bundle?.claims).toHaveLength(4);
        expect(bundle?.evidence.length).toBeGreaterThan(0);
        expect(bundle?.sources.length).toBeGreaterThan(0);
      });

      it("references only rows of one session and no dangling identifier", async () => {
        for (const [sessionId, seeded, other] of [
          [sessionA, a, b],
          [sessionB, b, a],
        ] as const) {
          const bundle = await h.resultsReader.traceBundle(sessionId, seeded.opportunityId);
          if (bundle === null) throw new Error("Expected a trace bundle");
          const claimIds = new Set(bundle.claims.map((claim) => claim.claimId));
          const sourceIds = new Set(bundle.sources.map((source) => source.sourceId));
          const ownEvidence = new Set(
            (await allEvidence(sessionId)).map((item) => item.evidenceId),
          );
          const otherClaims = new Set(
            (await h.evidenceStore.listClaimsForAudit(other.sessionId, null, 100)).map(
              (claim) => claim.claimId,
            ),
          );
          expect(bundle.painPoint.painPointId).toBe(seeded.painPointId);
          for (const source of bundle.sources) expect(seeded.sourceIds).toContain(source.sourceId);
          for (const item of bundle.evidence) {
            expect(sourceIds.has(item.sourceId)).toBe(true);
            expect(ownEvidence.has(item.evidenceId)).toBe(true);
            for (const claimId of item.claimIds) expect(claimIds.has(claimId)).toBe(true);
          }
          for (const claimId of claimIds) expect(otherClaims.has(claimId)).toBe(false);
        }
      });

      it("returns null for an opportunity of another session, an unknown one, or a removed session", async () => {
        expect(await h.resultsReader.traceBundle(sessionA, b.opportunityId)).toBeNull();
        expect(await h.resultsReader.traceBundle(sessionA, UNKNOWN_ID)).toBeNull();
        await h.removeSession(sessionA);
        expect(await h.resultsReader.traceBundle(sessionA, a.opportunityId)).toBeNull();
        expect(await h.resultsReader.traceBundle(sessionB, b.opportunityId)).not.toBeNull();
      });

      it("holds only persisted claim and source fields", async () => {
        const bundle = await h.resultsReader.traceBundle(sessionA, a.opportunityId);
        const verified = bundle?.claims.find((claim) => claim.claimId === a.verifiedClaimId);
        expect(verified).toMatchObject({ claimType: "fact", auditStatus: "verified" });
        const claimKeys = Object.keys(first(bundle?.claims ?? [], "claim")).sort();
        expect(claimKeys).toEqual(["auditStatus", "claimId", "claimType", "statement"]);
      });
    });

    describe("session isolation and removal", () => {
      it("never returns a row of another session from any list method", async () => {
        const r = h.resultsReader;
        const ownPainPoints = (await r.painPoints(sessionB)).painPoints.map(
          (row) => row.painPointId,
        );
        expect(ownPainPoints).toEqual([b.painPointId]);
        expect((await r.overview(sessionB)).opportunities.map((row) => row.opportunityId)).toEqual([
          b.opportunityId,
        ]);
        const evidence = await allEvidence(sessionB);
        expect(evidence.every((item) => b.sourceIds.includes(item.source.sourceId))).toBe(true);
        const market = await r.marketAnalysis(sessionB);
        expect(market.analyses.every((row) => row.painPointId === b.painPointId)).toBe(true);
        expect(
          market.marketContext?.indicators.every((row) =>
            b.sourceIds.includes(row.source.sourceId),
          ),
        ).toBe(true);
      });

      it("does not change any state when it reads", async () => {
        const before = await snapshotSession(h, sessionA);
        await h.resultsReader.opportunityDetail(sessionA, a.opportunityId);
        await h.resultsReader.opportunityAudit(sessionA, a.opportunityId);
        await h.resultsReader.traceBundle(sessionA, a.opportunityId);
        await h.resultsReader.evidencePage(sessionA, { kind: "all" }, 1, null);
        expect(await snapshotSession(h, sessionA)).toEqual(before);
      });

      it("returns empty rows for a removed session and leaves other sessions alone (rule 7)", async () => {
        const beforeB = await snapshotSession(h, sessionB);
        await h.removeSession(sessionA);
        const r = h.resultsReader;
        expect((await r.overview(sessionA)).painPoints).toEqual([]);
        expect((await r.opportunities(sessionA)).opportunities).toEqual([]);
        expect(await allEvidence(sessionA)).toEqual([]);
        expect(await r.painPointDetail(sessionA, a.painPointId)).toBeNull();
        expect(await r.opportunityDetail(sessionA, a.opportunityId)).toBeNull();
        expect(await r.opportunityAudit(sessionA, a.opportunityId)).toBeNull();
        expect(await snapshotSession(h, sessionB)).toEqual(beforeB);
      });
    });
  });
}
