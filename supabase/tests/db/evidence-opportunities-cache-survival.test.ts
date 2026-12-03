import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { provisionTestDatabase, seedResearchChain, type TestDatabase } from "./helpers.ts";

/** Pool_Sources (`sources`), Evidence_Records, and Claims: rows no cache invalidation may touch. */
const PROTECTED_TABLES = ["sources", "evidence_records", "claims"] as const;

const CACHE_TABLES = [
  "search_cache",
  "extraction_cache",
  "ai_analysis_cache",
  "cache_locks",
] as const;

interface Scenario {
  readonly sessionId: string;
  readonly suffix: string;
}

interface Mode {
  readonly name: "key" | "category" | "expired" | "session_analyses";
  readonly sql: string;
  readonly params: (scenario: Scenario) => unknown[];
  readonly removed: ReadonlyArray<readonly [table: string, expected: number]>;
}

const MODES: readonly Mode[] = [
  {
    name: "key",
    sql: `SELECT public.invalidate_cache_by_key('search', $1)`,
    params: ({ suffix }) => [`search-${suffix}-live`],
    removed: [["search_cache", 1]],
  },
  {
    name: "category",
    sql: `SELECT public.invalidate_cache_by_category('extraction', 'articles')`,
    params: () => [],
    removed: [["extraction_cache", 2]],
  },
  {
    name: "expired",
    sql: `SELECT public.invalidate_cache_expired('all')`,
    params: () => [],
    removed: [
      ["search_cache", 1],
      ["extraction_cache", 1],
      ["ai_analysis_cache", 1],
    ],
  },
  {
    name: "session_analyses",
    sql: `SELECT public.invalidate_cache_by_session($1)`,
    params: ({ sessionId }) => [sessionId],
    removed: [["ai_analysis_cache", 2]],
  },
];

describe("evidence-and-opportunities: Pool_Sources, Evidence_Records and Claims survive cache invalidation", () => {
  let db: TestDatabase;
  let suffixCounter = 0;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  /** Full row contents, so an in-place modification is detected as well as a deletion. */
  async function snapshotProtected(): Promise<Record<string, unknown[]>> {
    const snapshot: Record<string, unknown[]> = {};
    for (const table of PROTECTED_TABLES) {
      // Table names come from the constant list above, never from input.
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

  async function seedScenario(): Promise<Scenario> {
    const suffix = `cs-${++suffixCounter}`;
    for (const table of CACHE_TABLES) {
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

    for (const [tag, expiry] of [
      ["live", "now() + interval '1 day'"],
      ["dead", "now() - interval '1 hour'"],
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
    return { sessionId: chain.researchSessionId, suffix };
  }

  for (const mode of MODES) {
    it(`mode ${mode.name} removes cache rows and leaves every Pool_Source, Evidence_Record and Claim intact`, async () => {
      const scenario = await seedScenario();
      const before = await snapshotProtected();
      for (const table of PROTECTED_TABLES) {
        expect(before[table]?.length, table).toBeGreaterThan(0);
      }
      // Pool_Sources beyond the seeded one are present.
      expect(before["sources"]?.length).toBeGreaterThanOrEqual(4);

      const cacheBefore: Record<string, number> = {};
      for (const [table] of mode.removed) cacheBefore[table] = await count(table);

      await db.client.query(mode.sql, mode.params(scenario));

      // The invalidation ran, so survival is not trivially true.
      for (const [table, expected] of mode.removed) {
        expect((cacheBefore[table] ?? 0) - (await count(table)), table).toBe(expected);
      }
      expect(await snapshotProtected()).toEqual(before);
    });
  }

  it("has no foreign key from any cache table to a table of this spec or to sources", async () => {
    const { rows } = await db.client.query<{ child: string; parent: string }>(
      `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
         FROM pg_constraint c
        WHERE c.contype = 'f'
          AND c.conrelid = ANY (ARRAY[
            'public.search_cache'::regclass,
            'public.extraction_cache'::regclass,
            'public.ai_analysis_cache'::regclass,
            'public.cache_locks'::regclass
          ])`,
    );
    const forbidden = new Set([
      "sources",
      "evidence_records",
      "claims",
      "claim_evidence",
      "pain_points",
      "pain_point_claims",
      "pain_point_evidence",
      "competitors",
      "competitor_pain_points",
      "competitor_claims",
      "market_gaps",
      "market_gap_claims",
      "market_analyses",
      "business_opportunities",
      "opportunity_market_gaps",
      "opportunity_competitors",
      "opportunity_claims",
      "opportunity_scores",
      "opportunity_audits",
      "audience_profiles",
      "research_limitations",
      "stage_checkpoints",
    ]);
    const offending = rows.filter((r) => forbidden.has(r.parent.replace(/^public\./, "")));
    expect(offending).toEqual([]);
  });
});
