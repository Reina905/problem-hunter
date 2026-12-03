import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  captureErrorAsRole,
  provisionTestDatabase,
  seedResearchChain,
  type ClientRole,
  type SeededResearch,
  type TestDatabase,
} from "./helpers.ts";

const ROLES: readonly ClientRole[] = ["anon", "authenticated"];

/** SQLSTATE insufficient_privilege. */
const INSUFFICIENT_PRIVILEGE = "42501";

/** Tables created by the Evidence and Opportunities schema migration. */
const NEW_TABLES = [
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
] as const;

/**
 * Every function the Evidence and Opportunities migrations create in `public`,
 * read from the migration files so a function added later is covered too.
 */
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../migrations");
const NEW_FUNCTIONS: readonly string[] = [
  ...new Set(
    readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^20261205\d+_evidence_opportunities_.*\.sql$/.test(f))
      .flatMap((f) =>
        [
          ...readFileSync(join(MIGRATIONS_DIR, f), "utf8").matchAll(
            /^CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)/gim,
          ),
        ].map((m) => m[1] as string),
      ),
  ),
].sort();

describe("Evidence and Opportunities database privileges", () => {
  let db: TestDatabase;
  let seeded: SeededResearch;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    seeded = await seedResearchChain(db.client);
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("discovers the new tables and functions from the migrations", () => {
    expect(NEW_FUNCTIONS.length).toBeGreaterThan(40);
    expect(NEW_FUNCTIONS).toEqual(
      expect.arrayContaining(["apply_audit_batch", "read_overview", "upsert_claims_with_evidence"]),
    );
  });

  describe("tables", () => {
    it("exist", async () => {
      const { rows } = await db.client.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
        [[...NEW_TABLES]],
      );
      expect(rows.map((r) => r.relname).sort()).toEqual([...NEW_TABLES].sort());
    });

    it("have Row Level Security enabled and no policy", async () => {
      const { rows } = await db.client.query<{
        relname: string;
        rls: boolean;
        policies: string;
      }>(
        `SELECT c.relname, c.relrowsecurity AS rls,
                (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::text AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
        [[...NEW_TABLES]],
      );
      expect(rows).toHaveLength(NEW_TABLES.length);
      for (const row of rows) {
        expect(row, row.relname).toMatchObject({ rls: true, policies: "0" });
      }
    });

    it.each(ROLES.flatMap((role) => NEW_TABLES.map((table) => [role, table] as const)))(
      "%s has no privilege on public.%s",
      async (role, table) => {
        const { rows } = await db.client.query<{ ok: boolean }>(
          `SELECT has_table_privilege($1, $2,
             'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS ok`,
          [role, `public.${table}`],
        );
        expect(rows[0]?.ok).toBe(false);

        const error = await captureErrorAsRole(db.client, role, (c) =>
          c.query(`SELECT * FROM public.${table}`),
        );
        expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
      },
    );
  });

  describe("functions", () => {
    interface FunctionRow {
      signature: string;
      is_trigger: boolean;
      service_role: boolean;
      anon: boolean;
      authenticated: boolean;
      public_acl: boolean;
    }

    async function loadFunctions(): Promise<FunctionRow[]> {
      const { rows } = await db.client.query<FunctionRow>(
        `SELECT p.oid::regprocedure::text AS signature,
                (p.prorettype = 'pg_catalog.trigger'::regtype) AS is_trigger,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                COALESCE(p.proacl::text LIKE '%,=X/%' OR p.proacl::text LIKE '{=X/%', false) AS public_acl
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])`,
        [[...NEW_FUNCTIONS]],
      );
      return rows;
    }

    it("defines every discovered function", async () => {
      const rows = await loadFunctions();
      const found = new Set(
        rows.map((r) => r.signature.replace(/\(.*$/, "").replace("public.", "")),
      );
      expect([...found].sort()).toEqual([...NEW_FUNCTIONS]);
    });

    it("denies EXECUTE to anon, authenticated, and PUBLIC on every function", async () => {
      for (const row of await loadFunctions()) {
        expect(row, row.signature).toMatchObject({
          anon: false,
          authenticated: false,
          public_acl: false,
        });
      }
    });

    it("grants EXECUTE to service_role on every non-trigger function", async () => {
      const callable = (await loadFunctions()).filter((r) => !r.is_trigger);
      expect(callable.length).toBeGreaterThan(40);
      for (const row of callable) {
        expect(row.service_role, row.signature).toBe(true);
      }
    });

    it.each(ROLES)("%s is rejected with insufficient_privilege on direct calls", async (role) => {
      const writeError = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT public.save_stage_checkpoint($1::uuid, '{}'::jsonb)`, [
          seeded.researchSessionId,
        ]),
      );
      expect(writeError).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });

      const readError = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT public.read_overview($1::uuid)`, [seeded.researchSessionId]),
      );
      expect(readError).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    });
  });

  describe("read_* functions", () => {
    const READ_FUNCTIONS = NEW_FUNCTIONS.filter((name) => name.startsWith("read_"));

    it("are all STABLE, SECURITY INVOKER, and not SECURITY DEFINER", async () => {
      expect(READ_FUNCTIONS.length).toBeGreaterThanOrEqual(8);
      const { rows } = await db.client.query<{
        proname: string;
        provolatile: string;
        prosecdef: boolean;
      }>(
        `SELECT p.proname, p.provolatile, p.prosecdef
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])`,
        [READ_FUNCTIONS],
      );
      expect(rows.length).toBeGreaterThanOrEqual(READ_FUNCTIONS.length);
      for (const row of rows) {
        expect(row, row.proname).toMatchObject({ provolatile: "s", prosecdef: false });
      }
    });

    it("change no row when called on a seeded session", async () => {
      const s = seeded.researchSessionId;
      const calls: Record<string, [string, unknown[]]> = {
        read_overview: ["$1::uuid", [s]],
        read_pain_points: ["$1::uuid", [s]],
        read_pain_point_detail: ["$1::uuid, $2::uuid", [s, seeded.painPointId]],
        read_market_analysis: ["$1::uuid, $2::uuid", [s, seeded.painPointId]],
        read_opportunities: ["$1::uuid, $2::uuid", [s, seeded.painPointId]],
        read_opportunity_detail: ["$1::uuid, $2::uuid", [s, seeded.businessOpportunityId]],
        read_opportunity_audit: ["$1::uuid, $2::uuid", [s, seeded.businessOpportunityId]],
        read_trace_bundle: ["$1::uuid, $2::uuid", [s, seeded.businessOpportunityId]],
        read_evidence_page: ["$1::uuid, 'all', NULL::uuid, 10, NULL::text", [s]],
      };
      // Every discovered read_* function must have a call here.
      expect(Object.keys(calls).sort()).toEqual([...READ_FUNCTIONS]);

      const { rows: tables } = await db.client.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`,
      );
      const snapshot = async (): Promise<Record<string, string>> => {
        const out: Record<string, string> = {};
        for (const { relname } of tables) {
          const { rows } = await db.client.query<{ digest: string }>(
            `SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS digest
             FROM public."${relname}" t`,
          );
          out[relname] = rows[0]?.digest ?? "";
        }
        return out;
      };

      const before = await snapshot();
      for (const [name, [args, params]] of Object.entries(calls)) {
        // A read-only transaction makes any write inside a read_* function fail; the
        // snapshot comparison below then confirms nothing changed either way. The
        // bootstrap grants service_role no table privileges, so this runs as the owner.
        await db.client.query("BEGIN READ ONLY");
        try {
          const result = await db.client.query(`SELECT public.${name}(${args}) AS value`, params);
          expect(result.rows[0]?.value, name).not.toBeUndefined();
        } finally {
          await db.client.query("ROLLBACK");
        }
      }
      expect(await snapshot()).toEqual(before);
    });
  });
});
