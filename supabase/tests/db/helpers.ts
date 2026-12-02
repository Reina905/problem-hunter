import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { assertSafeDatabaseTarget } from "./setup.ts";

const { Client } = pg;

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../migrations");

export type ClientRole = "anon" | "authenticated";

/** Minimal stand-ins for what Supabase provides, so migrations apply to a fresh database. */
const SUPABASE_BOOTSTRAP_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
`;

export interface TestDatabase {
  /** Connection string of the throwaway database. */
  readonly url: string;
  /** Superuser-level client connected to the throwaway database. */
  readonly client: pg.Client;
  /** Closes the client and drops the throwaway database. */
  drop(): Promise<void>;
}

function databaseUrlFromEnv(): string {
  const url = process.env.DATABASE_URL;
  assertSafeDatabaseTarget(url);
  return url;
}

/**
 * Creates a fresh, uniquely named database on the configured (local or
 * isolated) server and applies every committed migration to it. Local only:
 * the target is re-checked here so the helper is safe outside the setup file.
 */
export async function provisionTestDatabase(): Promise<TestDatabase> {
  const adminUrl = databaseUrlFromEnv();
  const name = `ph_test_${randomBytes(6).toString("hex")}`;

  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }

  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${name}`;
  const url = testUrl.toString();
  assertSafeDatabaseTarget(url);

  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    await client.query(SUPABASE_BOOTSTRAP_SQL);
    for (const file of readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      await client.query(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    await dropDatabase(adminUrl, name);
    throw error;
  }

  return {
    url,
    client,
    async drop() {
      await client.end().catch(() => undefined);
      await dropDatabase(adminUrl, name);
    },
  };
}

async function dropDatabase(adminUrl: string, name: string): Promise<void> {
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

/**
 * Runs `fn` inside a transaction with `SET LOCAL ROLE`, then always rolls
 * back, so nothing a test does as `anon` or `authenticated` persists.
 * Errors from queries propagate (a failed statement aborts the transaction).
 */
export async function runAsRole<T>(
  client: pg.Client,
  role: ClientRole,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(`SET LOCAL ROLE ${role}`);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK");
  }
}

/** Returns the rejection from `fn` run as `role`, or undefined when it succeeded. */
export async function captureErrorAsRole(
  client: pg.Client,
  role: ClientRole,
  fn: (client: pg.Client) => Promise<unknown>,
): Promise<Error | undefined> {
  try {
    await runAsRole(client, role, fn);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

async function insertId(
  client: pg.Client,
  sql: string,
  params: readonly unknown[] = [],
): Promise<string> {
  const result = await client.query<{ id: string }>(sql, [...params]);
  const row = result.rows[0];
  if (!row) throw new Error("Seed insert returned no row");
  return row.id;
}

export interface SeededResearch {
  anonymousSessionId: string;
  researchSessionId: string;
  researchJobId: string;
  agentRunId: string;
  sourceId: string;
  evidenceRecordId: string;
  claimId: string;
  painPointId: string;
  painPointEvidenceId: string;
  competitorId: string;
  marketAnalysisId: string;
  marketGapId: string;
  businessOpportunityId: string;
  opportunityClaimId: string;
  opportunityScoreId: string;
  opportunityAuditId: string;
}

/**
 * Seeds one minimal, fully related row in each of the fourteen tables of the
 * research_sessions chain (all parameterized). Run as the superuser client.
 * `suffix` makes unique values distinct when seeding more than one chain.
 */
export async function seedResearchChain(client: pg.Client, suffix = "1"): Promise<SeededResearch> {
  const anonymousSessionId = await insertId(
    client,
    `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
     VALUES ($1, now() + interval '1 day') RETURNING id`,
    [`hash-${suffix}`],
  );
  const researchSessionId = await insertId(
    client,
    `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
     VALUES ($1, 'freelance designers', 'LATAM', ARRAY['en']) RETURNING id`,
    [anonymousSessionId],
  );
  const researchJobId = await insertId(
    client,
    `INSERT INTO public.research_jobs (research_session_id, stage)
     VALUES ($1, 'audience_research') RETURNING id`,
    [researchSessionId],
  );
  const agentRunId = await insertId(
    client,
    `INSERT INTO public.agent_runs (research_session_id, agent_type)
     VALUES ($1, 'pain_hunter') RETURNING id`,
    [researchSessionId],
  );
  const sourceId = await insertId(
    client,
    `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
     VALUES ($1, $2, $2, 'community') RETURNING id`,
    [researchSessionId, `https://example.com/post-${suffix}`],
  );
  const evidenceRecordId = await insertId(
    client,
    `INSERT INTO public.evidence_records (source_id, excerpt, content_hash)
     VALUES ($1, 'Invoices take hours to reconcile.', $2) RETURNING id`,
    [sourceId, `content-hash-${suffix}`],
  );
  const claimId = await insertId(
    client,
    `INSERT INTO public.claims (research_session_id, statement)
     VALUES ($1, 'Invoice reconciliation is time-consuming.') RETURNING id`,
    [researchSessionId],
  );
  const painPointId = await insertId(
    client,
    `INSERT INTO public.pain_points (research_session_id, title, description)
     VALUES ($1, 'Manual invoicing', 'Designers reconcile invoices by hand.') RETURNING id`,
    [researchSessionId],
  );
  const painPointEvidenceId = await insertId(
    client,
    `INSERT INTO public.pain_point_evidence (pain_point_id, evidence_record_id)
     VALUES ($1, $2) RETURNING id`,
    [painPointId, evidenceRecordId],
  );
  const competitorId = await insertId(
    client,
    `INSERT INTO public.competitors (research_session_id, name)
     VALUES ($1, 'ExampleSoft') RETURNING id`,
    [researchSessionId],
  );
  const marketAnalysisId = await insertId(
    client,
    `INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary)
     VALUES ($1, $2, 'Few tools target this audience.') RETURNING id`,
    [researchSessionId, painPointId],
  );
  const marketGapId = await insertId(
    client,
    `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description)
     VALUES ($1, $2, 'No localized invoicing tool.') RETURNING id`,
    [researchSessionId, painPointId],
  );
  const businessOpportunityId = await insertId(
    client,
    `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description)
     VALUES ($1, $2, 'InvoiceEase', 'Automated invoice reconciliation.') RETURNING id`,
    [researchSessionId, painPointId],
  );
  const opportunityClaimId = await insertId(
    client,
    `INSERT INTO public.opportunity_claims (business_opportunity_id, claim_id)
     VALUES ($1, $2) RETURNING id`,
    [businessOpportunityId, claimId],
  );
  const opportunityScoreId = await insertId(
    client,
    `INSERT INTO public.opportunity_scores (business_opportunity_id, frequency)
     VALUES ($1, 50) RETURNING id`,
    [businessOpportunityId],
  );
  const opportunityAuditId = await insertId(
    client,
    `INSERT INTO public.opportunity_audits (business_opportunity_id)
     VALUES ($1) RETURNING id`,
    [businessOpportunityId],
  );

  return {
    anonymousSessionId,
    researchSessionId,
    researchJobId,
    agentRunId,
    sourceId,
    evidenceRecordId,
    claimId,
    painPointId,
    painPointEvidenceId,
    competitorId,
    marketAnalysisId,
    marketGapId,
    businessOpportunityId,
    opportunityClaimId,
    opportunityScoreId,
    opportunityAuditId,
  };
}

/** Seeds one row in each of the four cache tables and cache_locks. */
export async function seedCacheRows(client: pg.Client, suffix = "1"): Promise<void> {
  const expiresAt = "now() + interval '1 day'";
  await client.query(
    `INSERT INTO public.search_cache (cache_key, query, provider, response, expires_at)
     VALUES ($1, 'q', 'tavily', '{}'::jsonb, ${expiresAt})`,
    [`search-${suffix}`],
  );
  await client.query(
    `INSERT INTO public.extraction_cache (canonical_url, provider, extracted_content, content_hash, expires_at)
     VALUES ($1, 'tavily', 'text', 'hash', ${expiresAt})`,
    [`https://example.com/page-${suffix}`],
  );
  await client.query(
    `INSERT INTO public.ai_analysis_cache (cache_key, agent_type, model, prompt_version, result, expires_at)
     VALUES ($1, 'pain_hunter', 'model', 'v1', '{}'::jsonb, ${expiresAt})`,
    [`ai-${suffix}`],
  );
  await client.query(
    `INSERT INTO public.cache_locks (cache_key, lock_owner, expires_at)
     VALUES ($1, 'owner', ${expiresAt})`,
    [`lock-${suffix}`],
  );
}
