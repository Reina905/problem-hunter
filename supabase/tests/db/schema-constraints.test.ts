import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedApplicationRows } from "./application-helpers.ts";
import { provisionTestDatabase, seedResearchChain } from "./helpers.ts";
import type { SeededResearch, TestDatabase } from "./helpers.ts";

const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

const ALL_TABLES = [
  "anonymous_sessions",
  "research_sessions",
  "research_jobs",
  "agent_runs",
  "sources",
  "evidence_records",
  "claims",
  "pain_points",
  "pain_point_evidence",
  "competitors",
  "market_analyses",
  "market_gaps",
  "business_opportunities",
  "opportunity_claims",
  "opportunity_scores",
  "opportunity_audits",
  "search_cache",
  "extraction_cache",
  "ai_analysis_cache",
  "cache_locks",
  "research_progress",
  "cache_metrics",
  "claim_evidence",
  "pain_point_claims",
  "competitor_pain_points",
  "competitor_claims",
  "market_gap_claims",
  "opportunity_market_gaps",
  "opportunity_competitors",
  "audience_profiles",
  "research_limitations",
  "stage_checkpoints",
  "export_usage",
] as const;

const CACHE_TABLES = [
  "search_cache",
  "extraction_cache",
  "ai_analysis_cache",
  "cache_locks",
  "cache_metrics",
] as const;

const FUTURE = "now() + interval '1 day'";

let db: TestDatabase;
let seeded: SeededResearch;

/**
 * Runs `sql` inside a rolled-back transaction and returns the SQLSTATE of the failure,
 * or undefined on success. The Spec 05 status-write guard (DD8) is lifted for the
 * transaction, so the constraint under test is the one that answers.
 */
async function sqlState(sql: string, params: readonly unknown[] = []): Promise<string | undefined> {
  await db.client.query("BEGIN");
  try {
    await db.client.query("SELECT set_config('ph.status_write', 'on', true)");
    await db.client.query(sql, [...params]);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.client.query("ROLLBACK");
  }
}

beforeAll(async () => {
  db = await provisionTestDatabase();
  seeded = await seedResearchChain(db.client);
  await seedApplicationRows(db.client);
});

afterAll(async () => {
  await db?.drop();
});

describe("schema structure", () => {
  it("has exactly the thirty-three expected tables in public", async () => {
    const { rows } = await db.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...ALL_TABLES].sort());
  });

  it.each(ALL_TABLES)("%s has a primary key", async (table) => {
    const { rowCount } = await db.client.query(
      `SELECT 1 FROM pg_constraint
       WHERE conrelid = format('public.%I', $1::text)::regclass AND contype = 'p'`,
      [table],
    );
    expect(rowCount).toBe(1);
  });

  it("has no foreign key between Cache_Tables and any other table", async () => {
    const { rows } = await db.client.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE contype = 'f'
         AND (conrelid  = ANY (SELECT format('public.%I', t)::regclass FROM unnest($1::text[]) t)
           OR confrelid = ANY (SELECT format('public.%I', t)::regclass FROM unnest($1::text[]) t))`,
      [[...CACHE_TABLES]],
    );
    expect(rows).toEqual([]);
  });
});

describe("orphan inserts are rejected", () => {
  const missing = randomUUID();

  const orphanInserts: ReadonlyArray<readonly [string, string]> = [
    [
      "research_sessions.anonymous_session_id",
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
       VALUES ($1, 'a', 'r', ARRAY['en'])`,
    ],
    [
      "research_sessions.user_id",
      `INSERT INTO public.research_sessions (user_id, audience, region, languages)
       VALUES ($1, 'a', 'r', ARRAY['en'])`,
    ],
    [
      "research_jobs.research_session_id",
      `INSERT INTO public.research_jobs (research_session_id, stage, max_attempts) VALUES ($1, 'audience_research', 3)`,
    ],
    [
      "agent_runs.research_session_id",
      `INSERT INTO public.agent_runs (research_session_id, agent_type) VALUES ($1, 'pain_hunter')`,
    ],
    [
      "sources.research_session_id",
      `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
       VALUES ($1, 'https://e.com', 'https://e.com', 'community')`,
    ],
    [
      "evidence_records.source_id",
      `INSERT INTO public.evidence_records (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
       VALUES ($1, gen_random_uuid(), 'x', 'h', 'search_snippet', 'h')`,
    ],
    [
      "claims.research_session_id",
      `INSERT INTO public.claims (research_session_id, statement, dedupe_key) VALUES ($1, 'x', 'k')`,
    ],
    [
      "pain_points.research_session_id",
      `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
       VALUES ($1, 't', 'd', 'k')`,
    ],
    [
      "business_opportunities.research_session_id",
      `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description, dedupe_key)
       VALUES ($1, gen_random_uuid(), 'n', 'd', 'k')`,
    ],
    [
      "opportunity_scores.business_opportunity_id",
      `INSERT INTO public.opportunity_scores (business_opportunity_id) VALUES ($1)`,
    ],
    [
      "opportunity_audits.business_opportunity_id",
      `INSERT INTO public.opportunity_audits (business_opportunity_id) VALUES ($1)`,
    ],
  ];

  it.each(orphanInserts)("rejects %s referencing a missing row", async (_label, sql) => {
    expect(await sqlState(sql, [missing])).toBe(FK_VIOLATION);
  });

  it("rejects link rows pointing at missing parents", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.pain_point_evidence (research_session_id, pain_point_id, evidence_record_id)
         VALUES ($3, $1, $2)`,
        [missing, seeded.evidenceRecordId, seeded.researchSessionId],
      ),
    ).toBe(FK_VIOLATION);
    expect(
      await sqlState(
        `INSERT INTO public.opportunity_claims (research_session_id, business_opportunity_id, claim_id)
         VALUES ($3, $1, $2)`,
        [seeded.businessOpportunityId, missing, seeded.researchSessionId],
      ),
    ).toBe(FK_VIOLATION);
  });
});

describe("CHECK constraints", () => {
  it("rejects an out-of-range research_sessions.status", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages, status)
         VALUES ($1, 'a', 'r', ARRAY['en'], 'bogus')`,
        [seeded.anonymousSessionId],
      ),
    ).toBe(CHECK_VIOLATION);
    expect(
      await sqlState(`UPDATE public.research_sessions SET status = 'Pending' WHERE id = $1`, [
        seeded.researchSessionId,
      ]),
    ).toBe(CHECK_VIOLATION);
  });

  it("accepts every valid research_sessions.status", async () => {
    for (const status of [
      "pending",
      "audience_research",
      "pain_discovery",
      "pain_validation",
      "market_research",
      "market_gap_analysis",
      "opportunity_generation",
      "opportunity_evaluation",
      "evidence_audit",
      "completed",
      "failed",
    ]) {
      // The Failure_Record invariant requires failure fields exactly when status is 'failed'.
      expect(
        await sqlState(
          `UPDATE public.research_sessions
           SET status = $2,
               failure_code = CASE WHEN $2 = 'failed' THEN 'internal_error' END,
               failed_at_status = CASE WHEN $2 = 'failed' THEN 'pending' END
           WHERE id = $1`,
          [seeded.researchSessionId, status],
        ),
      ).toBeUndefined();
    }
  });

  it("rejects an out-of-range research_jobs.state", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.research_jobs (research_session_id, stage, state, max_attempts)
         VALUES ($1, 'pain_discovery', 'bogus', 3)`,
        [seeded.researchSessionId],
      ),
    ).toBe(CHECK_VIOLATION);
  });

  it("rejects an out-of-range claims.audit_status", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.claims (research_session_id, statement, audit_status, dedupe_key)
         VALUES ($1, 's', 'bogus', 'bogus-key')`,
        [seeded.researchSessionId],
      ),
    ).toBe(CHECK_VIOLATION);
  });

  it("rejects an out-of-range opportunity_audits.audit_status", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.opportunity_audits (business_opportunity_id, audit_status)
         VALUES ($1, 'bogus')`,
        [seeded.businessOpportunityId],
      ),
    ).toBe(CHECK_VIOLATION);
  });

  it("rejects a research session with neither user_id nor anonymous_session_id", async () => {
    expect(
      await sqlState(
        `INSERT INTO public.research_sessions (audience, region, languages)
         VALUES ('a', 'r', ARRAY['en'])`,
      ),
    ).toBe(CHECK_VIOLATION);
  });
});

describe("cache key uniqueness", () => {
  it("rejects a duplicate search_cache.cache_key", async () => {
    await db.client.query(
      `INSERT INTO public.search_cache (cache_key, query, provider, response, expires_at)
       VALUES ('dup-search', 'q', 'tavily', '{}'::jsonb, ${FUTURE})`,
    );
    try {
      expect(
        await sqlState(
          `INSERT INTO public.search_cache (cache_key, query, provider, response, expires_at)
           VALUES ('dup-search', 'q2', 'tavily', '{}'::jsonb, ${FUTURE})`,
        ),
      ).toBe(UNIQUE_VIOLATION);
    } finally {
      await db.client.query(`DELETE FROM public.search_cache WHERE cache_key = 'dup-search'`);
    }
  });

  it("rejects a duplicate ai_analysis_cache.cache_key", async () => {
    const insert = `INSERT INTO public.ai_analysis_cache
      (cache_key, agent_type, model, prompt_version, result, expires_at)
      VALUES ('dup-ai', 'pain_hunter', 'm', 'v1', '{}'::jsonb, ${FUTURE})`;
    await db.client.query(insert);
    try {
      expect(await sqlState(insert)).toBe(UNIQUE_VIOLATION);
    } finally {
      await db.client.query(`DELETE FROM public.ai_analysis_cache WHERE cache_key = 'dup-ai'`);
    }
  });

  it("rejects a duplicate cache_locks.cache_key", async () => {
    const insert = `INSERT INTO public.cache_locks (cache_key, lock_owner, expires_at)
      VALUES ('dup-lock', 'a', ${FUTURE})`;
    await db.client.query(insert);
    try {
      expect(await sqlState(insert)).toBe(UNIQUE_VIOLATION);
    } finally {
      await db.client.query(`DELETE FROM public.cache_locks WHERE cache_key = 'dup-lock'`);
    }
  });

  it("enforces uniqueness of extraction_cache by (canonical_url, provider)", async () => {
    const insert = (provider: string) =>
      `INSERT INTO public.extraction_cache
        (canonical_url, provider, extracted_content, content_hash, expires_at)
        VALUES ('https://example.com/dup', '${provider}', 't', 'h', ${FUTURE})`;
    await db.client.query(insert("tavily"));
    try {
      expect(await sqlState(insert("tavily"))).toBe(UNIQUE_VIOLATION);
      // Same URL under a different provider is a distinct entry.
      expect(await sqlState(insert("other"))).toBeUndefined();
    } finally {
      await db.client.query(
        `DELETE FROM public.extraction_cache WHERE canonical_url = 'https://example.com/dup'`,
      );
    }
  });
});

describe("updated_at trigger", () => {
  it("has a trigger on every table that has an updated_at column", async () => {
    const { rows } = await db.client.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.column_name = 'updated_at'
         AND NOT EXISTS (
           SELECT 1 FROM pg_trigger t
           WHERE t.tgrelid = format('public.%I', c.table_name)::regclass
             AND NOT t.tgisinternal)`,
    );
    expect(rows).toEqual([]);
  });

  it("advances updated_at when a row is updated", async () => {
    // Autocommit statements, so now() differs between them. The explicit
    // updated_at below must be overridden by the trigger.
    const result = await db.client.query<{ updated_at: Date }>(
      `UPDATE public.research_sessions
       SET updated_at = '2000-01-01T00:00:00Z', is_saved = NOT is_saved
       WHERE id = $1 RETURNING updated_at`,
      [seeded.researchSessionId],
    );
    expect(result.rows[0]?.updated_at.getUTCFullYear()).toBeGreaterThan(2000);

    const { rows } = await db.client.query<{ advanced: boolean }>(
      `SELECT updated_at > created_at AS advanced FROM public.research_sessions WHERE id = $1`,
      [seeded.researchSessionId],
    );
    expect(rows[0]?.advanced).toBe(true);
  });
});
