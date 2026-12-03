import { describe, expect, it } from "vitest";
import { DatabaseError, type RpcClient } from "./supabase-client.ts";
import { SupabaseCacheProvider } from "./supabase-cache-provider.ts";

interface Call {
  name: string;
  args: Record<string, unknown>;
}

function fake(responses: Record<string, unknown> = {}, error?: { code?: string }) {
  const calls: Call[] = [];
  const client: RpcClient = {
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: responses[name] ?? null,
        error: error ?? null,
      });
    },
  };
  return { calls, provider: new SupabaseCacheProvider(client, { maxEntries: 500 }) };
}

const EXPIRES = "2026-12-04T10:00:00.000Z";

describe("SupabaseCacheProvider get/set dispatch", () => {
  it("dispatches search get and set to the search functions", async () => {
    const { calls, provider } = fake({
      cache_get_search: [{ response: [1], category: "general", expires_at: EXPIRES }],
    });
    const entry = await provider.get("search", "k");
    expect(entry).toEqual({ value: [1], category: "general", expiresAt: new Date(EXPIRES) });
    await provider.set("search", "k", [1], "general", 60);
    expect(calls.map((c) => c.name)).toEqual(["cache_get_search", "cache_set_search"]);
    expect(calls[1]?.args).toMatchObject({
      p_cache_key: "k",
      p_ttl_seconds: 60,
      p_max_entries: 500,
    });
  });

  it("round-trips an extraction value through extracted_content", async () => {
    const value = { url: "https://a.example/x", contentHash: "a".repeat(64), text: "t" };
    const { calls, provider } = fake({
      cache_get_extraction: [
        { extracted_content: JSON.stringify(value), category: "article", expires_at: EXPIRES },
      ],
    });
    await provider.set("extraction", "k", value, "article", 60);
    expect(calls[0]?.name).toBe("cache_set_extraction");
    expect(calls[0]?.args).toMatchObject({
      p_content_hash: "a".repeat(64),
      p_original_url: value.url,
    });
    expect((await provider.get("extraction", "k"))?.value).toEqual(value);
  });

  it("uses the agent type as analysis category and the response model", async () => {
    const { calls, provider } = fake();
    await provider.set("ai_analysis", "k", { model: "m1", value: 1 }, "pain_hunter", 60);
    expect(calls[0]).toMatchObject({
      name: "cache_set_analysis",
      args: { p_agent_type: "pain_hunter", p_model: "m1" },
    });
  });

  it("writes the session scope and prompt metadata of an analysis from provenance", async () => {
    const { calls, provider } = fake();
    await provider.set("ai_analysis", "k", { model: "m1", value: 1 }, "ai_analysis", 60, {
      scopeId: "00000000-0000-4000-8000-000000000001",
      agentType: "pain_hunter",
      model: "m2",
      promptVersion: "p3",
      outputSchemaVersion: "o4",
    });
    expect(calls[0]).toMatchObject({
      name: "cache_set_analysis",
      args: {
        p_agent_type: "pain_hunter",
        p_model: "m2",
        p_prompt_version: "p3",
        p_output_schema_version: "o4",
        p_scope_id: "00000000-0000-4000-8000-000000000001",
      },
    });
  });
  it("returns null on an empty result", async () => {
    const { provider } = fake({ cache_get_analysis: [] });
    expect(await provider.get("ai_analysis", "k")).toBeNull();
  });
});

describe("SupabaseCacheProvider locks, metrics, invalidation", () => {
  it("returns the lock result and rejects a non-boolean", async () => {
    expect(await fake({ acquire_cache_lock: true }).provider.acquireLock("k", "o", 5)).toBe(true);
    expect(await fake({ acquire_cache_lock: false }).provider.acquireLock("k", "o", 5)).toBe(false);
    await expect(
      fake({ acquire_cache_lock: "yes" }).provider.acquireLock("k", "o", 5),
    ).rejects.toBeInstanceOf(DatabaseError);
  });

  it("calls release and metric functions", async () => {
    const { calls, provider } = fake();
    await provider.releaseLock("k", "o");
    await provider.recordMetric("search", "hit");
    expect(calls).toEqual([
      { name: "release_cache_lock", args: { p_cache_key: "k", p_lock_owner: "o" } },
      { name: "record_cache_metric", args: { p_kind: "search", p_event: "hit" } },
    ]);
  });

  it("maps each invalidation mode to its function", async () => {
    const counts = { search: 1, extraction: 0, ai_analysis: 2 };
    const { calls, provider } = fake({
      invalidate_cache_by_key: counts,
      invalidate_cache_by_category: counts,
      invalidate_cache_expired: counts,
      invalidate_cache_by_session: counts,
    });
    await provider.invalidate({ mode: "key", kind: "search", cacheKey: "k" });
    await provider.invalidate({ mode: "category", kind: "extraction", category: "c" });
    await provider.invalidate({ mode: "expired", kind: "all" });
    expect(await provider.invalidate({ mode: "session_analyses", scopeId: "s" })).toEqual(counts);
    expect(calls.map((c) => c.name)).toEqual([
      "invalidate_cache_by_key",
      "invalidate_cache_by_category",
      "invalidate_cache_expired",
      "invalidate_cache_by_session",
    ]);
  });
});

describe("SupabaseCacheProvider stats and errors", () => {
  it("fills missing kinds with zeros", async () => {
    const { provider } = fake({
      cache_stats: [{ kind: "search", entry_count: 3, expired_count: 1, total_hit_count: 7 }],
    });
    const stats = await provider.getStats();
    expect(stats.search).toEqual({ entryCount: 3, expiredCount: 1, totalHitCount: 7 });
    expect(stats.ai_analysis).toEqual({ entryCount: 0, expiredCount: 0, totalHitCount: 0 });
  });

  it("maps daily metrics and rejects ranges over 90 days", async () => {
    const { provider } = fake({
      cache_daily_metrics: [{ day: "2026-12-01", kind: "search", hits: 2, misses: 1, stores: 1 }],
    });
    expect(await provider.getDailyMetrics(new Date("2026-12-01"), new Date("2026-12-02"))).toEqual([
      { day: "2026-12-01", kind: "search", hits: 2, misses: 1, stores: 1 },
    ]);
    await expect(
      provider.getDailyMetrics(new Date("2026-01-01"), new Date("2026-12-01")),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("normalizes storage failures without driver text", async () => {
    const { provider } = fake({}, { code: "XX000", message: "secret SQL" } as never);
    const error = await provider.get("search", "k").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).toBe("Database operation failed: cache_get_search (XX000)");
  });

  it("rejects a malformed row without echoing it", async () => {
    const { provider } = fake({
      cache_get_search: [{ response: 1, category: "c", expires_at: "secret-x" }],
    });
    const error = await provider.get("search", "k").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("secret-x");
  });
});
