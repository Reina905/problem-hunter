import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { errorMapper } from "../application/errors.ts";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { PainPointUnit } from "../application/ports/findings-store.ts";
import type { RpcClient } from "./supabase-client.ts";
import { SupabaseAgentRunRecorder } from "./supabase-agent-run-recorder.ts";
import { SupabaseCheckpointStore } from "./supabase-checkpoint-store.ts";
import { SupabaseEvidenceStore } from "./supabase-evidence-store.ts";
import { SupabaseFindingsStore } from "./supabase-findings-store.ts";
import { SupabaseResultsReader } from "./supabase-results-reader.ts";

// Feature: evidence-and-opportunities, task 18.3 (secret exposure and log leak tests)
// **Validates: Requirements 21.6, 22.9, 26.6, 28.10**
// Part 1: errors raised by the Supabase stores never carry a connection string, key, SQL text,
// or row content. Part 2: `.env.example` holds placeholders only, and no secret is public.

const CONNECTION_STRING = "postgres://admin:hunter2-pw@db.internal.example.com:5432/postgres";
const KEY = "sb_secret_0123456789abcdef0123456789abcdef";
const SQL = "SELECT * FROM evidence WHERE excerpt = 'private row text'";
const ROW = "ROW-CONTENT-private-excerpt-8841";
const DRIVER_MESSAGE = `${CONNECTION_STRING} ${KEY} ${SQL} ${ROW}`;
const FORBIDDEN = [
  CONNECTION_STRING,
  "hunter2-pw",
  KEY,
  "SELECT",
  "private row text",
  ROW,
  "db.internal",
];

const SESSION_ID = "00000000-0000-4000-8000-0000000000b1";
const SOURCE_ID = "00000000-0000-4000-8000-0000000000c1";
const OPPORTUNITY_ID = "00000000-0000-4000-8000-0000000000e1";

const checkpoint: StageCheckpoint = {
  stage: "pain_discovery",
  version: 1,
  sequence: 1,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 1,
  cursor: { batchIndex: 0 },
};

const painPointUnit: PainPointUnit = {
  title: "Slow invoicing",
  description: "Invoices take days.",
  affectedAudience: "freelancers",
  category: "billing",
  consequences: [],
  currentSolutions: [],
  evidence: [
    {
      sourceId: SOURCE_ID,
      excerpt: "invoices take days",
      excerptOrigin: "extracted_content",
      evidenceClass: "direct",
    },
  ],
  claims: [],
};

type Failure = "sqlstate_error" | "malformed_error_code" | "client_throws" | "row_in_result";

/** A client whose every call fails in one of the ways a driver can, with secrets in its text. */
function failingClient(failure: Failure): RpcClient {
  return {
    rpc: () => {
      switch (failure) {
        case "sqlstate_error":
          return Promise.resolve({
            data: null,
            error: { code: "23503", message: DRIVER_MESSAGE } as never,
          });
        case "malformed_error_code":
          return Promise.resolve({
            data: null,
            error: { code: DRIVER_MESSAGE, message: DRIVER_MESSAGE } as never,
          });
        case "client_throws":
          return Promise.reject(new Error(DRIVER_MESSAGE));
        case "row_in_result":
          return Promise.resolve({ data: { unexpected: ROW, text: SQL }, error: null });
      }
    },
  };
}

const FAILURES: readonly Failure[] = [
  "sqlstate_error",
  "malformed_error_code",
  "client_throws",
  "row_in_result",
];

type Call = (client: RpcClient) => Promise<unknown>;

const calls: Readonly<Record<string, Call>> = {
  "findings.persistPainPointUnit": (c) =>
    new SupabaseFindingsStore(c).persistPainPointUnit(SESSION_ID, painPointUnit, checkpoint),
  "findings.recordLimitations": (c) =>
    new SupabaseFindingsStore(c).recordLimitations(SESSION_ID, "pain_discovery", [
      { code: "no_validated_pain_points", count: 1 },
    ]),
  "findings.loadFindings": (c) => new SupabaseFindingsStore(c).loadFindings(SESSION_ID),
  "evidence.upsertEvidence": (c) =>
    new SupabaseEvidenceStore(c).upsertEvidence(SESSION_ID, painPointUnit.evidence),
  "evidence.upsertClaims": (c) =>
    new SupabaseEvidenceStore(c).upsertClaims(SESSION_ID, [
      {
        statement: "Invoices take days.",
        claimType: "fact",
        minIndependentSources: 1,
        evidence: [0],
        evidenceIds: [SOURCE_ID],
      },
    ]),
  "evidence.listClaimsForAudit": (c) =>
    new SupabaseEvidenceStore(c).listClaimsForAudit(SESSION_ID, null, 10),
  "evidence.listOpportunityClaimLinks": (c) =>
    new SupabaseEvidenceStore(c).listOpportunityClaimLinks(SESSION_ID),
  "checkpoints.load": (c) => new SupabaseCheckpointStore(c).load(SESSION_ID, "pain_discovery"),
  "checkpoints.save": (c) => new SupabaseCheckpointStore(c).save(SESSION_ID, checkpoint),
  "checkpoints.markComplete": (c) =>
    new SupabaseCheckpointStore(c).markComplete(SESSION_ID, "pain_discovery"),
  "runRecorder.recordRun": (c) =>
    new SupabaseAgentRunRecorder(c).recordRun(SESSION_ID, "pain_discovery", {
      model: "model-1",
      promptVersion: "pain-hunter.discovery@2",
    }),
  "resultsReader.overview": (c) => new SupabaseResultsReader(c).overview(SESSION_ID),
  "resultsReader.painPoints": (c) => new SupabaseResultsReader(c).painPoints(SESSION_ID),
  "resultsReader.opportunityDetail": (c) =>
    new SupabaseResultsReader(c).opportunityDetail(SESSION_ID, OPPORTUNITY_ID),
  "resultsReader.evidencePage": (c) =>
    new SupabaseResultsReader(c).evidencePage(SESSION_ID, { kind: "all" }, 10, null),
  "resultsReader.opportunityAudit": (c) =>
    new SupabaseResultsReader(c).opportunityAudit(SESSION_ID, OPPORTUNITY_ID),
};

function surfaces(error: unknown): string[] {
  const found = [String(error), JSON.stringify(error), JSON.stringify(errorMapper(error))];
  if (error instanceof Error) found.push(error.name, error.message, error.stack ?? "");
  return found;
}

describe("store error messages exclude connection strings, keys, SQL text, and row contents", () => {
  for (const [name, call] of Object.entries(calls)) {
    it.each(FAILURES)(`${name} on %s`, async (failure) => {
      let outcome: unknown = null;
      let rejected = false;
      try {
        await call(failingClient(failure));
      } catch (error) {
        rejected = true;
        outcome = error;
      }
      // A malformed result may legitimately parse for a method that ignores its data.
      if (failure !== "row_in_result") expect(rejected, `${name} must reject`).toBe(true);
      if (!rejected) return;
      expect(outcome).toBeInstanceOf(Error);
      for (const surface of surfaces(outcome)) {
        for (const forbidden of FORBIDDEN) expect(surface).not.toContain(forbidden);
      }
      expect((outcome as Error & { cause?: unknown }).cause).toBeUndefined();
      // Each is mapped to the fixed internal-error body, never to its own text.
      expect(errorMapper(outcome)).toEqual({
        code: "INTERNAL_ERROR",
        message: "Something went wrong. Please try again.",
      });
    });
  }
});

describe("the stores call the database with parameters only", () => {
  it("sends no SQL text, no key, and no connection string as an argument or function name", async () => {
    const sent: { name: string; args: Record<string, unknown> }[] = [];
    const recording: RpcClient = {
      rpc: (name, args) => {
        sent.push({ name, args });
        return Promise.resolve({ data: null, error: { code: "XX000" } });
      },
    };
    for (const call of Object.values(calls)) await call(recording).catch(() => undefined);
    expect(sent.length).toBeGreaterThan(0);
    for (const entry of sent) {
      expect(entry.name).toMatch(/^[a-z_]+$/);
      expect(JSON.stringify(entry.args)).not.toMatch(/select |insert |postgres:\/\/|sb_secret_/i);
    }
  });
});

// ---------------------------------------------------------------------------
// .env.example
// ---------------------------------------------------------------------------

const ENV_EXAMPLE = readFileSync(new URL("../../../../.env.example", import.meta.url), "utf8");

function parseEnv(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match?.[1] !== undefined) entries.set(match[1], match[2] ?? "");
  }
  return entries;
}

/** Variables of this spec and the stack that must stay server-side with a placeholder value. */
const SERVER_SECRETS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "DATABASE_URL",
  "LLM_API_KEY",
  "SEARCH_API_KEY",
  "PIPELINE_WORKER_SECRET",
  "CACHE_ADMIN_SECRET",
] as const;

/** Shapes of real credentials: a JWT, a Google key, a Tavily key, an OpenAI-style key, a long hex. */
const REAL_SECRET_SHAPES = [
  /eyJ[A-Za-z0-9_-]{10,}\./,
  /AIza[0-9A-Za-z_-]{20,}/,
  /tvly-[A-Za-z0-9_-]{10,}/,
  /\bsk-[A-Za-z0-9]{16,}/,
  /sb_secret_[A-Za-z0-9]{10,}/,
  /\b[0-9a-f]{32,}\b/i,
];

describe(".env.example", () => {
  const env = parseEnv(ENV_EXAMPLE);

  it.each(SERVER_SECRETS)("%s is present with a placeholder value", (name) => {
    const value = env.get(name);
    expect(value, `${name} missing`).toBeDefined();
    expect(value).toMatch(/your_/);
    for (const shape of REAL_SECRET_SHAPES) expect(value).not.toMatch(shape);
  });

  it("holds no value shaped like a real credential anywhere", () => {
    for (const [name, value] of env) {
      for (const shape of REAL_SECRET_SHAPES) {
        expect(value, `${name} looks like a real secret`).not.toMatch(shape);
      }
    }
  });

  it("uses the NEXT_PUBLIC_ prefix only for the two public Supabase values", () => {
    const publicNames = [...env.keys()].filter((name) => name.startsWith("NEXT_PUBLIC_"));
    expect(publicNames.sort()).toEqual([
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_SUPABASE_URL",
    ]);
  });

  it("never exposes a secret variable through a NEXT_PUBLIC_ twin", () => {
    for (const name of SERVER_SECRETS) {
      expect(env.has(`NEXT_PUBLIC_${name}`), `NEXT_PUBLIC_${name}`).toBe(false);
      expect(ENV_EXAMPLE).not.toMatch(new RegExp(`NEXT_PUBLIC_[A-Z_]*${name}`));
    }
    // Also by meaning: no public name mentions a service role, a secret, a password, or a model key.
    for (const name of env.keys()) {
      if (name.startsWith("NEXT_PUBLIC_") && name !== "NEXT_PUBLIC_SUPABASE_ANON_KEY") {
        expect(name).not.toMatch(/SECRET|SERVICE_ROLE|PASSWORD|API_KEY|TOKEN|DATABASE/);
      }
    }
  });

  it("keeps the secret placeholders distinct so one value never unlocks two routes", () => {
    const worker = env.get("PIPELINE_WORKER_SECRET");
    const admin = env.get("CACHE_ADMIN_SECRET");
    expect(worker).not.toBe(admin);
  });
});
