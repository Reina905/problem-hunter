import { describe, expect, it } from "vitest";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { EvidenceInput } from "../application/ports/evidence-store.ts";
import { InMemoryAgentRunRecorder } from "./in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "./in-memory-checkpoint-store.ts";
import { EvidenceDataError, InMemoryEvidenceData } from "./in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "./in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "./in-memory-findings-store.ts";
import { InMemoryResultsReader } from "./in-memory-results-reader.ts";

const checkpoint = (sequence: number): StageCheckpoint => ({
  stage: "pain_discovery",
  version: 1,
  sequence,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 0,
  cursor: { batchIndex: 0 },
});

function setup() {
  const data = new InMemoryEvidenceData();
  const a = data.createSession();
  const b = data.createSession();
  return {
    data,
    a,
    b,
    evidence: new InMemoryEvidenceStore(data),
    findings: new InMemoryFindingsStore(data),
    checkpoints: new InMemoryCheckpointStore(data),
    recorder: new InMemoryAgentRunRecorder(data),
    reader: new InMemoryResultsReader(data),
  };
}

const excerptOf = (sourceId: string, excerpt = "I waste hours on invoices"): EvidenceInput => ({
  sourceId,
  excerpt,
  excerptOrigin: "extracted_content",
  evidenceClass: "direct",
});

const painUnit = (sourceId: string) => ({
  title: "Invoice chasing",
  description: "Late payments",
  affectedAudience: "Freelancers",
  category: "finance",
  consequences: [],
  currentSolutions: [],
  evidence: [excerptOf(sourceId)],
  claims: [
    {
      statement: "Freelancers lose hours chasing invoices",
      claimType: "fact" as const,
      minIndependentSources: 1,
      evidence: [0],
    },
  ],
});

describe("in-memory evidence doubles", () => {
  it("rejects a cross-session source and leaves no state change (rules 1, 2)", async () => {
    const { data, a, b, evidence } = setup();
    const foreign = data.seedSource(b, { sourceType: "web", url: "https://example.com/x" });
    const before = data.rowCounts();
    await expect(evidence.upsertEvidence(a, [excerptOf(foreign)])).rejects.toMatchObject({
      code: "CROSS_SESSION_LINK",
    });
    expect(data.rowCounts()).toEqual(before);
  });

  it("is idempotent for evidence and claims and keeps type and status (rule 3)", async () => {
    const { data, a, findings, evidence } = setup();
    const source = data.seedSource(a, { sourceType: "web", url: "https://example.com/x" });
    const first = await findings.persistPainPointUnit(a, painUnit(source), checkpoint(1));
    const second = await findings.persistPainPointUnit(a, painUnit(source), checkpoint(2));
    expect(second).toEqual(first);
    expect(data.rowCounts()).toMatchObject({ evidence: 1, claims: 1, painPoints: 1 });
    const [claimId] = await evidence.upsertClaims(a, [
      {
        statement: "Freelancers lose hours chasing invoices",
        claimType: "hypothesis",
        minIndependentSources: 1,
        evidence: [],
        evidenceIds: [],
      },
    ]);
    const [row] = await evidence.listClaimsForAudit(a, null, 10);
    expect(row).toMatchObject({ claimId, claimType: "fact", auditStatus: "needs_review" });
  });

  it("verifies only with accessible extracted support, and only facts (rules 4, 5)", async () => {
    const { data, a, findings, evidence } = setup();
    const source = data.seedSource(a, { sourceType: "web", url: "https://example.com/x" });
    await findings.persistPainPointUnit(a, painUnit(source), checkpoint(1));
    const [row] = await evidence.listClaimsForAudit(a, null, 10);
    const verify = (accessibility: "accessible" | "inaccessible") =>
      evidence.applyAuditBatch(
        a,
        {
          accessibility: [{ sourceId: source, status: accessibility }],
          duplicates: [],
          contradictions: [],
          claimStatuses: [{ claimId: row?.claimId ?? "", auditStatus: "verified" }],
        },
        checkpoint(2),
      );
    await expect(verify("inaccessible")).rejects.toMatchObject({
      code: "VERIFIED_WITHOUT_SUPPORT",
    });
    expect((await evidence.listClaimsForAudit(a, null, 10))[0]?.auditStatus).toBe("needs_review");
    await verify("accessible");
    expect((await evidence.listClaimsForAudit(a, null, 10))[0]?.auditStatus).toBe("verified");
    await expect(data.setSourceAccessibility(a, source, "inaccessible")).rejects.toBeInstanceOf(
      EvidenceDataError,
    );

    const [hypothesisId] = await evidence.upsertClaims(a, [
      {
        statement: "A guess",
        claimType: "hypothesis",
        minIndependentSources: 1,
        evidence: [],
        evidenceIds: await evidence.upsertEvidence(a, [excerptOf(source, "other")]),
      },
    ]);
    await expect(
      evidence.applyAuditBatch(
        a,
        {
          accessibility: [],
          duplicates: [],
          contradictions: [],
          claimStatuses: [{ claimId: hypothesisId ?? "", auditStatus: "verified" }],
        },
        checkpoint(3),
      ),
    ).rejects.toMatchObject({ code: "VERIFIED_NOT_FACT" });
  });

  it("ignores lower sequences and never reopens a completed checkpoint (rule 6)", async () => {
    const { a, checkpoints } = setup();
    checkpoints.seed(a, checkpoint(3));
    checkpoints.seed(a, checkpoint(2));
    expect((await checkpoints.load(a, "pain_discovery"))?.sequence).toBe(3);
    await checkpoints.markComplete(a, "pain_discovery");
    checkpoints.seed(a, checkpoint(9));
    expect((await checkpoints.load(a, "pain_discovery"))?.sequence).toBe(3);
  });

  it("removes every dependent row with the session (rule 7)", async () => {
    const { data, a, b, findings } = setup();
    const source = data.seedSource(a, { sourceType: "web", url: "https://example.com/x" });
    await findings.persistPainPointUnit(a, painUnit(source), checkpoint(1));
    data.removeSession(a);
    expect(Object.values(data.rowCounts()).every((count) => count === 0)).toBe(true);
    expect((await new InMemoryResultsReader(data).painPoints(b)).painPoints).toEqual([]);
  });

  it("injects failure before and after every operation", async () => {
    const calls: string[] = [];
    const data = new InMemoryEvidenceData({
      before: (operation) => {
        calls.push(operation);
        if (operation === "persistAudienceProfile") throw new Error("injected");
      },
      after: () => {},
    });
    const session = data.createSession();
    const findings = new InMemoryFindingsStore(data);
    await expect(
      findings.persistAudienceProfile(session, {} as never, checkpoint(1)),
    ).rejects.toThrow("injected");
    expect(data.rowCounts()).toMatchObject({ audiences: 0, checkpoints: 0 });
    expect(calls).toEqual(["persistAudienceProfile"]);
  });

  it("records agent run details only on the running row", async () => {
    const { a, recorder } = setup();
    const details = { model: "m", promptVersion: "p@1" };
    expect(await recorder.recordRun(a, "pain_discovery", details)).toBe(false);
    const run = recorder.start(a, "pain_discovery");
    expect(await recorder.recordRun(a, "pain_discovery", details)).toBe(true);
    expect(recorder.details(run)).toEqual({ model: "m", promptVersion: "p@1" });
  });
});
