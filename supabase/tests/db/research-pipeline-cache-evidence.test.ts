import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { provisionTestDatabase, seedResearchChain, type TestDatabase } from "./helpers.ts";

/** Evidence_Tables plus the session Pool_Source rows (`sources` backs the Research_Pool). */
const PROTECTED_TABLES = [
  "sources",
  "evidence_records",
  "claims",
  "pain_point_evidence",
  "opportunity_claims",
  "opportunity_audits",
] as const;

describe("Research Pipeline: evidence and Pool_Source survival under cache invalidation", () => {
  let db: TestDatabase;
  let suffixCounter = 0;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  /** Full row contents (not just counts), so an in-place modification is also detected. */
  async function snapshotProtected(): Promise<Record<string, unknown[]>> {
    const snapshot: Record<string, unknown[]> = {};
    for (const table of PROTECTED_TABLES) {
      const { rows } = await db.client.query<{ row: unknown }>(
        `SELECT to_jsonb(t) AS row FROM public.${table} AS t ORDER BY t.id`,
      );
      snapshot[table] = rows.map((r) => r.row);
    }
    return snapshot;
  }

  async function count(table: string): Promise<number> {
    const { rows } = await db.client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${table}`,
    );
    return rows[0]?.n ?? 0;
  }

  /** Seeds an evidence chain, extra Pool_Sources, cache rows of every kind, and one active lock. */
  async function seedScenario(): Promise<{ sessionId: string; lockKey: string }> {
    const suffix = `ce-${++suffixCounter}`;
    // Cache tables only: keeps per-mode deletion counts independent of earlier scenarios.
    for (const table of ["search_cache", "extraction_cache", "ai_analysis_cache", "cache_locks"]) {
      await db.client.query(`DELETE FROM public.${table}`);
    }
    const chain = await seedResearchChain(db.client, suffix);
    for (let i = 0; i < 3; i++) {
      await db.client.query(
        `SELECT * FROM public.add_pool_source($1, $2, $2, 'community', 'search', 'tavily',
           'pain_discovery', 'q', false, 50)`,
        [chain.researchSessionId, `https://example.com/pool-${suffix}-${i}`],
      );
    }

    const live = "now() + interval '1 day'";
    const dead = "now() - interval '1 hour'";
    for (const [tag, expiry] of [
      ["live", live],
      ["dead", dead],
    ] as const) {
      await db.client.query(
        `INSERT INTO public.search_cache (cache_key, query, provider, response, category, expires_at)
         VALUES ($1, 'q', 'tavily', '{}'::jsonb, 'problems', ${expiry})`,
        [`search-${suffix}-${tag}`],
      );
      await db.client.query(
        `INSERT INTO public.extraction_cache
           (canonical_url, provider, extracted_content, content_hash, category, expires_at)
         VALUES ($1, 'tavily', 'text', 'hash', 'articles', ${expiry})`,
        [`https://example.com/page-${suffix}-${tag}`],
      );
      await db.client.query(
        `INSERT INTO public.ai_analysis_cache
           (cache_key, agent_type, model, prompt_version, scope_id, result, expires_at)
         VALUES ($1, 'pain_hunter', 'model', 'v1', $2, '{}'::jsonb, ${expiry})`,
        [`ai-${suffix}-${tag}`, chain.researchSessionId],
      );
    }

    const lockKey = `lock-${suffix}`;
    const { rows } = await db.client.query<{ acquired: boolean }>(
      `SELECT public.acquire_cache_lock($1, 'holder-a', 600) AS acquired`,
      [lockKey],
    );
    expect(rows[0]?.acquired).toBe(true);
    return { sessionId: chain.researchSessionId, lockKey };
  }

  async function lockRow(lockKey: string): Promise<unknown> {
    const { rows } = await db.client.query(
      `SELECT lock_owner, expires_at FROM public.cache_locks WHERE cache_key = $1`,
      [lockKey],
    );
    return rows[0];
  }

  async function expectLockHeld(lockKey: string, before: unknown): Promise<void> {
    expect(await lockRow(lockKey)).toEqual(before);
    const { rows } = await db.client.query<{ acquired: boolean }>(
      `SELECT public.acquire_cache_lock($1, 'holder-b', 600) AS acquired`,
      [lockKey],
    );
    expect(rows[0]?.acquired).toBe(false);
  }

  const modes: ReadonlyArray<{
    name: string;
    run: (ctx: { sessionId: string; suffix: string }) => string;
    params: (ctx: { sessionId: string; suffix: string }) => unknown[];
    removed: Array<[table: string, expected: number]>;
  }> = [
    {
      name: "key",
      run: () => `SELECT public.invalidate_cache_by_key('search', $1)`,
      params: ({ suffix }) => [`search-${suffix}-live`],
      removed: [["search_cache", 1]],
    },
    {
      name: "category",
      run: () => `SELECT public.invalidate_cache_by_category('extraction', 'articles')`,
      params: () => [],
      removed: [["extraction_cache", 2]],
    },
    {
      name: "expired",
      run: () => `SELECT public.invalidate_cache_expired('all')`,
      params: () => [],
      removed: [
        ["search_cache", 1],
        ["extraction_cache", 1],
        ["ai_analysis_cache", 1],
      ],
    },
    {
      name: "session_analyses",
      run: () => `SELECT public.invalidate_cache_by_session($1)`,
      params: ({ sessionId }) => [sessionId],
      removed: [["ai_analysis_cache", 2]],
    },
  ];

  for (const mode of modes) {
    it(`mode ${mode.name} deletes cache rows but leaves evidence, Pool_Sources and the active lock untouched`, async () => {
      const { sessionId, lockKey } = await seedScenario();
      const suffix = `ce-${suffixCounter}`;
      const evidenceBefore = await snapshotProtected();
      for (const table of PROTECTED_TABLES) {
        expect(evidenceBefore[table]?.length).toBeGreaterThan(0);
      }
      const lockBefore = await lockRow(lockKey);
      const cacheBefore: Record<string, number> = {};
      for (const [table] of mode.removed) cacheBefore[table] = await count(table);

      await db.client.query(mode.run({ sessionId, suffix }), mode.params({ sessionId, suffix }));

      // The invalidation really ran, so survival is not trivially true.
      for (const [table, expected] of mode.removed) {
        expect((cacheBefore[table] ?? 0) - (await count(table))).toBe(expected);
      }
      expect(await snapshotProtected()).toEqual(evidenceBefore);
      await expectLockHeld(lockKey, lockBefore);
    });
  }

  it("CACHE_MAX_ENTRIES eviction leaves evidence, Pool_Sources and the active lock untouched", async () => {
    const { sessionId, lockKey } = await seedScenario();
    const evidenceBefore = await snapshotProtected();
    const lockBefore = await lockRow(lockKey);

    const searchBefore = await count("search_cache");
    const extractionBefore = await count("extraction_cache");
    const analysisBefore = await count("ai_analysis_cache");
    expect(searchBefore).toBeGreaterThan(1);

    // p_max_entries = 1 forces every other row in each cache table to be evicted.
    await db.client.query(
      `SELECT public.cache_set_search('evict-search', 'q', 'tavily', '{}'::jsonb, 'problems', NULL, 60, 1)`,
    );
    await db.client.query(
      `SELECT public.cache_set_extraction('https://example.com/evict', 'tavily', 'text', 'h',
         NULL, '{}'::jsonb, 'articles', 60, 1)`,
    );
    await db.client.query(
      `SELECT public.cache_set_analysis('evict-ai', 'pain_hunter', 'model', 'v1', 's1', $1,
         '{}'::jsonb, 60, 1)`,
      [sessionId],
    );

    expect(await count("search_cache")).toBe(1);
    expect(await count("extraction_cache")).toBe(1);
    expect(await count("ai_analysis_cache")).toBe(1);
    expect(searchBefore + extractionBefore + analysisBefore).toBeGreaterThan(3);

    expect(await snapshotProtected()).toEqual(evidenceBefore);
    await expectLockHeld(lockKey, lockBefore);
  });
});
