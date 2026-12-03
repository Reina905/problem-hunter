import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { provisionTestDatabase, seedResearchChain, type TestDatabase } from "./helpers.ts";

const { Client } = pg;
const N = 12;
const STAGE = "audience_research";

describe("research pipeline database concurrency", () => {
  let db: TestDatabase;
  let clients: pg.Client[];

  beforeAll(async () => {
    db = await provisionTestDatabase();
    // Separate connections: each concurrent caller runs in its own session/transaction.
    clients = await Promise.all(
      Array.from({ length: N }, async () => {
        const c = new Client({ connectionString: db.url });
        await c.connect();
        return c;
      }),
    );
  });

  afterAll(async () => {
    await Promise.all((clients ?? []).map((c) => c.end().catch(() => undefined)));
    await db?.drop();
  });

  /** Creates a bare pending session with no job, owned by a fresh anonymous session. */
  async function newSession(): Promise<string> {
    const anon = await db.client.query<{ id: string }>(
      `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
       VALUES ($1, now() + interval '1 day') RETURNING id`,
      [`hash-${randomUUID()}`],
    );
    const session = await db.client.query<{ id: string }>(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
       VALUES ($1, 'freelance designers', 'LATAM', ARRAY['en']) RETURNING id`,
      [anon.rows[0]?.id],
    );
    const id = session.rows[0]?.id;
    if (!id) throw new Error("session seed failed");
    return id;
  }

  async function scalar(sql: string, params: unknown[] = []): Promise<number> {
    const { rows } = await db.client.query<{ n: number }>(sql, params);
    return rows[0]?.n ?? -1;
  }

  const jobCount = (sessionId: string) =>
    scalar(`SELECT count(*)::int AS n FROM public.research_jobs WHERE research_session_id = $1`, [
      sessionId,
    ]);
  const queueCount = (sessionId: string) =>
    scalar(
      `SELECT count(*)::int AS n FROM pgmq.q_research_stages WHERE message->>'sessionId' = $1`,
      [sessionId],
    );

  // Feature: research-pipeline, Property 3: request_stage is idempotent and exactly-once under N concurrent callers
  // Validates: Requirements 6.2, 6.3, 6.4, 23.9
  describe("Property 3: request_stage", () => {
    it("creates one job and one message for N concurrent callers; all see the same job", async () => {
      const sessionId = await newSession();
      const results = await Promise.all(
        clients.map((c) =>
          c.query<{ applied: boolean; job_id: string }>(
            `SELECT * FROM public.request_stage($1, $2, 1, 3)`,
            [sessionId, STAGE],
          ),
        ),
      );
      const rows = results.map((r) => r.rows[0]);
      expect(rows.filter((r) => r?.applied).length).toBe(1);
      expect(new Set(rows.map((r) => r?.job_id)).size).toBe(1);
      expect(await jobCount(sessionId)).toBe(1);
      expect(await queueCount(sessionId)).toBe(1);
    });

    it("is idempotent on later calls and creates no job or message for a missing session", async () => {
      const sessionId = await newSession();
      await clients[0]?.query(`SELECT * FROM public.request_stage($1, $2, 1, 3)`, [
        sessionId,
        STAGE,
      ]);
      const again = await clients[1]?.query(`SELECT * FROM public.request_stage($1, $2, 1, 3)`, [
        sessionId,
        STAGE,
      ]);
      expect(again?.rows[0]?.applied).toBe(false);
      expect(await jobCount(sessionId)).toBe(1);
      expect(await queueCount(sessionId)).toBe(1);

      const missing = randomUUID();
      const results = await Promise.all(
        clients.map((c) =>
          c.query(`SELECT * FROM public.request_stage($1, $2, 1, 3)`, [missing, STAGE]),
        ),
      );
      expect(results.every((r) => r.rows[0]?.applied === false)).toBe(true);
      expect(await jobCount(missing)).toBe(0);
      expect(await queueCount(missing)).toBe(0);
    });
  });

  // Feature: research-pipeline, Property 4: claim_stage_job grants the lease to exactly one of N concurrent claimants
  // Validates: Requirements 6.5, 6.7, 7.2, 23.10
  describe("Property 4: claim_stage_job", () => {
    it("grants exactly one claimant, increments attempts once, and reports LEASE_HELD to the rest", async () => {
      const sessionId = await newSession();
      await db.client.query(`SELECT * FROM public.request_stage($1, $2, 1, 3)`, [sessionId, STAGE]);
      const results = await Promise.all(
        clients.map((c, i) =>
          c.query<{ applied: boolean; reason: string | null }>(
            `SELECT * FROM public.claim_stage_job($1, $2, $3, 60, 3)`,
            [sessionId, STAGE, `owner-${i}`],
          ),
        ),
      );
      const rows = results.map((r) => r.rows[0]);
      expect(rows.filter((r) => r?.applied).length).toBe(1);
      expect(rows.filter((r) => !r?.applied).every((r) => r?.reason === "LEASE_HELD")).toBe(true);
      const { rows: job } = await db.client.query<{ attempts: number; state: string }>(
        `SELECT attempts, state FROM public.research_jobs WHERE research_session_id = $1`,
        [sessionId],
      );
      expect(job[0]).toEqual({ attempts: 1, state: "running" });
    });

    it("lets exactly one claimant recover an expired lease", async () => {
      const sessionId = await newSession();
      await db.client.query(`SELECT * FROM public.request_stage($1, $2, 1, 3)`, [sessionId, STAGE]);
      await db.client.query(`SELECT * FROM public.claim_stage_job($1, $2, 'crashed', 60, 3)`, [
        sessionId,
        STAGE,
      ]);
      await db.client.query(
        `UPDATE public.research_jobs SET lease_expires_at = now() - interval '1 second'
         WHERE research_session_id = $1`,
        [sessionId],
      );
      const results = await Promise.all(
        clients.map((c, i) =>
          c.query<{ applied: boolean }>(`SELECT * FROM public.claim_stage_job($1, $2, $3, 60, 3)`, [
            sessionId,
            STAGE,
            `recover-${i}`,
          ]),
        ),
      );
      expect(results.filter((r) => r.rows[0]?.applied).length).toBe(1);
      const attempts = await scalar(
        `SELECT attempts AS n FROM public.research_jobs WHERE research_session_id = $1`,
        [sessionId],
      );
      expect(attempts).toBe(2);
    });
  });

  // Feature: research-pipeline, Property 5: acquire_cache_lock grants the lock to exactly one of N concurrent acquirers, and a crashed holder's expired lock is recoverable
  // Validates: Requirements 16.1, 16.9, 23.10
  describe("Property 5: acquire_cache_lock", () => {
    const acquireAll = (key: string) =>
      Promise.all(
        clients.map((c, i) =>
          c
            .query<{ acquire_cache_lock: boolean }>(
              `SELECT public.acquire_cache_lock($1, $2, 60)`,
              [key, `owner-${i}`],
            )
            .then((r) => r.rows[0]?.acquire_cache_lock === true),
        ),
      );

    it("grants a fresh key to exactly one acquirer", async () => {
      const granted = await acquireAll(`lock-fresh-${randomUUID()}`);
      expect(granted.filter(Boolean).length).toBe(1);
    });

    it("lets exactly one acquirer take over an expired lock of a crashed holder", async () => {
      const key = `lock-expired-${randomUUID()}`;
      await db.client.query(
        `INSERT INTO public.cache_locks (cache_key, lock_owner, expires_at)
         VALUES ($1, 'crashed', now() - interval '1 minute')`,
        [key],
      );
      const granted = await acquireAll(key);
      expect(granted.filter(Boolean).length).toBe(1);
      const { rows } = await db.client.query<{ lock_owner: string }>(
        `SELECT lock_owner FROM public.cache_locks WHERE cache_key = $1`,
        [key],
      );
      expect(rows[0]?.lock_owner).not.toBe("crashed");
    });

    it("deduplicates: only the lock winner performs the external call", async () => {
      const key = `lock-dedup-${randomUUID()}`;
      let externalCalls = 0;
      await Promise.all(
        clients.map(async (c, i) => {
          const { rows } = await c.query<{ ok: boolean }>(
            `SELECT public.acquire_cache_lock($1, $2, 60) AS ok`,
            [key, `owner-${i}`],
          );
          if (rows[0]?.ok) externalCalls += 1;
        }),
      );
      expect(externalCalls).toBe(1);
    });
  });

  // Feature: research-pipeline, Property 6: reserve_budget grants exactly limit of N concurrent reservations
  // Validates: Requirements 12.1, 12.4, 23.10
  describe("Property 6: reserve_budget", () => {
    it.each([
      ["query", "queries_used"],
      ["extraction", "extractions_used"],
      ["analysis", "analyses_used"],
    ] as const)("grants exactly the limit for %s and never exceeds it", async (counter, column) => {
      const seeded = await seedResearchChain(db.client, `budget-${counter}`);
      const limit = 5;
      const results = await Promise.all(
        clients.map((c) =>
          c.query<{ reserve_budget: boolean }>(`SELECT public.reserve_budget($1, $2, $3)`, [
            seeded.researchSessionId,
            counter,
            limit,
          ]),
        ),
      );
      expect(results.filter((r) => r.rows[0]?.reserve_budget).length).toBe(limit);
      const used = await scalar(
        `SELECT ${column} AS n FROM public.research_progress WHERE research_session_id = $1`,
        [seeded.researchSessionId],
      );
      expect(used).toBe(limit);
    });

    it("creates the progress row lazily without duplicates under concurrency", async () => {
      const sessionId = await newSession();
      await Promise.all(
        clients.map((c) => c.query(`SELECT public.reserve_budget($1, 'query', 100)`, [sessionId])),
      );
      const rows = await scalar(
        `SELECT count(*)::int AS n FROM public.research_progress WHERE research_session_id = $1`,
        [sessionId],
      );
      expect(rows).toBe(1);
      const used = await scalar(
        `SELECT queries_used AS n FROM public.research_progress WHERE research_session_id = $1`,
        [sessionId],
      );
      expect(used).toBe(N);
    });
  });

  describe("conditional status update and capped insert", () => {
    it("applies a conditional status update for exactly one of N concurrent callers", async () => {
      const sessionId = await newSession();
      const results = await Promise.all(
        clients.map((c) =>
          c.query<{ conditional_update_session_status: { applied: boolean } }>(
            `SELECT public.conditional_update_session_status($1, 'pending', $2, NULL, NULL, now())`,
            [sessionId, STAGE],
          ),
        ),
      );
      const applied = results.filter((r) => r.rows[0]?.conditional_update_session_status.applied);
      expect(applied.length).toBe(1);
      const { rows } = await db.client.query<{ status: string }>(
        `SELECT status FROM public.research_sessions WHERE id = $1`,
        [sessionId],
      );
      expect(rows[0]?.status).toBe(STAGE);
    });

    it("never exceeds the active-session cap under concurrent inserts for one owner", async () => {
      const anon = await db.client.query<{ id: string }>(
        `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
         VALUES ($1, now() + interval '1 day') RETURNING id`,
        [`hash-${randomUUID()}`],
      );
      const ownerId = anon.rows[0]?.id;
      const cap = 3;
      const results = await Promise.all(
        clients.map((c) =>
          c.query<{ insert_session_if_under_cap: boolean }>(
            `SELECT public.insert_session_if_under_cap($1, 'anonymous', $2, 'a', 'LATAM', NULL, ARRAY['en'], now(), $3)`,
            [randomUUID(), ownerId, cap],
          ),
        ),
      );
      expect(results.filter((r) => r.rows[0]?.insert_session_if_under_cap).length).toBe(cap);
      const stored = await scalar(
        `SELECT count(*)::int AS n FROM public.research_sessions WHERE anonymous_session_id = $1`,
        [ownerId],
      );
      expect(stored).toBe(cap);
    });
  });
});
