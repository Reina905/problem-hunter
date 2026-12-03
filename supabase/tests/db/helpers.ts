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
-- Research Pipeline migrations: roles, schemas and platform objects Supabase provides.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE IF NOT EXISTS vault.decrypted_secrets (name text, decrypted_secret text);
CREATE SCHEMA IF NOT EXISTS realtime;
CREATE TABLE IF NOT EXISTS realtime.messages (id bigserial PRIMARY KEY, topic text, extension text, payload jsonb);
CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE
  AS $fn$ SELECT nullif(current_setting('realtime.topic', true), '') $fn$;
CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true)
  RETURNS void LANGUAGE sql AS $fn$
    INSERT INTO realtime.messages (topic, extension, payload) VALUES (topic, 'broadcast', payload)
  $fn$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $fn$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $fn$;
-- Platform state of realtime.messages: RLS is already enabled by Supabase (the
-- Research Pipeline migration must not enable it) and API roles can SELECT.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime, auth TO anon, authenticated;
GRANT SELECT ON realtime.messages TO anon, authenticated;
`;

/**
 * pg_cron can only be created in the database named by cron.database_name
 * (\`postgres\`), never in a throwaway database. The scheduling migration only
 * schedules when Vault secrets exist, which a fresh database never has, so the
 * extension statement is the one thing skipped here.
 */
function adaptMigrationForThrowawayDatabase(sql: string): string {
  return sql.replace(
    /^CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/gm,
    "-- pg_cron skipped (throwaway database)",
  );
}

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
      await client.query(
        adaptMigrationForThrowawayDatabase(readFileSync(join(MIGRATIONS_DIR, file), "utf8")),
      );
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
    `INSERT INTO public.research_jobs (research_session_id, stage, max_attempts)
     VALUES ($1, 'audience_research', 3) RETURNING id`,
    [researchSessionId],
  );
  await client.query(`INSERT INTO public.research_progress (research_session_id) VALUES ($1)`, [
    researchSessionId,
  ]);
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
    `INSERT INTO public.evidence_records
       (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
     VALUES ($1, $2, 'Invoices take hours to reconcile.', $3, 'extracted_content', $3) RETURNING id`,
    [sourceId, researchSessionId, `content-hash-${suffix}`],
  );
  const claimId = await insertId(
    client,
    `INSERT INTO public.claims (research_session_id, statement, dedupe_key)
     VALUES ($1, 'Invoice reconciliation is time-consuming.', 'claim-1') RETURNING id`,
    [researchSessionId],
  );
  const painPointId = await insertId(
    client,
    `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
     VALUES ($1, 'Manual invoicing', 'Designers reconcile invoices by hand.', 'pain-1') RETURNING id`,
    [researchSessionId],
  );
  const painPointEvidenceId = await insertId(
    client,
    `INSERT INTO public.pain_point_evidence (research_session_id, pain_point_id, evidence_record_id)
     VALUES ($1, $2, $3) RETURNING id`,
    [researchSessionId, painPointId, evidenceRecordId],
  );
  const competitorId = await insertId(
    client,
    `INSERT INTO public.competitors (research_session_id, name, name_key)
     VALUES ($1, 'ExampleSoft', 'examplesoft') RETURNING id`,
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
    `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
     VALUES ($1, $2, 'No localized invoicing tool.', 'No localized tool', 'gap-1') RETURNING id`,
    [researchSessionId, painPointId],
  );
  const businessOpportunityId = await insertId(
    client,
    `INSERT INTO public.business_opportunities
       (research_session_id, pain_point_id, name, description, dedupe_key)
     VALUES ($1, $2, 'InvoiceEase', 'Automated invoice reconciliation.', 'opp-1') RETURNING id`,
    [researchSessionId, painPointId],
  );
  const opportunityClaimId = await insertId(
    client,
    `INSERT INTO public.opportunity_claims (research_session_id, business_opportunity_id, claim_id)
     VALUES ($1, $2, $3) RETURNING id`,
    [researchSessionId, businessOpportunityId, claimId],
  );
  const opportunityScoreId = await insertId(
    client,
    `INSERT INTO public.opportunity_scores (business_opportunity_id, frequency)
     VALUES ($1, 50) RETURNING id`,
    [businessOpportunityId],
  );
  // opportunity_audits is guarded by the status-write flag (Spec 05 DD8); the seed
  // sets it the way the database write functions do, then clears it.
  await client.query("SELECT set_config('ph.status_write', 'on', false)");
  let opportunityAuditId: string;
  try {
    opportunityAuditId = await insertId(
      client,
      `INSERT INTO public.opportunity_audits (business_opportunity_id)
       VALUES ($1) RETURNING id`,
      [businessOpportunityId],
    );
  } finally {
    await client.query("SELECT set_config('ph.status_write', '', false)");
  }

  // Spec 05 traceability tables: one related row each (all parameterized).
  await client.query(
    `INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
     VALUES ($1, $2, $3, 'supports')`,
    [researchSessionId, claimId, evidenceRecordId],
  );
  await client.query(
    `INSERT INTO public.pain_point_claims (research_session_id, pain_point_id, claim_id)
     VALUES ($1, $2, $3)`,
    [researchSessionId, painPointId, claimId],
  );
  await client.query(
    `INSERT INTO public.competitor_pain_points (research_session_id, competitor_id, pain_point_id, coverage)
     VALUES ($1, $2, $3, 'partial')`,
    [researchSessionId, competitorId, painPointId],
  );
  await client.query(
    `INSERT INTO public.competitor_claims (research_session_id, competitor_id, claim_id)
     VALUES ($1, $2, $3)`,
    [researchSessionId, competitorId, claimId],
  );
  await client.query(
    `INSERT INTO public.market_gap_claims (research_session_id, market_gap_id, claim_id)
     VALUES ($1, $2, $3)`,
    [researchSessionId, marketGapId, claimId],
  );
  await client.query(
    `INSERT INTO public.opportunity_market_gaps (research_session_id, business_opportunity_id, market_gap_id)
     VALUES ($1, $2, $3)`,
    [researchSessionId, businessOpportunityId, marketGapId],
  );
  await client.query(
    `INSERT INTO public.opportunity_competitors (research_session_id, business_opportunity_id, competitor_id)
     VALUES ($1, $2, $3)`,
    [researchSessionId, businessOpportunityId, competitorId],
  );
  await client.query(
    `INSERT INTO public.audience_profiles (research_session_id, summary) VALUES ($1, 'Freelance designers.')`,
    [researchSessionId],
  );
  await client.query(
    `INSERT INTO public.research_limitations (research_session_id, stage, code)
     VALUES ($1, 'pain_discovery', 'single_source_type')`,
    [researchSessionId],
  );
  await client.query(
    `INSERT INTO public.stage_checkpoints (research_session_id, stage, state)
     VALUES ($1, 'audience_research', '{}'::jsonb)`,
    [researchSessionId],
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

/** Seeds one row in each of the four cache tables, cache_locks and cache_metrics. */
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
  // One row per (kind, day): a second seed in the same database is a no-op.
  await client.query(
    `INSERT INTO public.cache_metrics (kind, day) VALUES ('search', CURRENT_DATE)
     ON CONFLICT (kind, day) DO NOTHING`,
  );
}

/** Applies one committed migration file (by file name) to `client`. */
export async function applyMigrationFile(client: pg.Client, fileName: string): Promise<void> {
  await client.query(
    adaptMigrationForThrowawayDatabase(readFileSync(join(MIGRATIONS_DIR, fileName), "utf8")),
  );
}

/**
 * Creates a throwaway database with the Supabase bootstrap and only the
 * migrations that sort strictly before `stopBeforeFile`, so a test can seed
 * rows and then apply the remaining migrations to a database holding data.
 */
export async function provisionDatabaseBeforeMigration(
  stopBeforeFile: string,
): Promise<TestDatabase> {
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
      .filter((f) => f.endsWith(".sql") && f < stopBeforeFile)
      .sort()) {
      await applyMigrationFile(client, file);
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
