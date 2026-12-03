import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyMigrationFile,
  provisionDatabaseBeforeMigration,
  provisionTestDatabase,
  seedResearchChain,
} from "./helpers.ts";
import type { SeededResearch, TestDatabase } from "./helpers.ts";

const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";

const CORE_MIGRATION = "20261204000000_research_pipeline_core.sql";

describe("research pipeline constraints (fully migrated database)", () => {
  let db: TestDatabase;
  let seeded: SeededResearch;

  /** Runs `sql` in a rolled-back transaction; returns the SQLSTATE of the failure, or undefined. */
  async function sqlState(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<string | undefined> {
    await db.client.query("BEGIN");
    try {
      await db.client.query(sql, [...params]);
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await db.client.query("ROLLBACK");
    }
  }

  async function newSessionId(suffix: string): Promise<string> {
    const anon = await db.client.query<{ id: string }>(
      `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
       VALUES ($1, now() + interval '1 day') RETURNING id`,
      [`constraint-hash-${suffix}`],
    );
    const session = await db.client.query<{ id: string }>(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
       VALUES ($1, 'audience', 'LATAM', ARRAY['en']) RETURNING id`,
      [anon.rows[0]?.id],
    );
    const id = session.rows[0]?.id;
    if (!id) throw new Error("session seed failed");
    return id;
  }

  beforeAll(async () => {
    db = await provisionTestDatabase();
    seeded = await seedResearchChain(db.client);
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe("research_sessions failure invariant (Req 3.2, 3.3)", () => {
    const update = (set: string) =>
      sqlState(`UPDATE public.research_sessions SET ${set} WHERE id = $1`, [
        seeded.researchSessionId,
      ]);

    it("accepts failed with a code and a failed-at status", async () => {
      expect(
        await update(
          "status = 'failed', failure_code = 'timeout', failed_at_status = 'pain_discovery'",
        ),
      ).toBeUndefined();
    });

    it("rejects failed without a failure code or failed-at status", async () => {
      expect(await update("status = 'failed'")).toBe(CHECK_VIOLATION);
      expect(await update("status = 'failed', failure_code = 'timeout'")).toBe(CHECK_VIOLATION);
      expect(await update("status = 'failed', failed_at_status = 'pending'")).toBe(CHECK_VIOLATION);
    });

    it("rejects a failure record on a non-failed session", async () => {
      expect(await update("failure_code = 'timeout'")).toBe(CHECK_VIOLATION);
      expect(await update("failed_at_status = 'pending'")).toBe(CHECK_VIOLATION);
    });

    it("rejects unknown failure codes and failed-at statuses (completed and failed excluded)", async () => {
      expect(
        await update("status = 'failed', failure_code = 'boom', failed_at_status = 'pending'"),
      ).toBe(CHECK_VIOLATION);
      expect(
        await update("status = 'failed', failure_code = 'timeout', failed_at_status = 'completed'"),
      ).toBe(CHECK_VIOLATION);
      expect(
        await update("status = 'failed', failure_code = 'timeout', failed_at_status = 'failed'"),
      ).toBe(CHECK_VIOLATION);
    });
  });

  describe("research_jobs constraints (Req 3.2, 3.4)", () => {
    const insertJob = (columns: string, values: string) =>
      sqlState(
        `INSERT INTO public.research_jobs (research_session_id, stage, max_attempts, ${columns})
         VALUES ($1, 'pain_discovery', 3, ${values})`,
        [seeded.researchSessionId],
      );

    it("reuses research_jobs_session_stage_unique for one job per session and stage", async () => {
      expect(
        await sqlState(
          `INSERT INTO public.research_jobs (research_session_id, stage, max_attempts)
           VALUES ($1, 'audience_research', 3)`,
          [seeded.researchSessionId],
        ),
      ).toBe(UNIQUE_VIOLATION);

      const { rows } = await db.client.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
         WHERE conrelid = 'public.research_jobs'::regclass AND contype = 'u'`,
      );
      expect(rows.map((r) => r.conname)).toEqual(["research_jobs_session_stage_unique"]);
    });

    it("requires max_attempts with no default, and at least 1", async () => {
      expect(
        await sqlState(
          `INSERT INTO public.research_jobs (research_session_id, stage)
           VALUES ($1, 'pain_discovery')`,
          [seeded.researchSessionId],
        ),
      ).toBe("23502");
      expect(
        await sqlState(
          `INSERT INTO public.research_jobs (research_session_id, stage, max_attempts)
           VALUES ($1, 'pain_discovery', 0)`,
          [seeded.researchSessionId],
        ),
      ).toBe(CHECK_VIOLATION);
    });

    it("pairs a terminal state with finished_at", async () => {
      expect(await insertJob("state", "'completed'")).toBe(CHECK_VIOLATION);
      expect(await insertJob("state", "'failed'")).toBe(CHECK_VIOLATION);
      expect(await insertJob("state", "'cancelled'")).toBe(CHECK_VIOLATION);
      expect(await insertJob("state, finished_at", "'queued', now()")).toBe(CHECK_VIOLATION);
      expect(await insertJob("state, finished_at", "'running', now()")).toBe(CHECK_VIOLATION);
      expect(await insertJob("state, finished_at", "'completed', now()")).toBeUndefined();
    });

    it("allows a lease only while running", async () => {
      expect(await insertJob("state, lease_expires_at", "'queued', now()")).toBe(CHECK_VIOLATION);
      expect(
        await insertJob("state, finished_at, lease_expires_at", "'completed', now(), now()"),
      ).toBe(CHECK_VIOLATION);
      expect(
        await insertJob("state, lease_owner, lease_expires_at", "'running', 'w1', now()"),
      ).toBeUndefined();
    });

    it("limits failure_code to the known values", async () => {
      expect(
        await insertJob("state, finished_at, failure_code", "'failed', now(), 'timeout'"),
      ).toBeUndefined();
      expect(await insertJob("state, finished_at, failure_code", "'failed', now(), 'nope'")).toBe(
        CHECK_VIOLATION,
      );
    });
  });

  describe("sources constraints (Req 3.6)", () => {
    const insertSource = (sourceType: string, origin: string | null) =>
      sqlState(
        `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type, origin)
         VALUES ($1, 'https://example.com/new', 'https://example.com/new', $2, $3)`,
        [seeded.researchSessionId, sourceType, origin],
      );

    it("accepts each of the six source types and each origin", async () => {
      for (const type of [
        "community",
        "tech_community",
        "developer_issues",
        "reviews",
        "web",
        "official_statistics",
      ]) {
        expect(await insertSource(type, "search")).toBeUndefined();
      }
      for (const origin of ["search", "extraction", "economic_data", null]) {
        expect(await insertSource("web", origin)).toBeUndefined();
      }
    });

    it("rejects an unknown source type or origin", async () => {
      expect(await insertSource("blog", "search")).toBe(CHECK_VIOLATION);
      expect(await insertSource("web", "scrape")).toBe(CHECK_VIOLATION);
    });

    it("keeps one source per session and canonical URL", async () => {
      expect(
        await sqlState(
          `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
           SELECT research_session_id, url, canonical_url, source_type FROM public.sources WHERE id = $1`,
          [seeded.sourceId],
        ),
      ).toBe(UNIQUE_VIOLATION);
    });
  });

  describe("non-negative counters (Req 3.5, 3.7)", () => {
    it("rejects a negative research_progress counter and a second row per session", async () => {
      for (const column of ["queries_used", "extractions_used", "analyses_used"]) {
        expect(
          await sqlState(
            `UPDATE public.research_progress SET ${column} = -1 WHERE research_session_id = $1`,
            [seeded.researchSessionId],
          ),
        ).toBe(CHECK_VIOLATION);
      }
      expect(
        await sqlState(`INSERT INTO public.research_progress (research_session_id) VALUES ($1)`, [
          seeded.researchSessionId,
        ]),
      ).toBe(UNIQUE_VIOLATION);
    });

    it("defaults counters to zero for a new session row", async () => {
      const sessionId = await newSessionId("progress");
      await db.client.query(
        `INSERT INTO public.research_progress (research_session_id) VALUES ($1)`,
        [sessionId],
      );
      const { rows } = await db.client.query(
        `SELECT queries_used, extractions_used, analyses_used FROM public.research_progress
         WHERE research_session_id = $1`,
        [sessionId],
      );
      expect(rows[0]).toEqual({ queries_used: 0, extractions_used: 0, analyses_used: 0 });
    });

    it("rejects negative cache_metrics counters and unknown kinds", async () => {
      for (const column of ["hits", "misses", "stores"]) {
        expect(
          await sqlState(
            `INSERT INTO public.cache_metrics (kind, day, ${column}) VALUES ('search', '2020-01-01', -1)`,
          ),
        ).toBe(CHECK_VIOLATION);
      }
      expect(
        await sqlState(
          `INSERT INTO public.cache_metrics (kind, day) VALUES ('other', '2020-01-01')`,
        ),
      ).toBe(CHECK_VIOLATION);
    });
  });
});

describe("research pipeline core migration on a populated database (Req 3.2, 3.4, 3.6, 23.11)", () => {
  let db: TestDatabase;
  let failedSessionId: string;
  let activeSessionId: string;

  beforeAll(async () => {
    db = await provisionDatabaseBeforeMigration(CORE_MIGRATION);
    const anon = await db.client.query<{ id: string }>(
      `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
       VALUES ('pre-migration', now() + interval '1 day') RETURNING id`,
    );
    const anonId = anon.rows[0]?.id;
    const failed = await db.client.query<{ id: string }>(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages, status)
       VALUES ($1, 'a', 'r', ARRAY['en'], 'failed') RETURNING id`,
      [anonId],
    );
    const active = await db.client.query<{ id: string }>(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages, status)
       VALUES ($1, 'a', 'r', ARRAY['en'], 'pain_discovery') RETURNING id`,
      [anonId],
    );
    failedSessionId = failed.rows[0]?.id ?? "";
    activeSessionId = active.rows[0]?.id ?? "";

    await db.client.query(
      `INSERT INTO public.research_jobs (research_session_id, stage, state)
       VALUES ($1, 'audience_research', 'completed'),
              ($1, 'pain_discovery', 'running'),
              ($1, 'pain_validation', 'queued')`,
      [activeSessionId],
    );
    await db.client.query(
      `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
       VALUES ($1, 'https://e.com/a', 'https://e.com/a', 'forum'),
              ($1, 'https://e.com/b', 'https://e.com/b', 'reviews')`,
      [activeSessionId],
    );

    await applyMigrationFile(db.client, CORE_MIGRATION);
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("applies cleanly and backfills a Failure_Record on the pre-existing failed session", async () => {
    const { rows } = await db.client.query(
      `SELECT status, failure_code, failed_at_status FROM public.research_sessions WHERE id = $1`,
      [failedSessionId],
    );
    expect(rows[0]).toEqual({
      status: "failed",
      failure_code: "internal_error",
      failed_at_status: "pending",
    });
  });

  it("leaves non-failed sessions without a failure record", async () => {
    const { rows } = await db.client.query(
      `SELECT status, failure_code, failed_at_status FROM public.research_sessions WHERE id = $1`,
      [activeSessionId],
    );
    expect(rows[0]).toEqual({
      status: "pain_discovery",
      failure_code: null,
      failed_at_status: null,
    });
  });

  it("brings existing jobs in line with the finished-at and lease invariants", async () => {
    const { rows } = await db.client.query<{
      stage: string;
      finished_at: Date | null;
      lease_expires_at: Date | null;
      max_attempts: number;
    }>(
      `SELECT stage, finished_at, lease_expires_at, max_attempts FROM public.research_jobs
       WHERE research_session_id = $1`,
      [activeSessionId],
    );
    const byStage = new Map(rows.map((r) => [r.stage, r]));
    expect(byStage.get("audience_research")?.finished_at).not.toBeNull();
    expect(byStage.get("pain_discovery")?.lease_expires_at).not.toBeNull();
    expect(byStage.get("pain_validation")?.finished_at).toBeNull();
    for (const row of rows) expect(row.max_attempts).toBe(3);
  });

  it("drops the max_attempts default after the migration", async () => {
    const { rows } = await db.client.query<{ column_default: string | null }>(
      `SELECT column_default FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'research_jobs' AND column_name = 'max_attempts'`,
    );
    expect(rows[0]?.column_default).toBeNull();
  });

  it("normalizes unknown source types to web and keeps valid ones", async () => {
    const { rows } = await db.client.query<{ canonical_url: string; source_type: string }>(
      `SELECT canonical_url, source_type FROM public.sources WHERE research_session_id = $1`,
      [activeSessionId],
    );
    const byUrl = new Map(rows.map((r) => [r.canonical_url, r.source_type]));
    expect(byUrl.get("https://e.com/a")).toBe("web");
    expect(byUrl.get("https://e.com/b")).toBe("reviews");
  });

  it("enforces the new failure invariant on the migrated rows", async () => {
    await db.client.query("BEGIN");
    try {
      await expect(
        db.client.query(`UPDATE public.research_sessions SET failure_code = NULL WHERE id = $1`, [
          failedSessionId,
        ]),
      ).rejects.toMatchObject({ code: CHECK_VIOLATION });
    } finally {
      await db.client.query("ROLLBACK");
    }
  });
});
