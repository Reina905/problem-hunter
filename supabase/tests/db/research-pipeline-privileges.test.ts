import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  captureErrorAsRole,
  provisionTestDatabase,
  seedCacheRows,
  seedResearchChain,
  type ClientRole,
  type TestDatabase,
} from "./helpers.ts";

const ROLES: readonly ClientRole[] = ["anon", "authenticated"];

/** Every function the Research Pipeline migrations define in `public` (service_role only). */
const PIPELINE_FUNCTIONS = [
  // queue and job writes
  "request_stage",
  "read_stage_messages",
  "archive_stage_message",
  "delay_stage_message",
  "claim_stage_job",
  "complete_stage_job",
  "fail_stage_job",
  "cancel_stage_job",
  "requeue_stage_job",
  // cache
  "cache_get_search",
  "cache_set_search",
  "cache_get_extraction",
  "cache_set_extraction",
  "cache_get_analysis",
  "cache_set_analysis",
  "acquire_cache_lock",
  "release_cache_lock",
  "record_cache_metric",
  "invalidate_cache_by_key",
  "invalidate_cache_by_category",
  "invalidate_cache_expired",
  "invalidate_cache_by_session",
  "cache_stats",
  "cache_daily_metrics",
  // budget and pool
  "reserve_budget",
  "add_pool_source",
  "attach_pool_content",
  "list_pool_sources",
  "get_pool_source",
  // progress
  "publish_progress_event",
  "read_progress_state",
  "start_agent_run",
  "finish_agent_run",
  // sessions
  "insert_session_if_under_cap",
  "find_session_by_id",
  "count_active_sessions_for_owner",
  "conditional_update_session_status",
  "conditional_change_session_owner",
  "set_session_saved",
  "create_anonymous_session",
  "find_anonymous_session_by_credential_hash",
  // job scans
  "stage_job_to_json",
  "find_stage_job_by_id",
  "find_stage_job_by_session_stage",
  "list_stage_jobs_with_expired_lease",
  "list_completed_jobs_ahead_of_session",
  "list_active_sessions_missing_stage_job",
  "list_stalled_active_sessions",
  "list_orphaned_jobs_of_terminal_sessions",
] as const;

const PUBLIC_INTERNAL_TABLES = [
  "search_cache",
  "extraction_cache",
  "ai_analysis_cache",
  "cache_locks",
  "cache_metrics",
  "research_jobs",
  "research_progress",
] as const;

const QUEUE_TABLES = ["q_research_stages", "a_research_stages"] as const;

/** SQLSTATE insufficient_privilege. */
const INSUFFICIENT_PRIVILEGE = "42501";

describe("Research Pipeline database privileges", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    await seedResearchChain(db.client);
    await seedCacheRows(db.client);
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe("pipeline functions", () => {
    it("defines every listed function", async () => {
      const { rows } = await db.client.query<{ proname: string }>(
        `SELECT DISTINCT proname FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND proname = ANY($1::text[])`,
        [[...PIPELINE_FUNCTIONS]],
      );
      expect(rows.map((r) => r.proname).sort()).toEqual([...PIPELINE_FUNCTIONS].sort());
    });

    it("grants EXECUTE on every overload to service_role and to no client role", async () => {
      const { rows } = await db.client.query<{
        signature: string;
        service_role: boolean;
        anon: boolean;
        authenticated: boolean;
        public_acl: boolean;
      }>(
        `SELECT p.oid::regprocedure::text AS signature,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                COALESCE(p.proacl::text LIKE '%,=X/%' OR p.proacl::text LIKE '{=X/%', false) AS public_acl
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])`,
        [[...PIPELINE_FUNCTIONS]],
      );
      expect(rows.length).toBeGreaterThanOrEqual(PIPELINE_FUNCTIONS.length);
      for (const row of rows) {
        expect(row, row.signature).toMatchObject({
          service_role: true,
          anon: false,
          authenticated: false,
          public_acl: false,
        });
      }
    });

    it.each(ROLES)("rejects a direct call as %s with insufficient_privilege", async (role) => {
      const error = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT * FROM public.cache_stats()`),
      );
      expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });

      const writeError = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT * FROM public.request_stage(gen_random_uuid(), 'audience_research', 1, 3)`),
      );
      expect(writeError).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    });
  });

  describe("internal tables", () => {
    it.each(ROLES.flatMap((role) => PUBLIC_INTERNAL_TABLES.map((table) => [role, table] as const)))(
      "%s cannot read public.%s",
      async (role, table) => {
        const { rows } = await db.client.query<{ ok: boolean }>(
          `SELECT has_table_privilege($1, $2, 'SELECT') AS ok`,
          [role, `public.${table}`],
        );
        expect(rows[0]?.ok).toBe(false);

        const error = await captureErrorAsRole(db.client, role, (c) =>
          c.query(`SELECT * FROM public.${table}`),
        );
        expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
      },
    );

    it.each(ROLES.flatMap((role) => PUBLIC_INTERNAL_TABLES.map((table) => [role, table] as const)))(
      "%s cannot write public.%s",
      async (role, table) => {
        const { rows } = await db.client.query<{ ok: boolean }>(
          `SELECT has_table_privilege($1, $2, 'INSERT,UPDATE,DELETE') AS ok`,
          [role, `public.${table}`],
        );
        expect(rows[0]?.ok).toBe(false);
      },
    );
  });

  describe("Stage_Queue tables", () => {
    it.each(ROLES.flatMap((role) => QUEUE_TABLES.map((table) => [role, table] as const)))(
      "%s cannot select from pgmq.%s",
      async (role, table) => {
        const { rows } = await db.client.query<{ ok: boolean }>(
          `SELECT has_table_privilege($1, $2, 'SELECT,INSERT,UPDATE,DELETE') AS ok`,
          [role, `pgmq.${table}`],
        );
        expect(rows[0]?.ok).toBe(false);

        const error = await captureErrorAsRole(db.client, role, (c) =>
          c.query(`SELECT * FROM pgmq.${table}`),
        );
        expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
      },
    );

    it.each(ROLES)("%s cannot use the pgmq schema or call pgmq functions", async (role) => {
      const { rows } = await db.client.query<{ ok: boolean }>(
        `SELECT has_schema_privilege($1, 'pgmq', 'USAGE') AS ok`,
        [role],
      );
      expect(rows[0]?.ok).toBe(false);

      const error = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT pgmq.send('research_stages', '{}'::jsonb)`),
      );
      expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    });
  });
});
