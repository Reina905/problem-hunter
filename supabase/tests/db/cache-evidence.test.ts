import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  provisionTestDatabase,
  seedCacheRows,
  seedResearchChain,
  type TestDatabase,
} from "./helpers.ts";

const EVIDENCE_TABLES = [
  "sources",
  "evidence_records",
  "claims",
  "pain_point_evidence",
  "opportunity_claims",
  "opportunity_audits",
] as const;

const CACHE_TABLES = [
  "search_cache",
  "extraction_cache",
  "ai_analysis_cache",
  "cache_locks",
] as const;

describe("Property 3: cache deletion preserves evidence", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  async function countRows(table: string): Promise<number> {
    const { rows } = await db.client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${table}`,
    );
    return rows[0]?.n ?? 0;
  }

  async function countAll(tables: readonly string[]): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const table of tables) counts[table] = await countRows(table);
    return counts;
  }

  it("keeps every Evidence_Table row after deleting all Cache_Table rows", async () => {
    // Two chains so counts exceed one row and per-chain data is exercised.
    await seedResearchChain(db.client, "a");
    await seedResearchChain(db.client, "b");
    await seedCacheRows(db.client, "a");
    await seedCacheRows(db.client, "b");

    const cacheBefore = await countAll(CACHE_TABLES);
    for (const table of CACHE_TABLES) expect(cacheBefore[table]).toBeGreaterThan(0);

    const evidenceBefore = await countAll(EVIDENCE_TABLES);
    for (const table of EVIDENCE_TABLES) expect(evidenceBefore[table]).toBeGreaterThan(0);

    for (const table of CACHE_TABLES) {
      await db.client.query(`DELETE FROM public.${table}`);
    }

    const cacheAfter = await countAll(CACHE_TABLES);
    for (const table of CACHE_TABLES) expect(cacheAfter[table]).toBe(0);

    expect(await countAll(EVIDENCE_TABLES)).toEqual(evidenceBefore);
  });
});
