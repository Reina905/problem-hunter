import { beforeEach, describe, expect, it } from "vitest";
import type { AuditBatch } from "../../application/ports/evidence-store.ts";
import {
  checkpointFor,
  type ContractHarness,
  type ContractHarnessFactory,
  excerptInput,
  expectRejectedWithoutChange,
  first,
  PAIN_CLAIM,
  seedResearch,
  UNKNOWN_ID,
} from "./contract-harness.ts";

const emptyBatch: AuditBatch = {
  accessibility: [],
  duplicates: [],
  contradictions: [],
  claimStatuses: [],
};

/**
 * Behavior every EvidenceStore implementation must satisfy (Requirements 14.2, 14.9,
 * 21.2, 21.3, 21.4, 27.8). Uses only Port methods plus the harness seeding operations.
 */
export function runEvidenceStoreContractSuite(createImplementation: ContractHarnessFactory): void {
  describe("EvidenceStore contract", () => {
    let h: ContractHarness;
    let sessionA: string;
    let sessionB: string;
    let sourceA: string;
    let sourceB: string;

    beforeEach(async () => {
      h = await createImplementation();
      sessionA = await h.createSession();
      sessionB = await h.createSession();
      const extractedContent =
        "I waste hours chasing late invoices every month. Second passage here.";
      sourceA = await h.seedSource(sessionA, {
        sourceType: "community",
        url: "https://forum.example.com/a",
        extractedContent,
      });
      sourceB = await h.seedSource(sessionB, {
        sourceType: "community",
        url: "https://forum.example.com/b",
        extractedContent,
      });
    });

    const evidenceOf = async (sessionId: string) =>
      (await h.resultsReader.evidencePage(sessionId, { kind: "all" }, 1000, null)).items;
    const claimInput = (
      statement: string,
      claimType: "fact" | "interpretation" | "hypothesis" = "fact",
    ) => ({
      statement,
      claimType,
      minIndependentSources: 1,
      evidence: [],
    });

    describe("upsertEvidence", () => {
      it("persists the same Excerpt twice as one row with the same id", async () => {
        const first1 = await h.evidenceStore.upsertEvidence(sessionA, [excerptInput(sourceA)]);
        const second = await h.evidenceStore.upsertEvidence(sessionA, [excerptInput(sourceA)]);
        expect(second).toEqual(first1);
        expect(await evidenceOf(sessionA)).toHaveLength(1);
      });

      it("returns ids in input order and gives different Excerpts different ids", async () => {
        const ids = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA, "Second passage here"),
          excerptInput(sourceA, "I waste hours chasing late invoices every month"),
        ]);
        expect(ids).toHaveLength(2);
        expect(ids[0]).not.toBe(ids[1]);
        const again = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA, "I waste hours chasing late invoices every month"),
        ]);
        expect(again[0]).toBe(ids[1]);
      });

      it("keeps one row per (source, Excerpt) and a separate row per source", async () => {
        const other = await h.seedSource(sessionA, {
          sourceType: "web",
          url: "https://blog.example.com/a",
        });
        const [onFirst] = await h.evidenceStore.upsertEvidence(sessionA, [excerptInput(sourceA)]);
        const [onOther] = await h.evidenceStore.upsertEvidence(sessionA, [excerptInput(other)]);
        expect(onOther).not.toBe(onFirst);
        expect(await evidenceOf(sessionA)).toHaveLength(2);
      });

      it("rejects a source of another session and changes nothing (rules 1, 2)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.evidenceStore.upsertEvidence(sessionA, [excerptInput(sourceB)]),
        );
      });

      it("rejects the whole batch when one entry is foreign (atomic)", async () => {
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.evidenceStore.upsertEvidence(sessionA, [excerptInput(sourceA), excerptInput(sourceB)]),
        );
        expect(await evidenceOf(sessionA)).toEqual([]);
      });

      it("rejects an unknown source id", async () => {
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.upsertEvidence(sessionA, [excerptInput(UNKNOWN_ID)]),
        );
      });
    });

    describe("upsertClaims", () => {
      it("persists the same claim twice as one row with the same id", async () => {
        const [evidenceId] = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA),
        ]);
        const input = { ...claimInput(PAIN_CLAIM), evidenceIds: [evidenceId ?? ""] };
        const firstIds = await h.evidenceStore.upsertClaims(sessionA, [input]);
        const secondIds = await h.evidenceStore.upsertClaims(sessionA, [input]);
        expect(secondIds).toEqual(firstIds);
        const rows = await h.evidenceStore.listClaimsForAudit(sessionA, null, 100);
        expect(rows).toHaveLength(1);
        expect(first(rows, "claim").links).toHaveLength(1);
      });

      it("links evidence with the stance `supports` and starts at `needs_review`", async () => {
        const [evidenceId] = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA),
        ]);
        await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [evidenceId ?? ""] },
        ]);
        const row = first(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100), "claim");
        expect(row.auditStatus).toBe("needs_review");
        expect(row.links.map((link) => link.stance)).toEqual(["supports"]);
        expect(row.links[0]?.source.sourceId).toBe(sourceA);
      });

      it("returns ids in input order", async () => {
        const ids = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput("Bravo claim"), evidenceIds: [] },
          { ...claimInput("Alpha claim"), evidenceIds: [] },
        ]);
        const again = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput("Alpha claim"), evidenceIds: [] },
        ]);
        expect(again[0]).toBe(ids[1]);
      });

      it("keeps the type and the audit status of an existing claim (rule 3)", async () => {
        const [evidenceId] = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA),
        ]);
        const [claimId] = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [evidenceId ?? ""] },
        ]);
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          {
            ...emptyBatch,
            claimStatuses: [{ claimId: claimId ?? "", auditStatus: "partially_supported" }],
          },
          checkpointFor("evidence_audit", 1),
        );
        const again = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM, "hypothesis"), evidenceIds: [evidenceId ?? ""] },
        ]);
        expect(again).toEqual([claimId]);
        expect(
          first(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100), "claim"),
        ).toMatchObject({
          claimType: "fact",
          auditStatus: "partially_supported",
        });
      });

      it("keeps the same statement in two sessions as two claims", async () => {
        const [inA] = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [] },
        ]);
        const [inB] = await h.evidenceStore.upsertClaims(sessionB, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [] },
        ]);
        expect(inA).not.toBe(inB);
      });

      it("rejects evidence of another session and changes nothing (rules 1, 2)", async () => {
        const [foreign] = await h.evidenceStore.upsertEvidence(sessionB, [excerptInput(sourceB)]);
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.evidenceStore.upsertClaims(sessionA, [
            { ...claimInput(PAIN_CLAIM), evidenceIds: [foreign ?? ""] },
          ]),
        );
        expect(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100)).toEqual([]);
      });

      it("rejects an unknown evidence id", async () => {
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.upsertClaims(sessionA, [
            { ...claimInput(PAIN_CLAIM), evidenceIds: [UNKNOWN_ID] },
          ]),
        );
      });
    });

    describe("listClaimsForAudit", () => {
      beforeEach(async () => {
        await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput("Charlie claim"), evidenceIds: [] },
          { ...claimInput("Alpha claim"), evidenceIds: [] },
          { ...claimInput("Bravo claim"), evidenceIds: [] },
        ]);
        await h.evidenceStore.upsertClaims(sessionB, [
          { ...claimInput("Other session"), evidenceIds: [] },
        ]);
      });

      it("returns the claims of the session in ascending dedupe-key order", async () => {
        const rows = await h.evidenceStore.listClaimsForAudit(sessionA, null, 100);
        expect(rows.map((row) => row.statement)).toEqual([
          "Alpha claim",
          "Bravo claim",
          "Charlie claim",
        ]);
      });

      it("pages with the last dedupe key and honors the limit", async () => {
        const page1 = await h.evidenceStore.listClaimsForAudit(sessionA, null, 2);
        expect(page1).toHaveLength(2);
        const page2 = await h.evidenceStore.listClaimsForAudit(
          sessionA,
          page1[1]?.dedupeKey ?? null,
          2,
        );
        expect(page2.map((row) => row.statement)).toEqual(["Charlie claim"]);
        expect(await h.evidenceStore.listClaimsForAudit(sessionA, null, 0)).toEqual([]);
      });

      it("never returns a claim of another session", async () => {
        const rows = await h.evidenceStore.listClaimsForAudit(sessionB, null, 100);
        expect(rows.map((row) => row.statement)).toEqual(["Other session"]);
      });
    });

    describe("listOpportunityClaimLinks", () => {
      it("returns the links of the session and none of another session", async () => {
        const seeded = await seedResearch(h, sessionA);
        const links = await h.evidenceStore.listOpportunityClaimLinks(sessionA);
        expect(links.length).toBeGreaterThanOrEqual(3);
        expect(new Set(links.map((link) => link.opportunityId))).toEqual(
          new Set([seeded.opportunityId]),
        );
        expect(await h.evidenceStore.listOpportunityClaimLinks(sessionB)).toEqual([]);
      });
    });

    describe("applyAuditBatch", () => {
      const supportedClaim = async (claimType: "fact" | "interpretation" = "fact") => {
        const [evidenceId] = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA),
        ]);
        const [claimId] = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM, claimType), evidenceIds: [evidenceId ?? ""] },
        ]);
        return { claimId: claimId ?? "", evidenceId: evidenceId ?? "" };
      };
      const statusOf = async (): Promise<string | undefined> =>
        (await h.evidenceStore.listClaimsForAudit(sessionA, null, 100))[0]?.auditStatus;

      it("applies accessibility, duplicate marks, and claim statuses", async () => {
        const { claimId } = await supportedClaim();
        const duplicate = await h.seedSource(sessionA, {
          sourceType: "web",
          url: "https://mirror.example.com/a",
        });
        await h.evidenceStore.upsertEvidence(sessionA, [excerptInput(duplicate, "Mirror passage")]);
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          {
            accessibility: [
              { sourceId: sourceA, status: "accessible" },
              { sourceId: duplicate, status: "inaccessible" },
            ],
            duplicates: [{ sourceId: duplicate, duplicateOfSourceId: sourceA }],
            contradictions: [],
            claimStatuses: [{ claimId, auditStatus: "partially_supported" }],
          },
          checkpointFor("evidence_audit", 1),
        );
        const row = first(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100), "claim");
        expect(row.auditStatus).toBe("partially_supported");
        expect(row.links[0]?.source.accessibility).toBe("accessible");
        const mirror = (await evidenceOf(sessionA)).find(
          (item) => item.source.sourceId === duplicate,
        );
        expect(mirror?.source.accessibility).toBe("inaccessible");
        expect(mirror?.source.duplicateOfSourceId).toBe(sourceA);
      });

      it("persists the same batch twice as one set of rows", async () => {
        const { claimId } = await supportedClaim();
        const batch: AuditBatch = {
          accessibility: [{ sourceId: sourceA, status: "accessible" }],
          duplicates: [],
          contradictions: [{ claimId, evidence: excerptInput(sourceA, "Second passage here") }],
          claimStatuses: [{ claimId, auditStatus: "partially_supported" }],
        };
        await h.evidenceStore.applyAuditBatch(sessionA, batch, checkpointFor("evidence_audit", 1));
        const once = await h.evidenceStore.listClaimsForAudit(sessionA, null, 100);
        const evidenceOnce = await evidenceOf(sessionA);
        await h.evidenceStore.applyAuditBatch(sessionA, batch, checkpointFor("evidence_audit", 2));
        expect(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100)).toEqual(once);
        expect(await evidenceOf(sessionA)).toEqual(evidenceOnce);
        const links = first(once, "claim").links;
        expect(links.map((link) => link.stance).sort()).toEqual(["contradicts", "supports"]);
      });

      it("accepts `verified` for a fact with a supporting extracted Excerpt on an accessible source (rule 4)", async () => {
        const { claimId } = await supportedClaim();
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          {
            ...emptyBatch,
            accessibility: [{ sourceId: sourceA, status: "accessible" }],
            claimStatuses: [{ claimId, auditStatus: "verified" }],
          },
          checkpointFor("evidence_audit", 1),
        );
        expect(await statusOf()).toBe("verified");
      });

      it("rejects `verified` on an inaccessible source and leaves everything unchanged (rule 4)", async () => {
        const { claimId } = await supportedClaim();
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            {
              ...emptyBatch,
              accessibility: [{ sourceId: sourceA, status: "inaccessible" }],
              claimStatuses: [{ claimId, auditStatus: "verified" }],
            },
            checkpointFor("evidence_audit", 1),
          ),
        );
        expect(await statusOf()).toBe("needs_review");
      });

      it("rejects `verified` on a source that is still unchecked (rule 4)", async () => {
        const { claimId } = await supportedClaim();
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            { ...emptyBatch, claimStatuses: [{ claimId, auditStatus: "verified" }] },
            checkpointFor("evidence_audit", 1),
          ),
        );
      });

      it("rejects `verified` when the only support is a search snippet (rule 4)", async () => {
        const [evidenceId] = await h.evidenceStore.upsertEvidence(sessionA, [
          excerptInput(sourceA, "Snippet text", { excerptOrigin: "search_snippet" }),
        ]);
        const [claimId] = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [evidenceId ?? ""] },
        ]);
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            {
              ...emptyBatch,
              accessibility: [{ sourceId: sourceA, status: "accessible" }],
              claimStatuses: [{ claimId: claimId ?? "", auditStatus: "verified" }],
            },
            checkpointFor("evidence_audit", 1),
          ),
        );
      });

      it("rejects `verified` for a claim without any link (rule 4)", async () => {
        const [claimId] = await h.evidenceStore.upsertClaims(sessionA, [
          { ...claimInput(PAIN_CLAIM), evidenceIds: [] },
        ]);
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            {
              ...emptyBatch,
              accessibility: [{ sourceId: sourceA, status: "accessible" }],
              claimStatuses: [{ claimId: claimId ?? "", auditStatus: "verified" }],
            },
            checkpointFor("evidence_audit", 1),
          ),
        );
      });

      it("rejects `verified` for a claim that is not a fact (rule 5)", async () => {
        const { claimId } = await supportedClaim("interpretation");
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            {
              ...emptyBatch,
              accessibility: [{ sourceId: sourceA, status: "accessible" }],
              claimStatuses: [{ claimId, auditStatus: "verified" }],
            },
            checkpointFor("evidence_audit", 1),
          ),
        );
      });

      it("rejects marking a source inaccessible while a verified claim depends on it (rule 4)", async () => {
        const { claimId } = await supportedClaim();
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          {
            ...emptyBatch,
            accessibility: [{ sourceId: sourceA, status: "accessible" }],
            claimStatuses: [{ claimId, auditStatus: "verified" }],
          },
          checkpointFor("evidence_audit", 1),
        );
        await expectRejectedWithoutChange(h, [sessionA], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            { ...emptyBatch, accessibility: [{ sourceId: sourceA, status: "inaccessible" }] },
            checkpointFor("evidence_audit", 2),
          ),
        );
        expect(await statusOf()).toBe("verified");
      });

      it("rejects a source, claim, or duplicate target of another session and changes nothing (rules 1, 2)", async () => {
        const { claimId } = await supportedClaim();
        const [foreignClaim] = await h.evidenceStore.upsertClaims(sessionB, [
          { ...claimInput("Claim of B"), evidenceIds: [] },
        ]);
        const attempts: AuditBatch[] = [
          { ...emptyBatch, accessibility: [{ sourceId: sourceB, status: "accessible" }] },
          { ...emptyBatch, duplicates: [{ sourceId: sourceA, duplicateOfSourceId: sourceB }] },
          {
            ...emptyBatch,
            claimStatuses: [{ claimId: foreignClaim ?? "", auditStatus: "unsupported" }],
          },
          { ...emptyBatch, contradictions: [{ claimId, evidence: excerptInput(sourceB) }] },
          {
            ...emptyBatch,
            contradictions: [{ claimId: foreignClaim ?? "", evidence: excerptInput(sourceA) }],
          },
        ];
        for (const batch of attempts) {
          await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
            h.evidenceStore.applyAuditBatch(sessionA, batch, checkpointFor("evidence_audit", 1)),
          );
        }
      });

      it("applies nothing from a batch that contains one invalid entry (atomic)", async () => {
        const { claimId } = await supportedClaim();
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.evidenceStore.applyAuditBatch(
            sessionA,
            {
              ...emptyBatch,
              accessibility: [{ sourceId: sourceA, status: "accessible" }],
              claimStatuses: [
                { claimId, auditStatus: "partially_supported" },
                { claimId: UNKNOWN_ID, auditStatus: "unsupported" },
              ],
            },
            checkpointFor("evidence_audit", 1),
          ),
        );
      });

      it("ignores a lower-sequence checkpoint but still applies the batch (rule 6)", async () => {
        const { claimId } = await supportedClaim();
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          emptyBatch,
          checkpointFor("evidence_audit", 5),
        );
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          { ...emptyBatch, claimStatuses: [{ claimId, auditStatus: "unsupported" }] },
          checkpointFor("evidence_audit", 3),
        );
        expect((await h.checkpointStore.load(sessionA, "evidence_audit"))?.sequence).toBe(5);
        expect(await statusOf()).toBe("unsupported");
      });

      it("does not reopen a completed checkpoint (rule 6)", async () => {
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          emptyBatch,
          checkpointFor("evidence_audit", 1),
        );
        await h.checkpointStore.markComplete(sessionA, "evidence_audit");
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          emptyBatch,
          checkpointFor("evidence_audit", 9),
        );
        expect((await h.checkpointStore.load(sessionA, "evidence_audit"))?.sequence).toBe(1);
      });
    });

    describe("session removal (rule 7)", () => {
      it("removes the evidence and claims of the session and leaves other sessions alone", async () => {
        await seedResearch(h, sessionA, { audited: true });
        await seedResearch(h, sessionB, { audited: true });
        const beforeB = await h.evidenceStore.listClaimsForAudit(sessionB, null, 100);
        await h.removeSession(sessionA);
        expect(await evidenceOf(sessionA)).toEqual([]);
        expect(await h.evidenceStore.listClaimsForAudit(sessionA, null, 100)).toEqual([]);
        expect(await h.evidenceStore.listOpportunityClaimLinks(sessionA)).toEqual([]);
        expect(await h.evidenceStore.listClaimsForAudit(sessionB, null, 100)).toEqual(beforeB);
      });
    });
  });
}
