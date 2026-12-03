// Feature: evidence-and-opportunities, Property 11: Persistence is idempotent, session-scoped, and equal across implementations (Supabase half)
import pg from "pg";
import { afterAll, beforeAll } from "vitest";
import type { ResearchStage } from "../../functions/research/application/ports/stage-scheduler.ts";
import { SupabaseAgentRunRecorder } from "../../functions/research/infra/supabase-agent-run-recorder.ts";
import { SupabaseCheckpointStore } from "../../functions/research/infra/supabase-checkpoint-store.ts";
import { SupabaseEvidenceStore } from "../../functions/research/infra/supabase-evidence-store.ts";
import { SupabaseFindingsStore } from "../../functions/research/infra/supabase-findings-store.ts";
import { SupabaseResultsReader } from "../../functions/research/infra/supabase-results-reader.ts";
import { runAgentRunRecorderContractSuite } from "../../functions/research/testing/contracts/agent-run-recorder.contract.ts";
import { runCheckpointStoreContractSuite } from "../../functions/research/testing/contracts/checkpoint-store.contract.ts";
import type { ContractHarness } from "../../functions/research/testing/contracts/contract-harness.ts";
import { runEvidenceStoreContractSuite } from "../../functions/research/testing/contracts/evidence-store.contract.ts";
import { runFindingsStoreContractSuite } from "../../functions/research/testing/contracts/findings-store.contract.ts";
import { runResultsReaderContractSuite } from "../../functions/research/testing/contracts/results-reader.contract.ts";
import { provisionTestDatabase, type TestDatabase } from "./helpers.ts";
import { PgRpcClient } from "./pg-rpc-client.ts";

/**
 * Task 15.4: the five Port_Contract_Suites, unchanged, run against the Supabase
 * implementations over a real, migrated throwaway database. The harness seeds
 * sessions, sources and agent runs with plain parameterized inserts (the
 * operations no Port offers) and reads `agent_runs` back.
 */
let db: TestDatabase;
let rpc: PgRpcClient;
/** Superuser pool for seeding; a pool because suites may seed concurrently. */
let admin: pg.Pool;
let seq = 0;

beforeAll(async () => {
  db = await provisionTestDatabase();
  // Supabase grants service_role table privileges through default privileges. The bare
  // test database has none, and the Spec 05 functions are SECURITY INVOKER, so
  // reproduce the platform grant here (this file only; helpers.ts is untouched).
  await db.client.query(
    "GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT USAGE ON SCHEMA public TO service_role",
  );
  rpc = new PgRpcClient(db.url);
  admin = new pg.Pool({ connectionString: db.url, max: 4 });
});

afterAll(async () => {
  await admin?.end();
  await rpc?.close();
  await db?.drop();
});

const AGENT_BY_STAGE: Readonly<Record<ResearchStage, string>> = {
  audience_research: "pain_hunter",
  pain_discovery: "pain_hunter",
  pain_validation: "pain_hunter",
  market_research: "market_hunter",
  market_gap_analysis: "market_hunter",
  opportunity_generation: "opportunity_architect",
  opportunity_evaluation: "opportunity_architect",
  evidence_audit: "evidence_auditor",
};

async function scalarId(sql: string, params: readonly unknown[]): Promise<string> {
  const result = await admin.query<{ id: string }>(sql, [...params]);
  const row = result.rows[0];
  if (!row) throw new Error("Seed insert returned no row");
  return row.id;
}

function createSupabaseHarness(): ContractHarness {
  return {
    evidenceStore: new SupabaseEvidenceStore(rpc),
    findingsStore: new SupabaseFindingsStore(rpc),
    checkpointStore: new SupabaseCheckpointStore(rpc),
    agentRunRecorder: new SupabaseAgentRunRecorder(rpc),
    resultsReader: new SupabaseResultsReader(rpc),
    async createSession() {
      seq += 1;
      const anonymousId = await scalarId(
        `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
         VALUES ($1, now() + interval '1 day') RETURNING id`,
        [`contract-hash-${seq}`],
      );
      return scalarId(
        `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
         VALUES ($1, 'freelancers', 'LATAM', ARRAY['en']) RETURNING id`,
        [anonymousId],
      );
    },
    seedSource(sessionId, input) {
      return scalarId(
        `INSERT INTO public.sources
           (research_session_id, url, canonical_url, source_type, extracted_content)
         VALUES ($1, $2, $2, $3, $4) RETURNING id`,
        [sessionId, input.url, input.sourceType, input.extractedContent ?? null],
      );
    },
    startRun(sessionId, stage) {
      return scalarId(
        `INSERT INTO public.agent_runs (research_session_id, agent_type, stage)
         VALUES ($1, $2, $3) RETURNING id`,
        [sessionId, AGENT_BY_STAGE[stage], stage],
      );
    },
    async finishRun(runId) {
      await admin.query(
        `UPDATE public.agent_runs SET status = 'completed', finished_at = now() WHERE id = $1`,
        [runId],
      );
    },
    async readRun(runId) {
      const result = await admin.query<{ model: string | null; prompt_version: string | null }>(
        `SELECT model, prompt_version FROM public.agent_runs WHERE id = $1`,
        [runId],
      );
      const row = result.rows[0];
      return row ? { model: row.model, promptVersion: row.prompt_version } : null;
    },
    async removeSession(sessionId) {
      await admin.query(`DELETE FROM public.research_sessions WHERE id = $1`, [sessionId]);
    },
  };
}

runEvidenceStoreContractSuite(createSupabaseHarness);
runFindingsStoreContractSuite(createSupabaseHarness);
runCheckpointStoreContractSuite(createSupabaseHarness);
runAgentRunRecorderContractSuite(createSupabaseHarness);
runResultsReaderContractSuite(createSupabaseHarness);
