import { randomUUID } from "node:crypto";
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
const INSUFFICIENT_PRIVILEGE = "42501";
const SIGNATURE = "public.delete_user_research_session(uuid, uuid)";

describe("delete_user_research_session (Application research delete)", () => {
  let db: TestDatabase;
  let seq = 0;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  async function newUser(): Promise<string> {
    const id = randomUUID();
    await db.client.query(`INSERT INTO auth.users (id) VALUES ($1)`, [id]);
    return id;
  }

  /** A fully populated session (the whole research_sessions chain) owned by `userId`. */
  async function seedOwned(userId: string, status: string): Promise<SeededResearch> {
    seq += 1;
    const chain = await seedResearchChain(db.client, `del-${seq}`);
    await db.client.query(
      `UPDATE public.research_sessions
          SET user_id = $1, anonymous_session_id = NULL, status = $2,
              failure_code = CASE WHEN $2 = 'failed' THEN 'internal_error' END,
              failed_at_status = CASE WHEN $2 = 'failed' THEN 'pending' END
        WHERE id = $3`,
      [userId, status, chain.researchSessionId],
    );
    return chain;
  }

  async function remove(userId: string | null, sessionId: string): Promise<string> {
    const { rows } = await db.client.query<{ outcome: string }>(
      `SELECT public.delete_user_research_session($1::uuid, $2::uuid) AS outcome`,
      [userId, sessionId],
    );
    return rows[0]?.outcome as string;
  }

  async function count(table: string, column: string, id: string): Promise<number> {
    // Table and column names are literals from this file.
    const { rows } = await db.client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${table} WHERE ${column} = $1`,
      [id],
    );
    return rows[0]?.n ?? -1;
  }

  async function sessionTables(): Promise<string[]> {
    const { rows } = await db.client.query<{ table_name: string }>(
      `SELECT c.table_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'research_session_id'
          AND t.table_type = 'BASE TABLE' AND c.table_name <> 'export_usage'
        ORDER BY c.table_name`,
    );
    return rows.map((row) => row.table_name);
  }

  describe("deleting", () => {
    it.each(["completed", "failed"])(
      "removes a %s session of its owner and every dependent row",
      async (status) => {
        const user = await newUser();
        const chain = await seedOwned(user, status);
        const other = await seedOwned(await newUser(), "completed");
        const tables = await sessionTables();
        expect(tables).toContain("claims");
        expect(await remove(user, chain.researchSessionId)).toBe("deleted");
        expect(await count("research_sessions", "id", chain.researchSessionId)).toBe(0);
        for (const table of tables) {
          expect(await count(table, "research_session_id", chain.researchSessionId), table).toBe(0);
        }
        for (const table of ["opportunity_scores", "opportunity_audits"]) {
          expect(
            await count(table, "business_opportunity_id", chain.businessOpportunityId),
            table,
          ).toBe(0);
        }
        // Another session is untouched.
        expect(await count("research_sessions", "id", other.researchSessionId)).toBe(1);
        expect(await count("claims", "research_session_id", other.researchSessionId)).toBe(1);
      },
    );

    it("commits when the session held a verified claim (deferred support triggers do not block)", async () => {
      const user = await newUser();
      const chain = await seedOwned(user, "completed");
      await db.client.query("BEGIN");
      try {
        await db.client.query(`SELECT set_config('ph.status_write', 'on', true)`);
        await db.client.query(
          `UPDATE public.sources SET accessibility_status = 'accessible' WHERE id = $1`,
          [chain.sourceId],
        );
        await db.client.query(
          `UPDATE public.claims SET audit_status = 'verified', claim_type = 'fact' WHERE id = $1`,
          [chain.claimId],
        );
        await db.client.query("COMMIT");
      } catch (error) {
        await db.client.query("ROLLBACK");
        throw error;
      }
      expect(await remove(user, chain.researchSessionId)).toBe("deleted");
      expect(await count("claims", "id", chain.claimId)).toBe(0);
    });
  });

  describe("refusals", () => {
    it("answers not_found for another user's session and deletes nothing", async () => {
      const owner = await newUser();
      const intruder = await newUser();
      const chain = await seedOwned(owner, "completed");
      expect(await remove(intruder, chain.researchSessionId)).toBe("not_found");
      expect(await count("research_sessions", "id", chain.researchSessionId)).toBe(1);
      expect(await count("claims", "research_session_id", chain.researchSessionId)).toBe(1);
    });

    it("answers not_found for an unknown session and for an anonymous-owned one", async () => {
      expect(await remove(await newUser(), randomUUID())).toBe("not_found");
      seq += 1;
      const anonymous = await seedResearchChain(db.client, `del-anon-${seq}`);
      await db.client.query(
        `UPDATE public.research_sessions SET status = 'completed' WHERE id = $1`,
        [anonymous.researchSessionId],
      );
      expect(await remove(await newUser(), anonymous.researchSessionId)).toBe("not_found");
      expect(await count("research_sessions", "id", anonymous.researchSessionId)).toBe(1);
    });

    it.each(["pending", "pain_discovery", "evidence_audit"])(
      "answers active for a %s session and deletes nothing",
      async (status) => {
        const user = await newUser();
        const chain = await seedOwned(user, status);
        expect(await remove(user, chain.researchSessionId)).toBe("active");
        expect(await count("research_sessions", "id", chain.researchSessionId)).toBe(1);
        expect(await count("claims", "research_session_id", chain.researchSessionId)).toBe(1);
      },
    );

    it("rejects a null user or session", async () => {
      await expect(remove(null, randomUUID())).rejects.toMatchObject({
        message: expect.stringMatching(/invalid delete/),
      });
    });
  });

  describe("export usage survives the delete", () => {
    it("keeps the owner's export_usage rows so the export limit is not reset", async () => {
      const user = await newUser();
      const chain = await seedOwned(user, "completed");
      await db.client.query(
        `INSERT INTO public.export_usage
           (user_id, period_start, research_session_id, opportunity_id, export_kind)
         VALUES ($1, '2026-01-01T00:00:00Z', $2, $3, 'kiro_spec')`,
        [user, chain.researchSessionId, chain.businessOpportunityId],
      );
      expect(await remove(user, chain.researchSessionId)).toBe("deleted");
      expect(await count("export_usage", "user_id", user)).toBe(1);
      // The limit still counts the export: a limit of 1 denies a new one.
      const { rows } = await db.client
        .query<{ result: { decision: string } }>(
          `SELECT public.record_export_usage('user', $1, '2026-01-01T00:00:00Z', $2, $3, 'opportunity_file', 1) AS result`,
          [user, chain.researchSessionId, chain.businessOpportunityId],
        )
        .catch(() => ({ rows: [] as { result: { decision: string } }[] }));
      // The opportunity is gone, so the function refuses it; either way no new row exists.
      expect(rows.length === 0 || rows[0]?.result.decision === "denied").toBe(true);
      expect(await count("export_usage", "user_id", user)).toBe(1);
    });
  });

  describe("privileges", () => {
    it("is SECURITY DEFINER with an empty search_path and executable by service_role only", async () => {
      const { rows } = await db.client.query<{
        service_role: boolean;
        anon: boolean;
        authenticated: boolean;
        public_acl: boolean;
        security_definer: boolean;
        config: string[] | null;
      }>(
        `SELECT has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                COALESCE(p.proacl::text LIKE '%,=X/%' OR p.proacl::text LIKE '{=X/%', false) AS public_acl,
                p.prosecdef AS security_definer,
                p.proconfig AS config
           FROM pg_proc p
          WHERE p.oid = to_regprocedure($1)`,
        [SIGNATURE],
      );
      expect(rows[0]).toMatchObject({
        service_role: true,
        anon: false,
        authenticated: false,
        public_acl: false,
        security_definer: true,
      });
      expect(rows[0]?.config).toContain('search_path=""');
    });

    it.each(ROLES)("rejects a direct call as %s with insufficient_privilege", async (role) => {
      const user = await newUser();
      const chain = await seedOwned(user, "completed");
      const error = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT public.delete_user_research_session($1::uuid, $2::uuid)`, [
          user,
          chain.researchSessionId,
        ]),
      );
      expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
      expect(await count("research_sessions", "id", chain.researchSessionId)).toBe(1);
    });

    it("lets service_role call it", async () => {
      const user = await newUser();
      const chain = await seedOwned(user, "completed");
      await db.client.query("BEGIN");
      try {
        await db.client.query("SET LOCAL ROLE service_role");
        const { rows } = await db.client.query<{ outcome: string }>(
          `SELECT public.delete_user_research_session($1::uuid, $2::uuid) AS outcome`,
          [user, chain.researchSessionId],
        );
        expect(rows[0]?.outcome).toBe("deleted");
      } finally {
        await db.client.query("ROLLBACK");
      }
    });
  });
});
