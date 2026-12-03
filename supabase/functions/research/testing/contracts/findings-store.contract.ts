import { beforeEach, describe, expect, it } from "vitest";
import {
  auditUnit,
  checkpointFor,
  competitorUnit,
  type ContractHarness,
  type ContractHarnessFactory,
  excerptInput,
  expectRejectedWithoutChange,
  first,
  marketContextUnit,
  marketGapUnit,
  opportunityUnit,
  painPointUnit,
  scoresUnit,
  seedResearch,
  type SeededResearch,
  UNKNOWN_ID,
  validationUnit,
} from "./contract-harness.ts";

/**
 * Behavior every FindingsStore implementation must satisfy (Requirements 14.2, 14.9,
 * 15.3, 21.2, 21.3, 21.4, 27.8). Uses only Port methods plus the harness seeding
 * operations. A unit rejected for a cross-session reference leaves no Port-visible
 * state changed, and that includes its checkpoint.
 */
export function runFindingsStoreContractSuite(createImplementation: ContractHarnessFactory): void {
  describe("FindingsStore contract", () => {
    let h: ContractHarness;
    let sessionA: string;
    let sessionB: string;
    let sourceA: string;
    let sourceB: string;
    /** Rows of session B, used as cross-session reference targets. */
    let foreign: SeededResearch;

    beforeEach(async () => {
      h = await createImplementation();
      sessionA = await h.createSession();
      sessionB = await h.createSession();
      sourceA = await h.seedSource(sessionA, {
        sourceType: "community",
        url: "https://forum.example.com/a",
        extractedContent: "I waste hours chasing late invoices every month.",
      });
      sourceB = await h.seedSource(sessionB, {
        sourceType: "community",
        url: "https://forum.example.com/b",
        extractedContent: "I waste hours chasing late invoices every month.",
      });
      foreign = await seedResearch(h, sessionB);
    });

    const findingsOf = (sessionId: string) => h.findingsStore.loadFindings(sessionId);
    const persistPainPoint = (sourceId = sourceA, sequence = 1) =>
      h.findingsStore.persistPainPointUnit(
        sessionA,
        painPointUnit(sourceId),
        checkpointFor("pain_discovery", sequence),
      );

    describe("persistAudienceProfile", () => {
      const unit = {
        summary: "Freelancers who invoice clients directly.",
        segments: ["Designers"],
        communities: ["r/freelance"],
        vocabulary: ["net 30"],
        queryPlan: [],
        marketPhrases: [],
        builtWithoutEvidence: false,
      };

      it("persists the same profile twice as one profile", async () => {
        await h.findingsStore.persistAudienceProfile(
          sessionA,
          unit,
          checkpointFor("audience_research", 1),
        );
        await h.findingsStore.persistAudienceProfile(
          sessionA,
          unit,
          checkpointFor("audience_research", 2),
        );
        expect((await findingsOf(sessionA)).audienceProfile).toEqual(unit);
        expect((await h.resultsReader.overview(sessionA)).audienceProfile).toEqual(unit);
      });

      it("leaves the profile of another session alone", async () => {
        const before = (await findingsOf(sessionB)).audienceProfile;
        await h.findingsStore.persistAudienceProfile(
          sessionA,
          unit,
          checkpointFor("audience_research", 1),
        );
        expect((await findingsOf(sessionB)).audienceProfile).toEqual(before);
      });
    });

    describe("persistPainPointUnit", () => {
      it("persists the same unit twice as one set of rows with the same ids", async () => {
        const firstResult = await persistPainPoint(sourceA, 1);
        const secondResult = await persistPainPoint(sourceA, 2);
        expect(secondResult).toEqual(firstResult);
        const findings = await findingsOf(sessionA);
        expect(findings.painPoints).toHaveLength(1);
        expect(first(findings.painPoints, "pain point").claims).toHaveLength(1);
        expect(first(findings.painPoints, "pain point").supportingSources).toHaveLength(1);
        expect(
          (await h.resultsReader.evidencePage(sessionA, { kind: "all" }, 100, null)).items,
        ).toHaveLength(1);
        expect(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100)).toHaveLength(1);
      });

      it("stores a new pain point as a candidate and its claims as `needs_review` (rule 4)", async () => {
        await persistPainPoint();
        const painPoint = first((await findingsOf(sessionA)).painPoints, "pain point");
        expect(painPoint.validationStatus).toBe("candidate");
        expect(painPoint.claims.map((claim) => claim.auditStatus)).toEqual(["needs_review"]);
      });

      it("stores the checkpoint with the unit", async () => {
        await persistPainPoint(sourceA, 4);
        expect((await h.checkpointStore.load(sessionA, "pain_discovery"))?.sequence).toBe(4);
      });

      it("rejects a source of another session and changes nothing (rules 1, 2)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () => persistPainPoint(sourceB));
        expect((await findingsOf(sessionA)).painPoints).toEqual([]);
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toBeNull();
      });

      it("does not merge pain points of two sessions", async () => {
        const inA = await persistPainPoint();
        const inB = await h.findingsStore.persistPainPointUnit(
          sessionB,
          painPointUnit(sourceB),
          checkpointFor("pain_discovery", 9),
        );
        expect(inB.painPointId).not.toBe(inA.painPointId);
      });
    });

    describe("persistValidationUnit", () => {
      it("persists the same unit twice as one set of rows", async () => {
        const { painPointId } = await persistPainPoint();
        const unit = validationUnit(painPointId, {
          evidence: [excerptInput(sourceA, "Second passage")],
          claims: [
            {
              statement: "Complaints recur",
              claimType: "interpretation",
              minIndependentSources: 1,
              evidence: [0],
            },
          ],
        });
        await h.findingsStore.persistValidationUnit(
          sessionA,
          unit,
          checkpointFor("pain_validation", 1),
        );
        const once = await findingsOf(sessionA);
        await h.findingsStore.persistValidationUnit(
          sessionA,
          unit,
          checkpointFor("pain_validation", 2),
        );
        expect(await findingsOf(sessionA)).toEqual(once);
        const painPoint = first(once.painPoints, "pain point");
        expect(painPoint).toMatchObject({
          validationStatus: "validated",
          observedFrequency: "recurring",
          estimatedIntensity: "high",
        });
        expect(painPoint.claims).toHaveLength(2);
      });

      it("rejects a pain point of another session and changes nothing (rule 1)", async () => {
        await persistPainPoint();
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistValidationUnit(
            sessionA,
            validationUnit(foreign.painPointId),
            checkpointFor("pain_validation", 7),
          ),
        );
        expect(await h.checkpointStore.load(sessionA, "pain_validation")).toBeNull();
      });

      it("rejects a source of another session and changes nothing (rules 1, 2)", async () => {
        const { painPointId } = await persistPainPoint();
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistValidationUnit(
            sessionA,
            validationUnit(painPointId, { evidence: [excerptInput(sourceB)] }),
            checkpointFor("pain_validation", 1),
          ),
        );
      });

      it("rejects an unknown pain point", async () => {
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.findingsStore.persistValidationUnit(
            sessionA,
            validationUnit(UNKNOWN_ID),
            checkpointFor("pain_validation", 1),
          ),
        );
      });
    });

    describe("persistCompetitorUnit", () => {
      it("persists the same unit twice as one competitor with the same id", async () => {
        const { painPointId } = await persistPainPoint();
        const unit = competitorUnit([painPointId], {
          evidence: [excerptInput(sourceA, "Second passage", { evidenceClass: "commercial" })],
          claims: [
            {
              statement: "InvoiceBot lacks reminders",
              claimType: "fact",
              minIndependentSources: 1,
              evidence: [0],
            },
          ],
        });
        const firstResult = await h.findingsStore.persistCompetitorUnit(
          sessionA,
          unit,
          checkpointFor("market_research", 1),
        );
        const detailOnce = await h.resultsReader.painPointDetail(sessionA, painPointId);
        const secondResult = await h.findingsStore.persistCompetitorUnit(
          sessionA,
          unit,
          checkpointFor("market_research", 2),
        );
        expect(secondResult).toEqual(firstResult);
        expect(await h.resultsReader.painPointDetail(sessionA, painPointId)).toEqual(detailOnce);
        expect((await findingsOf(sessionA)).competitors).toHaveLength(1);
        expect(
          first((await findingsOf(sessionA)).competitors, "competitor").painPointLinks,
        ).toHaveLength(1);
      });

      it("links one competitor to several pain points of the session", async () => {
        const one = await persistPainPoint();
        const two = await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(sourceA, { title: "Slow onboarding", claims: [], evidence: [] }),
          checkpointFor("pain_discovery", 2),
        );
        await h.findingsStore.persistCompetitorUnit(
          sessionA,
          competitorUnit([one.painPointId, two.painPointId]),
          checkpointFor("market_research", 1),
        );
        const competitors = (await findingsOf(sessionA)).competitors;
        expect(competitors).toHaveLength(1);
        expect(
          first(competitors, "competitor")
            .painPointLinks.map((link) => link.painPointId)
            .sort(),
        ).toEqual([one.painPointId, two.painPointId].sort());
      });

      it("rejects a pain point of another session and changes nothing (rule 1)", async () => {
        const { painPointId } = await persistPainPoint();
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistCompetitorUnit(
            sessionA,
            competitorUnit([painPointId, foreign.painPointId]),
            checkpointFor("market_research", 5),
          ),
        );
        expect((await findingsOf(sessionA)).competitors).toEqual([]);
      });

      it("rejects a source of another session and changes nothing (rules 1, 2)", async () => {
        const { painPointId } = await persistPainPoint();
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistCompetitorUnit(
            sessionA,
            competitorUnit([painPointId], { evidence: [excerptInput(sourceB)] }),
            checkpointFor("market_research", 1),
          ),
        );
      });
    });

    describe("persistMarketContext", () => {
      it("persists the same unit twice as one context", async () => {
        const indicatorSource = await h.seedSource(sessionA, {
          sourceType: "official_statistics",
          url: "https://data.example.org/gdp",
          extractedContent: "GDP per capita",
        });
        const unit = marketContextUnit(indicatorSource, {
          evidence: [
            excerptInput(indicatorSource, "GDP per capita", { evidenceClass: "contextual" }),
          ],
        });
        await h.findingsStore.persistMarketContext(
          sessionA,
          unit,
          checkpointFor("market_research", 1),
        );
        const once = await h.resultsReader.marketAnalysis(sessionA);
        await h.findingsStore.persistMarketContext(
          sessionA,
          unit,
          checkpointFor("market_research", 2),
        );
        const twice = await h.resultsReader.marketAnalysis(sessionA);
        expect(twice).toEqual(once);
        expect(twice.marketContext?.indicators).toHaveLength(1);
        expect(twice.marketContext?.indicators[0]?.source.sourceId).toBe(indicatorSource);
      });

      it("rejects an indicator source of another session and changes nothing (rules 1, 2)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistMarketContext(
            sessionA,
            marketContextUnit(foreign.sourceIds[2] ?? ""),
            checkpointFor("market_research", 3),
          ),
        );
        expect((await h.resultsReader.marketAnalysis(sessionA)).marketContext).toBeNull();
      });
    });

    describe("persistMarketGapUnit", () => {
      it("persists the same unit twice as one market gap", async () => {
        const { painPointId } = await persistPainPoint();
        const unit = marketGapUnit(painPointId);
        await h.findingsStore.persistMarketGapUnit(
          sessionA,
          unit,
          checkpointFor("market_gap_analysis", 1),
        );
        const once = await findingsOf(sessionA);
        await h.findingsStore.persistMarketGapUnit(
          sessionA,
          unit,
          checkpointFor("market_gap_analysis", 2),
        );
        const twice = await findingsOf(sessionA);
        expect(twice.marketGaps).toHaveLength(1);
        expect(twice.marketGaps).toEqual(once.marketGaps);
      });

      it("rejects a pain point of another session and changes nothing (rule 1)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistMarketGapUnit(
            sessionA,
            marketGapUnit(foreign.painPointId),
            checkpointFor("market_gap_analysis", 1),
          ),
        );
      });
    });

    describe("persistOpportunityUnit", () => {
      const prepare = async () => {
        const { painPointId } = await persistPainPoint();
        const { competitorId } = await h.findingsStore.persistCompetitorUnit(
          sessionA,
          competitorUnit([painPointId], {
            evidence: [excerptInput(sourceA, "Second passage", { evidenceClass: "commercial" })],
            claims: [
              {
                statement: "InvoiceBot lacks reminders",
                claimType: "fact",
                minIndependentSources: 1,
                evidence: [0],
              },
            ],
          }),
          checkpointFor("market_research", 1),
        );
        await h.findingsStore.persistMarketGapUnit(
          sessionA,
          marketGapUnit(painPointId),
          checkpointFor("market_gap_analysis", 1),
        );
        const marketGapId = first(
          (await findingsOf(sessionA)).marketGaps,
          "market gap",
        ).marketGapId;
        const claimIds = (await h.evidenceStore.listClaimsForAudit(sessionA, null, 100)).map(
          (c) => c.claimId,
        );
        return { painPointId, competitorId, marketGapId, claimIds };
      };

      it("persists the same unit twice as one opportunity with the same id and links", async () => {
        const { painPointId, competitorId, marketGapId, claimIds } = await prepare();
        const unit = opportunityUnit(painPointId, {
          competitorIds: [competitorId],
          marketGapIds: [marketGapId],
          claimIds,
          hypotheses: [{ statement: "Freelancers will pay 10 per month", claimType: "hypothesis" }],
        });
        const firstResult = await h.findingsStore.persistOpportunityUnit(
          sessionA,
          unit,
          checkpointFor("opportunity_generation", 1),
        );
        const once = await findingsOf(sessionA);
        const linksOnce = await h.evidenceStore.listOpportunityClaimLinks(sessionA);
        const secondResult = await h.findingsStore.persistOpportunityUnit(
          sessionA,
          unit,
          checkpointFor("opportunity_generation", 2),
        );
        expect(secondResult).toEqual(firstResult);
        expect(await findingsOf(sessionA)).toEqual(once);
        expect(await h.evidenceStore.listOpportunityClaimLinks(sessionA)).toEqual(linksOnce);
        expect(once.opportunities).toHaveLength(1);
        expect(linksOnce).toHaveLength(claimIds.length + 1);
      });

      it("stores hypotheses and estimates with their own type and never as verified (rules 4, 5)", async () => {
        const { painPointId } = await prepare();
        await h.findingsStore.persistOpportunityUnit(
          sessionA,
          opportunityUnit(painPointId, {
            hypotheses: [
              { statement: "Freelancers will pay 10 per month", claimType: "hypothesis" },
              { statement: "The market holds 100000 freelancers", claimType: "estimate" },
            ],
          }),
          checkpointFor("opportunity_generation", 1),
        );
        const claims = first((await findingsOf(sessionA)).opportunities, "opportunity").claims;
        expect(claims.map((claim) => claim.claimType).sort()).toEqual(["estimate", "hypothesis"]);
        expect(claims.every((claim) => claim.auditStatus === "needs_review")).toBe(true);
      });

      it("rejects a pain point, gap, competitor, or claim of another session and changes nothing (rule 1)", async () => {
        const { painPointId, competitorId, marketGapId, claimIds } = await prepare();
        const foreignClaim = first(
          await h.evidenceStore.listClaimsForAudit(sessionB, null, 100),
          "claim",
        ).claimId;
        const attempts = [
          opportunityUnit(foreign.painPointId),
          opportunityUnit(painPointId, { marketGapIds: [marketGapId, foreign.marketGapId] }),
          opportunityUnit(painPointId, { competitorIds: [competitorId, foreign.competitorId] }),
          opportunityUnit(painPointId, { claimIds: [...claimIds, foreignClaim] }),
        ];
        for (const unit of attempts) {
          await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
            h.findingsStore.persistOpportunityUnit(
              sessionA,
              unit,
              checkpointFor("opportunity_generation", 6),
            ),
          );
        }
        expect(await h.checkpointStore.load(sessionA, "opportunity_generation")).toBeNull();
      });
    });

    describe("persistScoresUnit", () => {
      it("persists the same scores twice as one score per dimension", async () => {
        const { painPointId } = await persistPainPoint();
        const { opportunityId } = await h.findingsStore.persistOpportunityUnit(
          sessionA,
          opportunityUnit(painPointId),
          checkpointFor("opportunity_generation", 1),
        );
        await h.findingsStore.persistScoresUnit(
          sessionA,
          scoresUnit(opportunityId),
          checkpointFor("opportunity_evaluation", 1),
        );
        const once = await h.resultsReader.opportunityDetail(sessionA, opportunityId);
        await h.findingsStore.persistScoresUnit(
          sessionA,
          scoresUnit(opportunityId),
          checkpointFor("opportunity_evaluation", 2),
        );
        const twice = await h.resultsReader.opportunityDetail(sessionA, opportunityId);
        expect(twice?.scores).toEqual(once?.scores);
        expect(twice?.scores).toHaveLength(2);
        expect(twice?.scores.find((score) => score.dimension === "competition")?.value).toBeNull();
      });

      it("rejects an opportunity of another session and changes nothing (rule 1)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistScoresUnit(
            sessionA,
            scoresUnit(foreign.opportunityId),
            checkpointFor("opportunity_evaluation", 4),
          ),
        );
        expect(await h.checkpointStore.load(sessionA, "opportunity_evaluation")).toBeNull();
      });
    });

    describe("persistOpportunityAudit", () => {
      it("persists the same audit twice as one audit", async () => {
        const { painPointId } = await persistPainPoint();
        const { opportunityId } = await h.findingsStore.persistOpportunityUnit(
          sessionA,
          opportunityUnit(painPointId),
          checkpointFor("opportunity_generation", 1),
        );
        expect(
          (await h.resultsReader.opportunities(sessionA)).opportunities[0]?.auditStatus,
        ).toBeNull();
        const unit = auditUnit(opportunityId, painPointId);
        await h.findingsStore.persistOpportunityAudit(
          sessionA,
          unit,
          checkpointFor("evidence_audit", 1),
        );
        const once = await h.resultsReader.opportunityAudit(sessionA, opportunityId);
        await h.findingsStore.persistOpportunityAudit(
          sessionA,
          unit,
          checkpointFor("evidence_audit", 2),
        );
        expect(await h.resultsReader.opportunityAudit(sessionA, opportunityId)).toEqual(once);
        expect(once).toMatchObject({
          auditStatus: "partially_supported",
          confidenceLevel: "medium",
        });
        expect((await h.resultsReader.opportunities(sessionA)).opportunities).toHaveLength(1);
      });

      it("rejects an opportunity or pain point of another session and changes nothing (rule 1)", async () => {
        const { painPointId } = await persistPainPoint();
        const { opportunityId } = await h.findingsStore.persistOpportunityUnit(
          sessionA,
          opportunityUnit(painPointId),
          checkpointFor("opportunity_generation", 1),
        );
        const attempts = [
          auditUnit(foreign.opportunityId, painPointId),
          auditUnit(opportunityId, foreign.painPointId),
        ];
        for (const unit of attempts) {
          await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
            h.findingsStore.persistOpportunityAudit(
              sessionA,
              unit,
              checkpointFor("evidence_audit", 3),
            ),
          );
        }
      });
    });

    describe("recordLimitations", () => {
      it("keeps one row per (session, stage, code) and stores the latest count", async () => {
        await h.findingsStore.recordLimitations(sessionA, "pain_discovery", [
          { code: "single_source_type", count: 1 },
        ]);
        await h.findingsStore.recordLimitations(sessionA, "pain_discovery", [
          { code: "single_source_type", count: 3 },
        ]);
        await h.findingsStore.recordLimitations(sessionA, "market_research", [
          { code: "single_source_type", count: 2 },
        ]);
        const limitations = (await h.resultsReader.overview(sessionA)).limitations;
        expect(limitations).toHaveLength(2);
        expect(limitations.find((row) => row.stage === "pain_discovery")?.count).toBe(3);
        expect(limitations.find((row) => row.stage === "market_research")?.count).toBe(2);
      });

      it("does not touch the limitations of another session", async () => {
        const before = (await h.resultsReader.overview(sessionB)).limitations;
        await h.findingsStore.recordLimitations(sessionA, "pain_discovery", [
          { code: "no_sources_found", count: 1 },
        ]);
        expect((await h.resultsReader.overview(sessionB)).limitations).toEqual(before);
      });
    });

    describe("loadFindings", () => {
      it("returns an empty snapshot for a session without findings", async () => {
        expect(await findingsOf(sessionA)).toEqual({
          audienceProfile: null,
          painPoints: [],
          competitors: [],
          marketGaps: [],
          opportunities: [],
        });
      });

      it("returns only rows of the requested session", async () => {
        await persistPainPoint();
        const inB = await findingsOf(sessionB);
        expect(inB.painPoints.map((row) => row.painPointId)).toEqual([foreign.painPointId]);
        expect(inB.opportunities.map((row) => row.opportunityId)).toEqual([foreign.opportunityId]);
        expect((await findingsOf(sessionA)).painPoints.map((row) => row.painPointId)).not.toContain(
          foreign.painPointId,
        );
      });

      it("reports commercial support only for a linked claim with a supporting commercial Excerpt", async () => {
        const { painPointId } = await persistPainPoint();
        await h.findingsStore.persistOpportunityUnit(
          sessionA,
          opportunityUnit(painPointId),
          checkpointFor("opportunity_generation", 1),
        );
        const bare = first((await findingsOf(sessionA)).opportunities, "opportunity");
        expect(bare.hasCommercialSupport).toBe(false);
        const backed = first((await findingsOf(sessionB)).opportunities, "opportunity");
        expect(backed.opportunityId).toBe(foreign.opportunityId);
        expect(backed.hasCommercialSupport).toBe(true);
      });
    });

    describe("session removal (rule 7)", () => {
      it("removes the findings, checkpoints, and limitations of the session only", async () => {
        await seedResearch(h, sessionA, { audited: true });
        await h.findingsStore.recordLimitations(sessionA, "pain_discovery", [
          { code: "no_sources_found", count: 1 },
        ]);
        const beforeB = await findingsOf(sessionB);
        await h.removeSession(sessionA);
        expect(await findingsOf(sessionA)).toEqual({
          audienceProfile: null,
          painPoints: [],
          competitors: [],
          marketGaps: [],
          opportunities: [],
        });
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toBeNull();
        expect((await h.resultsReader.overview(sessionA)).limitations).toEqual([]);
        expect(await findingsOf(sessionB)).toEqual(beforeB);
      });
    });
  });
}
