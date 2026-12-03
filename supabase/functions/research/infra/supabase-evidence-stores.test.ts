import { describe, expect, it } from "vitest";
import {
  CheckpointCorruptError,
  InvariantViolationError,
  PersistenceError,
} from "../application/agents/shared/checkpoint-schemas.ts";
import { excerptHash } from "../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../domain/evidence/text-normalize.ts";
import type { RpcClient } from "./supabase-client.ts";
import { SupabaseAgentRunRecorder } from "./supabase-agent-run-recorder.ts";
import { SupabaseCheckpointStore } from "./supabase-checkpoint-store.ts";
import { SupabaseEvidenceStore } from "./supabase-evidence-store.ts";

const SESSION = "00000000-0000-4000-8000-0000000000b1";
const SOURCE = "00000000-0000-4000-8000-0000000000c1";
const EVIDENCE = "00000000-0000-4000-8000-0000000000e1";
const CLAIM = "00000000-0000-4000-8000-0000000000d1";
const SECRET = "postgres://user:hunter2@db.example.com/postgres SELECT * FROM claims";

interface Call {
  name: string;
  args: Record<string, unknown>;
}

function client(data: unknown, error: { code?: string; message?: string } | null = null) {
  const calls: Call[] = [];
  const rpc: RpcClient = {
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({ data, error: error as never });
    },
  };
  return { rpc, calls };
}

const checkpoint = {
  stage: "audience_research" as const,
  version: 1 as const,
  sequence: 1,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 0,
};

describe("SupabaseEvidenceStore", () => {
  it("sends domain-computed excerpt hashes and dedupe keys", async () => {
    const e = client({ o_evidence_ids: [EVIDENCE], o_claim_ids: [] });
    const store = new SupabaseEvidenceStore(e.rpc);
    const excerpt = "  Spreadsheets  break  ";
    expect(
      await store.upsertEvidence(SESSION, [
        { sourceId: SOURCE, excerpt, excerptOrigin: "extracted_content", evidenceClass: "direct" },
      ]),
    ).toEqual([EVIDENCE]);
    const payload = e.calls[0]?.args.p_evidence as { excerptHash: string }[];
    expect(payload[0]?.excerptHash).toBe(excerptHash(excerpt));

    const c = client([CLAIM]);
    await new SupabaseEvidenceStore(c.rpc).upsertClaims(SESSION, [
      {
        statement: "Users  LOSE data",
        claimType: "fact",
        minIndependentSources: 1,
        evidence: [0],
        evidenceIds: [EVIDENCE],
      },
    ]);
    const claims = c.calls[0]?.args.p_claims as { dedupeKey: string }[];
    expect(claims[0]?.dedupeKey).toBe(normalizeKey("Users  LOSE data"));
  });

  it("maps 23514 to InvariantViolationError and others to PersistenceError without leaking", async () => {
    const batch = { accessibility: [], duplicates: [], contradictions: [], claimStatuses: [] };
    const invariant = new SupabaseEvidenceStore(
      client(null, { code: "23514", message: SECRET }).rpc,
    ).applyAuditBatch(SESSION, batch, checkpoint);
    await expect(invariant).rejects.toBeInstanceOf(InvariantViolationError);

    const cross = new SupabaseEvidenceStore(
      client(null, { code: "23503", message: SECRET }).rpc,
    ).applyAuditBatch(SESSION, batch, checkpoint);
    const error = await cross.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PersistenceError);
    expect(JSON.stringify(error)).not.toContain("hunter2");
    expect((error as Error).message).not.toContain("SELECT");
  });

  it("rejects a malformed result", async () => {
    const store = new SupabaseEvidenceStore(client([{ claimId: "x" }]).rpc);
    await expect(store.listClaimsForAudit(SESSION, null, 10)).rejects.toBeInstanceOf(
      PersistenceError,
    );
  });
});

describe("SupabaseCheckpointStore", () => {
  it("returns null when none, a validated checkpoint, and raises on corrupt state", async () => {
    expect(
      await new SupabaseCheckpointStore(client(null).rpc).load(SESSION, "audience_research"),
    ).toBeNull();
    expect(
      await new SupabaseCheckpointStore(client(checkpoint).rpc).load(SESSION, "audience_research"),
    ).toEqual(checkpoint);
    await expect(
      new SupabaseCheckpointStore(client({ stage: "audience_research" }).rpc).load(
        SESSION,
        "audience_research",
      ),
    ).rejects.toBeInstanceOf(CheckpointCorruptError);
  });
});

describe("SupabaseAgentRunRecorder", () => {
  it("reports the boolean the function returns and sends no prompt or response text", async () => {
    const c = client(false);
    const recorder = new SupabaseAgentRunRecorder(c.rpc);
    expect(
      await recorder.recordRun(SESSION, "pain_discovery", { model: "m", promptVersion: "v1" }),
    ).toBe(false);
    expect(Object.keys(c.calls[0]?.args ?? {}).sort()).toEqual([
      "p_model",
      "p_prompt_version",
      "p_session_id",
      "p_stage",
    ]);
  });
});
