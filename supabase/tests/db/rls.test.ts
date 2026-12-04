import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedApplicationRows } from "./application-helpers.ts";
import {
  captureErrorAsRole,
  provisionTestDatabase,
  runAsRole,
  seedCacheRows,
  seedResearchChain,
  type ClientRole,
  type TestDatabase,
} from "./helpers.ts";

/** Property 2: RLS deny-by-default across the Initial Schema (Requirements 8.16-8.18, 8.21, 8.22, 11.5). */
const TABLES = [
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

const ROLES: readonly ClientRole[] = ["anon", "authenticated"];

describe("RLS deny-by-default", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    // Seed rows so that "zero rows" is meaningful: data exists, roles must not see it.
    await seedResearchChain(db.client);
    await seedCacheRows(db.client);
    await seedApplicationRows(db.client);
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("covers exactly the thirty-three tables in public", async () => {
    const { rows } = await db.client.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    );
    expect(rows.map((row) => row.relname)).toEqual([...TABLES].sort());
  });

  it("has row level security enabled on every table in public", async () => {
    const { rows } = await db.client.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity`,
    );
    expect(rows).toEqual([]);
  });

  it("defines no policies in public", async () => {
    const { rows } = await db.client.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public'`,
    );
    expect(rows).toEqual([]);
  });

  describe.each(ROLES)("as %s", (role) => {
    it.each(TABLES)("SELECT on %s returns no rows or is rejected", async (table) => {
      const error = await captureErrorAsRole(db.client, role, async (client) => {
        const result = await client.query(`SELECT * FROM public.${table}`);
        expect(result.rowCount).toBe(0);
      });
      // A rejection (permission denied) is acceptable; an assertion failure is not.
      if (error) expect(error.message).toMatch(/permission denied|row-level security/i);
    });

    it.each(TABLES)("INSERT on %s is rejected and persists nothing", async (table) => {
      const error = await captureErrorAsRole(db.client, role, (client) =>
        client.query(`INSERT INTO public.${table} DEFAULT VALUES`),
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toMatch(/permission denied|row-level security/i);

      // Nothing was written: the superuser count equals the seeded count.
      const { rows } = await db.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM public.${table}`,
      );
      expect(Number(rows[0]?.count)).toBe(1);
    });
  });

  /**
   * Second layer: simulate Supabase default grants (a future migration, or a table created
   * outside this repo, may grant privileges to anon/authenticated). With every privilege
   * granted, RLS with no policies must still deny. The GRANT runs inside the same
   * transaction as the checks and is rolled back, so no grant persists.
   */
  describe.each(ROLES)("with all privileges granted to %s (RLS is the only barrier)", (role) => {
    async function runWithAllGrants<T>(fn: (client: typeof db.client) => Promise<T>): Promise<T> {
      await db.client.query("BEGIN");
      try {
        await db.client.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO ${role}`);
        // Lift the Spec 05 status-write guard (DD8) for this rolled-back transaction,
        // so RLS stays the only barrier these tests measure.
        await db.client.query("SELECT set_config('ph.status_write', 'on', true)");
        await db.client.query(`SET LOCAL ROLE ${role}`);
        return await fn(db.client);
      } finally {
        await db.client.query("ROLLBACK");
      }
    }

    async function captureWithAllGrants(
      fn: (client: typeof db.client) => Promise<unknown>,
    ): Promise<Error | undefined> {
      try {
        await runWithAllGrants(fn);
        return undefined;
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
      }
    }

    it.each(TABLES)("SELECT on %s returns zero rows without error", async (table) => {
      const rowCount = await runWithAllGrants(async (client) => {
        const result = await client.query(`SELECT * FROM public.${table}`);
        return result.rowCount;
      });
      expect(rowCount).toBe(0);
    });

    it.each(TABLES)("INSERT on %s is rejected by RLS, not by privileges", async (table) => {
      const error = await captureWithAllGrants((client) =>
        client.query(`INSERT INTO public.${table} DEFAULT VALUES`),
      );
      expect(error).toBeInstanceOf(Error);
      // "permission denied" here would mean the GRANT did not take effect and the test proves nothing.
      expect(error?.message).toMatch(/row-level security/i);
    });

    it.each(TABLES)("DELETE on %s affects no rows and keeps the data", async (table) => {
      const affected = await runWithAllGrants(async (client) => {
        const result = await client.query(`DELETE FROM public.${table}`);
        return result.rowCount;
      });
      expect(affected).toBe(0);

      const { rows } = await db.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM public.${table}`,
      );
      expect(Number(rows[0]?.count)).toBe(1);
    });

    // Every table (including both join tables) has `created_at`, so none needs skipping.
    // The assignment is a no-op on the value, which keeps the statement a real UPDATE
    // that needs both SELECT and UPDATE privileges, and that a permissive policy would apply.
    it.each(TABLES)("UPDATE on %s affects no rows or is rejected by RLS", async (table) => {
      const outcome = await runWithAllGrants(async (client) => {
        try {
          const result = await client.query(`UPDATE public.${table} SET created_at = created_at`);
          return { rowCount: result.rowCount, error: undefined };
        } catch (error) {
          return {
            rowCount: undefined,
            error: error instanceof Error ? error : new Error(String(error)),
          };
        }
      });

      if (outcome.error) {
        // "permission denied" would mean the GRANT did not take effect and the test proves nothing.
        expect(outcome.error.message).not.toMatch(/permission denied/i);
        expect(outcome.error.message).toMatch(/row-level security/i);
      } else {
        expect(outcome.rowCount).toBe(0);
      }
    });

    it("leaves no grants behind after the transaction rolls back", async () => {
      await runWithAllGrants(async () => undefined);
      const { rows } = await db.client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM information_schema.role_table_grants
         WHERE table_schema = 'public' AND grantee = $1`,
        [role],
      );
      expect(Number(rows[0]?.count)).toBe(0);
    });
  });

  it("denies a role even when it is the table's only visible context", async () => {
    // Sanity check that the role switch is effective inside runAsRole.
    const who = await runAsRole(db.client, "anon", async (client) => {
      const result = await client.query<{ who: string }>("SELECT current_user AS who");
      return result.rows[0]?.who;
    });
    expect(who).toBe("anon");
  });
});
