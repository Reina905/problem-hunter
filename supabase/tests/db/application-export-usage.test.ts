import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedApplicationRows } from "./application-helpers.ts";
import {
  captureErrorAsRole,
  provisionTestDatabase,
  seedResearchChain,
  type ClientRole,
  type SeededResearch,
  type TestDatabase,
} from "./helpers.ts";

const { Client } = pg;

const ROLES: readonly ClientRole[] = ["anon", "authenticated"];
const INSUFFICIENT_PRIVILEGE = "42501";
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const CHECK_VIOLATION = "23514";

const PERIOD_A = "2026-01-01T00:00:00Z";
const PERIOD_B = "2026-01-02T00:00:00Z";

interface Decision {
  decision: "allowed" | "denied";
  repeat: boolean;
  count: number;
  limit: number;
}

async function expectSqlState(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, "statement should have failed").toBeDefined();
  expect((caught as { code?: string }).code).toBe(code);
}

describe("Application export_usage database", () => {
  let db: TestDatabase;
  let chain: SeededResearch;
  const clients: pg.Client[] = [];
  const CONCURRENCY = 10;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    chain = await seedResearchChain(db.client);
    await seedApplicationRows(db.client);
    for (let i = 0; i < CONCURRENCY; i += 1) {
      const c = new Client({ connectionString: db.url });
      await c.connect();
      clients.push(c);
    }
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.end().catch(() => undefined)));
    await db?.drop();
  });

  async function newAnonymous(): Promise<string> {
    const { rows } = await db.client.query<{ id: string }>(
      `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
       VALUES ($1, now() + interval '1 day') RETURNING id`,
      [`hash-${randomUUID()}`],
    );
    return rows[0]?.id as string;
  }

  async function newUser(): Promise<string> {
    const { rows } = await db.client.query<{ id: string }>(
      `INSERT INTO auth.users DEFAULT VALUES RETURNING id`,
    );
    return rows[0]?.id as string;
  }

  /** A session owned by a fresh anonymous session, with `opportunities` opportunities. */
  async function newSessionWithOpportunities(
    opportunities: number,
  ): Promise<{ anonymousId: string; sessionId: string; opportunityIds: string[] }> {
    const anonymousId = await newAnonymous();
    const session = await db.client.query<{ id: string }>(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
       VALUES ($1, 'freelance designers', 'LATAM', ARRAY['en']) RETURNING id`,
      [anonymousId],
    );
    const sessionId = session.rows[0]?.id as string;
    const pain = await db.client.query<{ id: string }>(
      `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
       VALUES ($1, 'Pain', 'Pain description.', 'pain-x') RETURNING id`,
      [sessionId],
    );
    const painPointId = pain.rows[0]?.id as string;
    const opportunityIds: string[] = [];
    for (let i = 0; i < opportunities; i += 1) {
      const opp = await db.client.query<{ id: string }>(
        `INSERT INTO public.business_opportunities
           (research_session_id, pain_point_id, name, description, dedupe_key)
         VALUES ($1, $2, $3, 'Description.', $4) RETURNING id`,
        [sessionId, painPointId, `Opportunity ${i}`, `opp-${i}`],
      );
      opportunityIds.push(opp.rows[0]?.id as string);
    }
    return { anonymousId, sessionId, opportunityIds };
  }

  function insertUsage(
    client: pg.Client,
    row: {
      userId?: string | null;
      anonymousId?: string | null;
      period?: string;
      sessionId?: string;
      opportunityId?: string;
      kind?: string;
    },
  ): Promise<pg.QueryResult> {
    return client.query(
      `INSERT INTO public.export_usage
         (user_id, anonymous_session_id, period_start, research_session_id, opportunity_id, export_kind)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        row.userId ?? null,
        row.anonymousId ?? null,
        row.period ?? PERIOD_A,
        row.sessionId ?? chain.researchSessionId,
        row.opportunityId ?? chain.businessOpportunityId,
        row.kind ?? "opportunity_file",
      ],
    );
  }

  async function record(
    client: pg.Client,
    args: {
      kind: "user" | "anonymous";
      ownerId: string;
      period: string;
      sessionId: string;
      opportunityId: string;
      exportKind?: string;
      limit: number;
    },
  ): Promise<Decision> {
    const { rows } = await client.query<{ result: Decision }>(
      `SELECT public.record_export_usage($1, $2, $3, $4, $5, $6, $7) AS result`,
      [
        args.kind,
        args.ownerId,
        args.period,
        args.sessionId,
        args.opportunityId,
        args.exportKind ?? "kiro_spec",
        args.limit,
      ],
    );
    return rows[0]?.result as Decision;
  }

  async function usageCount(where: string, params: unknown[]): Promise<number> {
    const { rows } = await db.client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.export_usage WHERE ${where}`,
      params,
    );
    return rows[0]?.n ?? -1;
  }

  describe("constraints", () => {
    it("rejects a duplicate operation key for an anonymous owner", async () => {
      const anonymousId = await newAnonymous();
      await insertUsage(db.client, { anonymousId });
      await expectSqlState(insertUsage(db.client, { anonymousId }), UNIQUE_VIOLATION);
    });

    it("rejects a duplicate operation key for a user owner", async () => {
      const userId = await newUser();
      await insertUsage(db.client, { userId });
      await expectSqlState(insertUsage(db.client, { userId }), UNIQUE_VIOLATION);
    });

    it("accepts a row that differs in kind, period, or owner", async () => {
      const anonymousId = await newAnonymous();
      await insertUsage(db.client, { anonymousId });
      await insertUsage(db.client, { anonymousId, kind: "kiro_spec" });
      await insertUsage(db.client, { anonymousId, period: PERIOD_B });
      await insertUsage(db.client, { anonymousId: await newAnonymous() });
    });

    it("requires exactly one owner (none and both are rejected)", async () => {
      await expectSqlState(insertUsage(db.client, {}), CHECK_VIOLATION);
      await expectSqlState(
        insertUsage(db.client, { userId: await newUser(), anonymousId: await newAnonymous() }),
        CHECK_VIOLATION,
      );
    });

    it("rejects an unknown export kind", async () => {
      await expectSqlState(
        insertUsage(db.client, { anonymousId: await newAnonymous(), kind: "pdf" }),
        CHECK_VIOLATION,
      );
    });

    it("rejects an Opportunity that belongs to another session in record_export_usage", async () => {
      // The table has no foreign key to the session or the Opportunity, so the function guards it.
      const other = await newSessionWithOpportunities(1);
      const anonymousId = await newAnonymous();
      await expectSqlState(
        record(db.client, {
          kind: "anonymous",
          ownerId: anonymousId,
          period: PERIOD_A,
          sessionId: chain.researchSessionId,
          opportunityId: other.opportunityIds[0] as string,
          limit: 5,
        }),
        FOREIGN_KEY_VIOLATION,
      );
      await expectSqlState(
        record(db.client, {
          kind: "anonymous",
          ownerId: anonymousId,
          period: PERIOD_A,
          sessionId: randomUUID(),
          opportunityId: randomUUID(),
          limit: 5,
        }),
        FOREIGN_KEY_VIOLATION,
      );
      expect(await usageCount("anonymous_session_id = $1", [anonymousId])).toBe(0);
    });
    it("has no foreign key from export_usage to research_sessions or business_opportunities", async () => {
      const { rows } = await db.client.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'public.export_usage'::regclass AND contype = 'f'
            AND confrelid IN ('public.research_sessions'::regclass, 'public.business_opportunities'::regclass)`,
      );
      expect(rows).toEqual([]);
    });

    it("rejects an unknown owner reference", async () => {
      await expectSqlState(insertUsage(db.client, { userId: randomUUID() }), FOREIGN_KEY_VIOLATION);
      await expectSqlState(
        insertUsage(db.client, { anonymousId: randomUUID() }),
        FOREIGN_KEY_VIOLATION,
      );
    });
  });

  describe("cascades", () => {
    it("keeps usage rows when the research session is deleted, so the limit is not reset", async () => {
      const s = await newSessionWithOpportunities(1);
      await insertUsage(db.client, {
        anonymousId: s.anonymousId,
        sessionId: s.sessionId,
        opportunityId: s.opportunityIds[0],
      });
      expect(await usageCount("research_session_id = $1", [s.sessionId])).toBe(1);
      await db.client.query(`DELETE FROM public.research_sessions WHERE id = $1`, [s.sessionId]);
      expect(await usageCount("research_session_id = $1", [s.sessionId])).toBe(1);
    });

    it("keeps usage rows when the Opportunity is deleted", async () => {
      const s = await newSessionWithOpportunities(1);
      await insertUsage(db.client, {
        anonymousId: s.anonymousId,
        sessionId: s.sessionId,
        opportunityId: s.opportunityIds[0],
      });
      await db.client.query(`DELETE FROM public.business_opportunities WHERE id = $1`, [
        s.opportunityIds[0],
      ]);
      expect(await usageCount("research_session_id = $1", [s.sessionId])).toBe(1);
    });

    it("deletes usage rows when the Anonymous_Session is deleted", async () => {
      const s = await newSessionWithOpportunities(1);
      // A second anonymous owner exports against this session; the session survives.
      const exporter = await newAnonymous();
      await insertUsage(db.client, {
        anonymousId: exporter,
        sessionId: s.sessionId,
        opportunityId: s.opportunityIds[0],
      });
      await db.client.query(`DELETE FROM public.anonymous_sessions WHERE id = $1`, [exporter]);
      expect(await usageCount("anonymous_session_id = $1", [exporter])).toBe(0);
      const { rows } = await db.client.query(
        `SELECT 1 FROM public.research_sessions WHERE id = $1`,
        [s.sessionId],
      );
      expect(rows).toHaveLength(1);
    });

    it("deletes usage rows when the user is deleted", async () => {
      const s = await newSessionWithOpportunities(1);
      const userId = await newUser();
      await insertUsage(db.client, {
        userId,
        sessionId: s.sessionId,
        opportunityId: s.opportunityIds[0],
      });
      await db.client.query(`DELETE FROM auth.users WHERE id = $1`, [userId]);
      expect(await usageCount("user_id = $1", [userId])).toBe(0);
    });
  });

  describe("privileges and Row Level Security", () => {
    it("has RLS enabled and no policy", async () => {
      const table = await db.client.query<{ relrowsecurity: boolean }>(
        `SELECT relrowsecurity FROM pg_class
          WHERE oid = 'public.export_usage'::regclass`,
      );
      expect(table.rows[0]?.relrowsecurity).toBe(true);
      const policies = await db.client.query(
        `SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'export_usage'`,
      );
      expect(policies.rows).toHaveLength(0);
    });

    it.each(ROLES)("denies %s any table access", async (role) => {
      for (const sql of [
        `SELECT * FROM public.export_usage`,
        `INSERT INTO public.export_usage
           (anonymous_session_id, period_start, research_session_id, opportunity_id, export_kind)
         VALUES ('${chain.anonymousSessionId}', now(), '${chain.researchSessionId}',
                 '${chain.businessOpportunityId}', 'kiro_spec')`,
        `UPDATE public.export_usage SET export_kind = 'kiro_spec'`,
        `DELETE FROM public.export_usage`,
      ]) {
        const error = await captureErrorAsRole(db.client, role, (c) => c.query(sql));
        expect((error as { code?: string } | undefined)?.code).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });

    it.each(ROLES)("denies %s execute on record_export_usage", async (role) => {
      const error = await captureErrorAsRole(db.client, role, (c) =>
        c.query(
          `SELECT public.record_export_usage('anonymous', $1, now(), $2, $3, 'kiro_spec', 5)`,
          [chain.anonymousSessionId, chain.researchSessionId, chain.businessOpportunityId],
        ),
      );
      expect((error as { code?: string } | undefined)?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("allows service_role to read, insert and call the function, but not update or delete", async () => {
      const anonymousId = await newAnonymous();
      await db.client.query("BEGIN");
      try {
        await db.client.query("SET LOCAL ROLE service_role");
        await db.client.query(`SELECT count(*) FROM public.export_usage`);
        await insertUsage(db.client, { anonymousId });
        const decision = await record(db.client, {
          kind: "anonymous",
          ownerId: anonymousId,
          period: PERIOD_B,
          sessionId: chain.researchSessionId,
          opportunityId: chain.businessOpportunityId,
          limit: 5,
        });
        expect(decision.decision).toBe("allowed");
      } finally {
        await db.client.query("ROLLBACK");
      }

      for (const sql of [
        `UPDATE public.export_usage SET export_kind = 'kiro_spec'`,
        `DELETE FROM public.export_usage`,
      ]) {
        await db.client.query("BEGIN");
        try {
          await db.client.query("SET LOCAL ROLE service_role");
          await expectSqlState(db.client.query(sql), INSUFFICIENT_PRIVILEGE);
        } finally {
          await db.client.query("ROLLBACK");
        }
      }
    });
  });

  describe("record_export_usage", () => {
    it("records a first operation, then treats a repeat as free", async () => {
      const s = await newSessionWithOpportunities(2);
      const [first, second] = s.opportunityIds as [string, string];
      const base = {
        kind: "anonymous" as const,
        ownerId: s.anonymousId,
        period: PERIOD_A,
        sessionId: s.sessionId,
        limit: 1,
      };

      expect(await record(db.client, { ...base, opportunityId: first })).toEqual({
        decision: "allowed",
        repeat: false,
        count: 1,
        limit: 1,
      });
      // At the limit, the same operation is allowed again and does not count.
      expect(await record(db.client, { ...base, opportunityId: first })).toEqual({
        decision: "allowed",
        repeat: true,
        count: 1,
        limit: 1,
      });
      // A new combination at the limit is denied and stores nothing.
      expect(await record(db.client, { ...base, opportunityId: second })).toMatchObject({
        decision: "denied",
        repeat: false,
        count: 1,
      });
      expect(await usageCount("anonymous_session_id = $1", [s.anonymousId])).toBe(1);
    });

    it("counts a different export kind as a distinct operation", async () => {
      const s = await newSessionWithOpportunities(1);
      const base = {
        kind: "anonymous" as const,
        ownerId: s.anonymousId,
        period: PERIOD_A,
        sessionId: s.sessionId,
        opportunityId: s.opportunityIds[0] as string,
        limit: 1,
      };
      expect((await record(db.client, { ...base, exportKind: "kiro_spec" })).decision).toBe(
        "allowed",
      );
      expect((await record(db.client, { ...base, exportKind: "opportunity_file" })).decision).toBe(
        "denied",
      );
    });

    it("counts user owners the same way and keeps owners independent", async () => {
      const s = await newSessionWithOpportunities(2);
      const userId = await newUser();
      const base = { period: PERIOD_A, sessionId: s.sessionId, limit: 1 };
      const [first, second] = s.opportunityIds as [string, string];

      expect(
        (await record(db.client, { ...base, kind: "user", ownerId: userId, opportunityId: first }))
          .decision,
      ).toBe("allowed");
      expect(
        (await record(db.client, { ...base, kind: "user", ownerId: userId, opportunityId: second }))
          .decision,
      ).toBe("denied");
      // The anonymous owner of the same session has its own budget.
      expect(
        (
          await record(db.client, {
            ...base,
            kind: "anonymous",
            ownerId: s.anonymousId,
            opportunityId: second,
          })
        ).decision,
      ).toBe("allowed");
      expect(await usageCount("user_id = $1", [userId])).toBe(1);
    });

    it("limits per period: a new period starts a fresh count", async () => {
      const s = await newSessionWithOpportunities(2);
      const [first, second] = s.opportunityIds as [string, string];
      const base = {
        kind: "anonymous" as const,
        ownerId: s.anonymousId,
        sessionId: s.sessionId,
        limit: 1,
      };

      expect(
        (await record(db.client, { ...base, period: PERIOD_A, opportunityId: first })).decision,
      ).toBe("allowed");
      expect(
        (await record(db.client, { ...base, period: PERIOD_A, opportunityId: second })).decision,
      ).toBe("denied");
      // The instant the window rolls over, the same owner may export again.
      expect(
        (await record(db.client, { ...base, period: PERIOD_B, opportunityId: second })).decision,
      ).toBe("allowed");
      // A repeat in the earlier period is still free and unchanged.
      expect(
        await record(db.client, { ...base, period: PERIOD_A, opportunityId: first }),
      ).toMatchObject({
        decision: "allowed",
        repeat: true,
        count: 1,
      });
    });

    it("rejects invalid owner, kind and limit", async () => {
      const args = {
        kind: "anonymous" as const,
        ownerId: chain.anonymousSessionId,
        period: PERIOD_A,
        sessionId: chain.researchSessionId,
        opportunityId: chain.businessOpportunityId,
        limit: 1,
      };
      await expect(record(db.client, { ...args, kind: "system" as never })).rejects.toThrow();
      await expect(record(db.client, { ...args, exportKind: "pdf" })).rejects.toThrow();
      await expect(record(db.client, { ...args, limit: 0 })).rejects.toThrow();
    });

    it("allows exactly L of N concurrent distinct operations under separate connections", async () => {
      const limit = 3;
      const s = await newSessionWithOpportunities(CONCURRENCY);
      const decisions = await Promise.all(
        clients.map((c, i) =>
          record(c, {
            kind: "anonymous",
            ownerId: s.anonymousId,
            period: PERIOD_A,
            sessionId: s.sessionId,
            opportunityId: s.opportunityIds[i] as string,
            limit,
          }),
        ),
      );
      expect(decisions.filter((d) => d.decision === "allowed")).toHaveLength(limit);
      expect(decisions.filter((d) => d.decision === "denied")).toHaveLength(CONCURRENCY - limit);
      expect(await usageCount("anonymous_session_id = $1", [s.anonymousId])).toBe(limit);
    });

    it("records one row for N concurrent identical operations", async () => {
      const s = await newSessionWithOpportunities(1);
      const decisions = await Promise.all(
        clients.map((c) =>
          record(c, {
            kind: "anonymous",
            ownerId: s.anonymousId,
            period: PERIOD_A,
            sessionId: s.sessionId,
            opportunityId: s.opportunityIds[0] as string,
            limit: 1,
          }),
        ),
      );
      expect(decisions.every((d) => d.decision === "allowed")).toBe(true);
      expect(decisions.filter((d) => !d.repeat)).toHaveLength(1);
      expect(await usageCount("anonymous_session_id = $1", [s.anonymousId])).toBe(1);
    });
  });
});
