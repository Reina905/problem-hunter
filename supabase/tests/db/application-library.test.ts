import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  captureErrorAsRole,
  provisionTestDatabase,
  seedResearchChain,
  type ClientRole,
  type TestDatabase,
} from "./helpers.ts";

const ROLES: readonly ClientRole[] = ["anon", "authenticated"];
const INSUFFICIENT_PRIVILEGE = "42501";
const SIGNATURE = "public.list_user_research_sessions(uuid, integer, boolean, timestamptz, uuid)";

interface Page {
  items: { id: string; created_at: string; user_id: string; is_saved: boolean }[];
  has_more: boolean;
  last_created_at: string | null;
  last_id: string | null;
}

describe("list_user_research_sessions (Application library)", () => {
  let db: TestDatabase;
  const userA = randomUUID();
  const userB = randomUUID();
  const userEmpty = randomUUID();
  /** Ids of userA's sessions, newest first as the function must return them. */
  let expectedOrderA: string[] = [];
  let savedIdsA: string[] = [];
  let anonymousRowId: string;
  let userBSessionId: string;

  async function list(
    userId: string | null,
    limit: number | null,
    savedOnly: boolean | null = false,
    after: { createdAt: string; id: string } | null = null,
  ): Promise<Page> {
    const { rows } = await db.client.query<{ page: Page }>(
      `SELECT public.list_user_research_sessions($1::uuid, $2::integer, $3::boolean, $4::timestamptz, $5::uuid) AS page`,
      [userId, limit, savedOnly, after?.createdAt ?? null, after?.id ?? null],
    );
    const row = rows[0];
    if (!row) throw new Error("no page returned");
    return row.page;
  }

  async function insertSession(
    client: pg.Client,
    userId: string,
    createdAt: string,
    saved: boolean,
    anonymousId: string | null = null,
  ): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.research_sessions
         (user_id, anonymous_session_id, audience, region, languages, is_saved, created_at)
       VALUES ($1, $2, 'designers', 'LATAM', ARRAY['en'], $3, $4::timestamptz) RETURNING id`,
      [userId, anonymousId, saved, createdAt],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    return row.id;
  }

  beforeAll(async () => {
    db = await provisionTestDatabase();
    const c = db.client;
    for (const id of [userA, userB, userEmpty]) {
      await c.query(`INSERT INTO auth.users (id) VALUES ($1)`, [id]);
    }

    // userA: three distinct timestamps plus five rows sharing one timestamp (with
    // microseconds), some saved. Inserted in an order unrelated to the sort order.
    const tie = "2026-03-01T10:00:00.123456Z";
    const ids: { id: string; createdAt: string; saved: boolean }[] = [];
    const add = async (createdAt: string, saved: boolean) => {
      ids.push({ id: await insertSession(c, userA, createdAt, saved), createdAt, saved });
    };
    await add("2026-02-01T10:00:00Z", true);
    for (let i = 0; i < 5; i++) await add(tie, i % 2 === 0);
    await add("2026-04-01T10:00:00Z", false);
    await add("2026-03-01T10:00:00.123455Z", true);

    const sorted = [...ids].sort((x, y) => {
      if (x.createdAt !== y.createdAt) return x.createdAt < y.createdAt ? 1 : -1;
      return x.id < y.id ? 1 : -1;
    });
    expectedOrderA = sorted.map((s) => s.id);
    savedIdsA = sorted.filter((s) => s.saved).map((s) => s.id);

    userBSessionId = await insertSession(c, userB, "2026-05-01T10:00:00Z", true);

    // Anonymous row: seeded chain session, plus one that (illegally for the app) also
    // carries userA's id; the function must still exclude anonymous-owned rows.
    const chain = await seedResearchChain(c);
    anonymousRowId = await insertSession(
      c,
      userA,
      "2026-06-01T10:00:00Z",
      true,
      chain.anonymousSessionId,
    );
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe("ordering", () => {
    it("returns the user's sessions by created_at then id, descending", async () => {
      const page = await list(userA, 100);
      expect(page.items.map((i) => i.id)).toEqual(expectedOrderA);
      expect(page.has_more).toBe(false);
    });

    it("returns an empty page for a user without sessions", async () => {
      const page = await list(userEmpty, 10);
      expect(page).toEqual({ items: [], has_more: false, last_created_at: null, last_id: null });
    });
  });

  describe("keyset pagination", () => {
    it.each([1, 2, 3])("pages of %i walk every row once, across equal timestamps", async (size) => {
      const seen: string[] = [];
      let after: { createdAt: string; id: string } | null = null;
      for (let guard = 0; guard < 20; guard++) {
        const page: Page = await list(userA, size, false, after);
        seen.push(...page.items.map((i) => i.id));
        expect(page.items.length).toBeLessThanOrEqual(size);
        if (!page.has_more) break;
        expect(page.last_created_at).not.toBeNull();
        expect(page.last_id).toBe(page.items[page.items.length - 1]?.id);
        after = { createdAt: page.last_created_at as string, id: page.last_id as string };
      }
      expect(seen).toEqual(expectedOrderA);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it("reports has_more false on an exact-fit final page", async () => {
      const page = await list(userA, expectedOrderA.length);
      expect(page.has_more).toBe(false);
      const short = await list(userA, expectedOrderA.length - 1);
      expect(short.has_more).toBe(true);
    });

    it("stays stable when a newer row is inserted between pages", async () => {
      const first = await list(userA, 3);
      const newer = await insertSession(db.client, userA, "2026-07-01T10:00:00Z", false);
      try {
        const second = await list(userA, 100, false, {
          createdAt: first.last_created_at as string,
          id: first.last_id as string,
        });
        expect(second.items.map((i) => i.id)).toEqual(expectedOrderA.slice(3));
      } finally {
        await db.client.query(`DELETE FROM public.research_sessions WHERE id = $1`, [newer]);
      }
    });
  });

  describe("saved filter", () => {
    it("returns only saved sessions in the same order", async () => {
      const page = await list(userA, 100, true);
      expect(page.items.map((i) => i.id)).toEqual(savedIdsA);
      expect(page.items.every((i) => i.is_saved)).toBe(true);
    });

    it("paginates the saved subset without gaps or repeats", async () => {
      const seen: string[] = [];
      let after: { createdAt: string; id: string } | null = null;
      for (let guard = 0; guard < 20; guard++) {
        const page: Page = await list(userA, 2, true, after);
        seen.push(...page.items.map((i) => i.id));
        if (!page.has_more) break;
        after = { createdAt: page.last_created_at as string, id: page.last_id as string };
      }
      expect(seen).toEqual(savedIdsA);
    });

    it("treats a null saved flag as no filter", async () => {
      const page = await list(userA, 100, null);
      expect(page.items.map((i) => i.id)).toEqual(expectedOrderA);
    });
  });

  describe("isolation", () => {
    it("never returns another user's sessions", async () => {
      const a = await list(userA, 100);
      const b = await list(userB, 100);
      expect(a.items.every((i) => i.user_id === userA)).toBe(true);
      expect(b.items.map((i) => i.id)).toEqual([userBSessionId]);
      expect(a.items.map((i) => i.id)).not.toContain(userBSessionId);
    });

    it("excludes rows owned by an anonymous session", async () => {
      const page = await list(userA, 100);
      expect(page.items.map((i) => i.id)).not.toContain(anonymousRowId);
      const anonymousOnlyChain = await db.client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.research_sessions WHERE anonymous_session_id IS NOT NULL`,
      );
      expect(anonymousOnlyChain.rows[0]?.n).toBeGreaterThan(0);
    });

    it("ignores a cursor that belongs to another user's data", async () => {
      const page = await list(userEmpty, 10, false, {
        createdAt: "2030-01-01T00:00:00Z",
        id: userBSessionId,
      });
      expect(page.items).toEqual([]);
    });
  });

  describe("invalid parameters", () => {
    const cursorTime = "2026-03-01T10:00:00Z";

    it.each([
      ["null user", () => list(null, 10)],
      ["null limit", () => list(userA, null)],
      ["zero limit", () => list(userA, 0)],
      ["negative limit", () => list(userA, -1)],
      ["limit above 100", () => list(userA, 101)],
      [
        "cursor with only created_at",
        () => list(userA, 10, false, { createdAt: cursorTime, id: null as unknown as string }),
      ],
      [
        "cursor with only id",
        () => list(userA, 10, false, { createdAt: null as unknown as string, id: randomUUID() }),
      ],
    ])("rejects %s", async (_name, call) => {
      await expect(call()).rejects.toMatchObject({
        message: expect.stringMatching(/invalid library/),
      });
    });

    it("accepts the limit bounds 1 and 100", async () => {
      expect((await list(userA, 1)).items).toHaveLength(1);
      expect((await list(userA, 100)).items.length).toBeGreaterThan(0);
    });
  });

  describe("privileges", () => {
    it("grants EXECUTE to service_role only, with no PUBLIC grant", async () => {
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
      expect(rows).toHaveLength(1);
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
      const error = await captureErrorAsRole(db.client, role, (c) =>
        c.query(`SELECT public.list_user_research_sessions($1::uuid, 10, false, NULL, NULL)`, [
          userA,
        ]),
      );
      expect(error).toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    });

    it("does not let anon or authenticated read research_sessions directly", async () => {
      for (const role of ROLES) {
        const { rows } = await db.client.query<{ ok: boolean }>(
          `SELECT has_table_privilege($1, 'public.research_sessions', 'SELECT') AS ok`,
          [role],
        );
        // Whatever table privilege exists, RLS must hide user A's rows from a caller without a JWT.
        void rows;
        await db.client.query("BEGIN");
        try {
          await db.client.query(`SET LOCAL ROLE ${role}`);
          const visible = await db.client
            .query<{ n: number }>(
              `SELECT count(*)::int AS n FROM public.research_sessions WHERE user_id = $1`,
              [userA],
            )
            .then((r) => r.rows[0]?.n ?? 0)
            .catch((e: { code?: string }) => {
              expect(e.code).toBe(INSUFFICIENT_PRIVILEGE);
              return 0;
            });
          expect(visible).toBe(0);
        } finally {
          await db.client.query("ROLLBACK");
        }
      }
    });

    it("lets service_role execute it", async () => {
      await db.client.query("BEGIN");
      try {
        await db.client.query(`SET LOCAL ROLE service_role`);
        const { rows } = await db.client.query<{ page: Page }>(
          `SELECT public.list_user_research_sessions($1::uuid, 2, false, NULL, NULL) AS page`,
          [userA],
        );
        expect(rows[0]?.page.items).toHaveLength(2);
      } finally {
        await db.client.query("ROLLBACK");
      }
    });
  });
});
