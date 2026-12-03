import { beforeEach, describe, expect, it } from "vitest";
import {
  checkpointFor,
  type ContractHarness,
  type ContractHarnessFactory,
  expectRejectedWithoutChange,
  painPointUnit,
  seedResearch,
  validationUnit,
} from "./contract-harness.ts";

/**
 * Behavior every CheckpointStore implementation must satisfy (Requirements 14.2,
 * 21.2, 21.4, 27.8). A checkpoint is written only together with a unit, so the suite
 * writes through the Findings_Store and the Evidence_Store and reads through `load`.
 * Rule 6: a lower or equal sequence is ignored and a completed checkpoint is never
 * reopened. The completed state is observed through that rule, because `load` returns
 * the checkpoint and not its completion flag.
 */
export function runCheckpointStoreContractSuite(
  createImplementation: ContractHarnessFactory,
): void {
  describe("CheckpointStore contract", () => {
    let h: ContractHarness;
    let sessionA: string;
    let sessionB: string;

    beforeEach(async () => {
      h = await createImplementation();
      sessionA = await h.createSession();
      sessionB = await h.createSession();
    });

    const writeAudience = (sessionId: string, sequence: number) =>
      h.findingsStore.persistAudienceProfile(
        sessionId,
        {
          summary: "Freelancers who invoice clients directly.",
          segments: [],
          communities: [],
          vocabulary: [],
          queryPlan: [],
          marketPhrases: [],
          builtWithoutEvidence: false,
        },
        checkpointFor("audience_research", sequence),
      );
    const sequenceOf = async (sessionId: string, stage: Parameters<typeof checkpointFor>[0]) =>
      (await h.checkpointStore.load(sessionId, stage))?.sequence ?? null;

    describe("load", () => {
      it("returns null when no checkpoint exists", async () => {
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toBeNull();
      });

      it("returns the checkpoint written with a unit, equal to what was written", async () => {
        await writeAudience(sessionA, 3);
        expect(await h.checkpointStore.load(sessionA, "audience_research")).toEqual(
          checkpointFor("audience_research", 3),
        );
      });

      it("returns the validated cursor of a stage with a cursor", async () => {
        const source = await h.seedSource(sessionA, {
          sourceType: "community",
          url: "https://forum.example.com/a",
        });
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source),
          checkpointFor("pain_discovery", 2),
        );
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toEqual(
          checkpointFor("pain_discovery", 2),
        );
      });

      it("keeps one checkpoint per session and stage", async () => {
        await writeAudience(sessionA, 3);
        expect(await h.checkpointStore.load(sessionB, "audience_research")).toBeNull();
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toBeNull();
        await writeAudience(sessionB, 1);
        expect(await sequenceOf(sessionA, "audience_research")).toBe(3);
        expect(await sequenceOf(sessionB, "audience_research")).toBe(1);
      });
    });

    describe("monotonic sequence (rule 6)", () => {
      it("stores the same checkpoint twice as one checkpoint", async () => {
        await writeAudience(sessionA, 2);
        await writeAudience(sessionA, 2);
        expect(await h.checkpointStore.load(sessionA, "audience_research")).toEqual(
          checkpointFor("audience_research", 2),
        );
      });

      it("replaces the checkpoint with a higher sequence", async () => {
        await writeAudience(sessionA, 1);
        await writeAudience(sessionA, 4);
        expect(await sequenceOf(sessionA, "audience_research")).toBe(4);
      });

      it("ignores a lower sequence from every writing Port", async () => {
        await writeAudience(sessionA, 6);
        await writeAudience(sessionA, 2);
        expect(await sequenceOf(sessionA, "audience_research")).toBe(6);

        await h.evidenceStore.applyAuditBatch(
          sessionA,
          { accessibility: [], duplicates: [], contradictions: [], claimStatuses: [] },
          checkpointFor("evidence_audit", 5),
        );
        await h.evidenceStore.applyAuditBatch(
          sessionA,
          { accessibility: [], duplicates: [], contradictions: [], claimStatuses: [] },
          checkpointFor("evidence_audit", 1),
        );
        expect(await sequenceOf(sessionA, "evidence_audit")).toBe(5);
      });

      it("still persists the rows of a unit whose checkpoint is ignored", async () => {
        const source = await h.seedSource(sessionA, {
          sourceType: "community",
          url: "https://forum.example.com/a",
        });
        await writeAudience(sessionA, 1);
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source),
          checkpointFor("pain_discovery", 5),
        );
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source, { title: "Slow onboarding", claims: [], evidence: [] }),
          checkpointFor("pain_discovery", 2),
        );
        expect((await h.findingsStore.loadFindings(sessionA)).painPoints).toHaveLength(2);
        expect(await sequenceOf(sessionA, "pain_discovery")).toBe(5);
      });

      it("does not advance the checkpoint of a rejected unit (rule 1)", async () => {
        const foreign = await seedResearch(h, sessionB);
        const source = await h.seedSource(sessionA, {
          sourceType: "community",
          url: "https://forum.example.com/a",
        });
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source),
          checkpointFor("pain_discovery", 1),
        );
        await h.findingsStore.persistValidationUnit(
          sessionA,
          validationUnit(
            (await h.findingsStore.loadFindings(sessionA)).painPoints[0]?.painPointId ?? "",
          ),
          checkpointFor("pain_validation", 1),
        );
        await expectRejectedWithoutChange(h, [sessionA, sessionB], () =>
          h.findingsStore.persistValidationUnit(
            sessionA,
            validationUnit(foreign.painPointId),
            checkpointFor("pain_validation", 9),
          ),
        );
        expect(await sequenceOf(sessionA, "pain_validation")).toBe(1);
      });
    });

    describe("save", () => {
      it("stores a checkpoint without a unit and ignores a lower or equal sequence", async () => {
        await h.checkpointStore.save(sessionA, checkpointFor("opportunity_generation", 3));
        await h.checkpointStore.save(sessionA, checkpointFor("opportunity_generation", 2));
        expect(await sequenceOf(sessionA, "opportunity_generation")).toBe(3);
      });
      it("does not reopen a completed checkpoint", async () => {
        await h.checkpointStore.save(sessionA, checkpointFor("opportunity_generation", 1));
        await h.checkpointStore.markComplete(sessionA, "opportunity_generation");
        await h.checkpointStore.save(sessionA, checkpointFor("opportunity_generation", 4));
        expect(await sequenceOf(sessionA, "opportunity_generation")).toBe(1);
      });
    });
    describe("markComplete", () => {
      it("does not reopen a completed checkpoint for a higher sequence (rule 6)", async () => {
        await writeAudience(sessionA, 2);
        await h.checkpointStore.markComplete(sessionA, "audience_research");
        await writeAudience(sessionA, 8);
        expect(await h.checkpointStore.load(sessionA, "audience_research")).toEqual(
          checkpointFor("audience_research", 2),
        );
      });

      it("does not reopen a completed checkpoint through the Evidence_Store (rule 6)", async () => {
        const batch = { accessibility: [], duplicates: [], contradictions: [], claimStatuses: [] };
        await h.evidenceStore.applyAuditBatch(sessionA, batch, checkpointFor("evidence_audit", 1));
        await h.checkpointStore.markComplete(sessionA, "evidence_audit");
        await h.evidenceStore.applyAuditBatch(sessionA, batch, checkpointFor("evidence_audit", 7));
        expect(await sequenceOf(sessionA, "evidence_audit")).toBe(1);
      });

      it("stays complete when called twice", async () => {
        await writeAudience(sessionA, 2);
        await h.checkpointStore.markComplete(sessionA, "audience_research");
        await h.checkpointStore.markComplete(sessionA, "audience_research");
        await writeAudience(sessionA, 3);
        expect(await sequenceOf(sessionA, "audience_research")).toBe(2);
      });

      it("completes only the given stage of the given session", async () => {
        const source = await h.seedSource(sessionA, {
          sourceType: "community",
          url: "https://forum.example.com/a",
        });
        await writeAudience(sessionA, 1);
        await writeAudience(sessionB, 1);
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source),
          checkpointFor("pain_discovery", 1),
        );
        await h.checkpointStore.markComplete(sessionA, "audience_research");
        await writeAudience(sessionB, 5);
        await h.findingsStore.persistPainPointUnit(
          sessionA,
          painPointUnit(source),
          checkpointFor("pain_discovery", 5),
        );
        expect(await sequenceOf(sessionB, "audience_research")).toBe(5);
        expect(await sequenceOf(sessionA, "pain_discovery")).toBe(5);
        expect(await sequenceOf(sessionA, "audience_research")).toBe(1);
      });

      it("keeps the checkpoint readable after completion", async () => {
        await writeAudience(sessionA, 2);
        await h.checkpointStore.markComplete(sessionA, "audience_research");
        expect(await sequenceOf(sessionA, "audience_research")).toBe(2);
      });

      it("changes nothing when the stage wrote no checkpoint", async () => {
        await h.checkpointStore.markComplete(sessionA, "pain_discovery");
        expect(await h.checkpointStore.load(sessionA, "pain_discovery")).toBeNull();
      });
    });

    describe("session removal (rule 7)", () => {
      it("removes the checkpoints of the session and keeps those of other sessions", async () => {
        await writeAudience(sessionA, 2);
        await writeAudience(sessionB, 3);
        await h.removeSession(sessionA);
        expect(await h.checkpointStore.load(sessionA, "audience_research")).toBeNull();
        expect(await sequenceOf(sessionB, "audience_research")).toBe(3);
      });
    });
  });
}
