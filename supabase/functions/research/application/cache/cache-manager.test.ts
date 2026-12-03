import { describe, expect, it } from "vitest";
import { FixedClock } from "../../testing/fixed-clock.ts";
import {
  InMemoryCacheProvider,
  type CacheFailureHooks,
} from "../../testing/in-memory-cache-provider.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { CacheCategory } from "./cache-category.ts";
import {
  CacheWaitTimeoutError,
  makeCacheManager,
  type CacheLogEntry,
  type CacheValueSchema,
} from "./cache-manager.ts";

// Feature: research-pipeline, Cache_Manager behavior over InMemoryCacheProvider
// **Validates: Requirements 15.x, 16.x (cache reuse, deduplication, invalidation, degradation)**

const CATEGORY: CacheCategory = "search_general";
const GENERAL_TTL_SECONDS = 100;
const LOCK_TTL_SECONDS = 30;
const POLL_MS = 100;
// Large so polling waiters never time out while a leader is still fetching.
const WAIT_TIMEOUT_MS = 1_000_000_000;

interface SettingsOverrides {
  readonly enabled?: boolean;
  readonly refreshEnabled?: boolean;
  readonly waitTimeoutMs?: number;
}

function makeSettings(overrides: SettingsOverrides = {}): PipelineSettings {
  return {
    cache: {
      enabled: overrides.enabled ?? true,
      refreshEnabled: overrides.refreshEnabled ?? false,
      maxEntries: 1000,
      categoryTtlSeconds: {
        searchProblems: 1,
        searchGeneral: GENERAL_TTL_SECONDS,
        searchCompetitors: 3,
        searchPricing: 4,
        searchTimeSensitive: 5,
        extractionCommunity: 6,
        extractionArticle: 7,
        extractionDocumentation: 8,
        extractionPricing: 9,
      },
    },
    lock: {
      ttlSeconds: LOCK_TTL_SECONDS,
      waitTimeoutMs: overrides.waitTimeoutMs ?? WAIT_TIMEOUT_MS,
      pollIntervalMs: POLL_MS,
    },
  } as unknown as PipelineSettings;
}

function setup(overrides: SettingsOverrides = {}, hooks?: CacheFailureHooks) {
  const clock = new FixedClock();
  const cache = new InMemoryCacheProvider(clock, hooks);
  const logs: CacheLogEntry[] = [];
  const manager = makeCacheManager({
    cache,
    clock,
    ids: new SequentialIdGenerator(),
    settings: makeSettings(overrides),
    // Advances the controllable clock and yields microtask turns so other requests progress.
    sleep: async (ms) => {
      clock.advanceMs(ms);
      await tick();
    },
    log: (entry) => logs.push(entry),
  });
  return { clock, cache, manager, logs };
}

function counting<T>(value: T): { fetcher: () => Promise<T>; calls: () => number } {
  let calls = 0;
  return {
    fetcher: () => {
      calls += 1;
      return Promise.resolve(value);
    },
    calls: () => calls,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Yields several microtask turns (no timers, so it type-checks without DOM or Node types). */
async function tick(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("getOrCompute: hit, miss, TTL, statistics", () => {
  it("misses then hits, calling the fetcher once and counting the hit", async () => {
    const { manager, cache } = setup();
    const source = counting({ n: 1 });

    const first = await manager.getOrCompute("search", "k1", CATEGORY, {}, source.fetcher);
    const second = await manager.getOrCompute("search", "k1", CATEGORY, {}, source.fetcher);

    expect(first).toEqual({ value: { n: 1 }, servedFromCache: false });
    expect(second).toEqual({ value: { n: 1 }, servedFromCache: true });
    expect(source.calls()).toBe(1);

    const stats = await cache.getStats();
    expect(stats.search.totalHitCount).toBe(1);
    const [metric] = await cache.getDailyMetrics(
      new Date("2025-01-01T00:00:00Z"),
      new Date("2025-01-01T00:00:00Z"),
    );
    expect(metric).toMatchObject({ kind: "search", hits: 1, misses: 1, stores: 1 });
  });

  it("increments the hit count on every reuse", async () => {
    const { manager, cache } = setup();
    const source = counting("v");
    for (let i = 0; i < 4; i += 1) {
      await manager.getOrCompute("extraction", "k", CATEGORY, {}, source.fetcher);
    }
    expect((await cache.getStats()).extraction.totalHitCount).toBe(3);
  });

  it("treats an entry past its category TTL as a miss and refetches", async () => {
    const { manager, clock } = setup();
    const source = counting("v");
    await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    clock.advanceSeconds(GENERAL_TTL_SECONDS - 1);
    const stillFresh = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(stillFresh.servedFromCache).toBe(true);

    clock.advanceSeconds(2);
    const expired = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(expired.servedFromCache).toBe(false);
    expect(source.calls()).toBe(2);
  });
});

describe("manual invalidation", () => {
  async function refetchesAfter(
    kind: "search" | "ai_analysis",
    invalidate: (cache: InMemoryCacheProvider, clock: FixedClock) => Promise<void>,
    prepare?: (cache: InMemoryCacheProvider) => void,
  ): Promise<boolean> {
    const { manager, cache, clock } = setup();
    const source = counting("v");
    await manager.getOrCompute(kind, "k", CATEGORY, {}, source.fetcher);
    prepare?.(cache);
    await invalidate(cache, clock);
    const after = await manager.getOrCompute(kind, "k", CATEGORY, {}, source.fetcher);
    return !after.servedFromCache && source.calls() === 2;
  }

  it("mode key removes only the named entry", async () => {
    const { manager, cache } = setup();
    const source = counting("v");
    await manager.getOrCompute("search", "a", CATEGORY, {}, source.fetcher);
    await manager.getOrCompute("search", "b", CATEGORY, {}, source.fetcher);
    await cache.invalidate({ mode: "key", kind: "search", cacheKey: "a" });

    expect(
      (await manager.getOrCompute("search", "b", CATEGORY, {}, source.fetcher)).servedFromCache,
    ).toBe(true);
    expect(
      (await manager.getOrCompute("search", "a", CATEGORY, {}, source.fetcher)).servedFromCache,
    ).toBe(false);
  });

  it("mode category forces a refetch", async () => {
    expect(
      await refetchesAfter("search", async (cache) => {
        await cache.invalidate({ mode: "category", kind: "search", category: CATEGORY });
      }),
    ).toBe(true);
  });

  it("mode expired removes expired rows only", async () => {
    const { manager, cache, clock } = setup();
    const source = counting("v");
    await manager.getOrCompute("search", "old", CATEGORY, {}, source.fetcher);
    clock.advanceSeconds(GENERAL_TTL_SECONDS + 1);
    await manager.getOrCompute("search", "new", CATEGORY, {}, source.fetcher);
    const counts = await cache.invalidate({ mode: "expired", kind: "all" });
    expect(counts.search).toBe(1);
    expect((await cache.getStats()).search.entryCount).toBe(1);
  });

  it("mode session_analyses removes tagged analyses", async () => {
    expect(
      await refetchesAfter(
        "ai_analysis",
        async (cache) => {
          await cache.invalidate({ mode: "session_analyses", scopeId: "session-1" });
        },
        (cache) => cache.tagAnalysisScope("k", "session-1"),
      ),
    ).toBe(true);
  });
});

describe("provenance", () => {
  it("stores the provenance so session_analyses invalidation finds the entry", async () => {
    const { manager, cache } = setup();
    const source = counting("v");
    const options = { provenance: { scopeId: "session-1" } };
    await manager.getOrCompute("ai_analysis", "k", CATEGORY, options, source.fetcher);
    const counts = await cache.invalidate({ mode: "session_analyses", scopeId: "session-1" });
    expect(counts.ai_analysis).toBe(1);
  });
});
describe("what is stored", () => {
  it("does not store a fetcher failure and propagates it", async () => {
    const { manager, cache } = setup();
    await expect(
      manager.getOrCompute("search", "k", CATEGORY, {}, () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect((await cache.getStats()).search.entryCount).toBe(0);
  });

  it("returns but does not store an incomplete value", async () => {
    const { manager, cache } = setup();
    const source = counting({ complete: false });
    const options = { isComplete: (v: { complete: boolean }) => v.complete };
    const first = await manager.getOrCompute("search", "k", CATEGORY, options, source.fetcher);
    const second = await manager.getOrCompute("search", "k", CATEGORY, options, source.fetcher);
    expect(first.value).toEqual({ complete: false });
    expect(second.servedFromCache).toBe(false);
    expect(source.calls()).toBe(2);
    expect((await cache.getStats()).search.entryCount).toBe(0);
  });

  it("treats a cached value failing the schema as a miss and replaces it", async () => {
    const { manager, cache, logs } = setup();
    const schema: CacheValueSchema<{ n: number }> = {
      safeParse: (value) =>
        typeof value === "object" &&
        value !== null &&
        typeof (value as { n?: unknown }).n === "number"
          ? { success: true, data: value as { n: number } }
          : { success: false },
    };
    await cache.set("search", "k", { legacy: "shape" }, CATEGORY, 1000);
    const source = counting({ n: 7 });

    const result = await manager.getOrCompute("search", "k", CATEGORY, { schema }, source.fetcher);
    expect(result).toEqual({ value: { n: 7 }, servedFromCache: false });
    expect(logs.some((l) => l.event === "cache_stale_shape")).toBe(true);

    const again = await manager.getOrCompute("search", "k", CATEGORY, { schema }, source.fetcher);
    expect(again.servedFromCache).toBe(true);
    expect(source.calls()).toBe(1);
  });
});

describe("configuration flags", () => {
  it("CACHE_ENABLED=false always fetches and never stores or locks", async () => {
    const { manager, cache } = setup({ enabled: false });
    const source = counting("v");
    await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    const second = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(second.servedFromCache).toBe(false);
    expect(source.calls()).toBe(2);
    expect((await cache.getStats()).search.entryCount).toBe(0);
    expect(cache.lockHolder("k")).toBeNull();
  });

  it("refresh=true with CACHE_REFRESH_ENABLED=true bypasses the cache and overwrites it", async () => {
    const { manager } = setup({ refreshEnabled: true });
    let version = 0;
    const fetcher = (): Promise<number> => Promise.resolve(++version);
    await manager.getOrCompute("search", "k", CATEGORY, {}, fetcher);
    const refreshed = await manager.getOrCompute(
      "search",
      "k",
      CATEGORY,
      { refresh: true },
      fetcher,
    );
    expect(refreshed).toEqual({ value: 2, servedFromCache: false });
    const next = await manager.getOrCompute("search", "k", CATEGORY, {}, fetcher);
    expect(next).toEqual({ value: 2, servedFromCache: true });
  });

  it("refresh=true with CACHE_REFRESH_ENABLED=false is ignored", async () => {
    const { manager } = setup({ refreshEnabled: false });
    const source = counting("v");
    await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    const result = await manager.getOrCompute(
      "search",
      "k",
      CATEGORY,
      { refresh: true },
      source.fetcher,
    );
    expect(result.servedFromCache).toBe(true);
    expect(source.calls()).toBe(1);
  });
});

describe("storage errors", () => {
  it("treats a failing read as a miss and still fetches and logs", async () => {
    const { manager, logs } = setup(
      {},
      {
        before: (operation) => {
          if (operation === "get") throw new Error("db down");
        },
        after: () => {},
      },
    );
    const source = counting("v");
    const result = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(result).toEqual({ value: "v", servedFromCache: false });
    expect(logs.some((l) => l.event === "cache_storage_error" && l.operation === "get")).toBe(true);
  });

  it("returns the fetched value when the write fails", async () => {
    const { manager, logs, cache } = setup(
      {},
      {
        before: (operation) => {
          if (operation === "set") throw new Error("write failed");
        },
        after: () => {},
      },
    );
    const result = await manager.getOrCompute("search", "k", CATEGORY, {}, () =>
      Promise.resolve("v"),
    );
    expect(result.value).toBe("v");
    expect(logs.some((l) => l.operation === "set")).toBe(true);
    expect(cache.lockHolder("k")).toBeNull();
  });

  it("falls back to an unlocked fetch when locking is unavailable", async () => {
    const { manager } = setup(
      {},
      {
        before: (operation) => {
          if (operation === "acquireLock") throw new Error("lock unavailable");
        },
        after: () => {},
      },
    );
    const source = counting("v");
    const result = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(result.servedFromCache).toBe(false);
    expect(source.calls()).toBe(1);
  });
});

describe("request deduplication", () => {
  it("runs the fetcher once for N concurrent identical requests and serves every waiter", async () => {
    const { manager } = setup();
    const gate = deferred<string>();
    let calls = 0;
    const fetcher = (): Promise<string> => {
      calls += 1;
      return gate.promise;
    };

    const requests = Array.from({ length: 8 }, () =>
      manager.getOrCompute("search", "k", CATEGORY, {}, fetcher),
    );
    // Let the waiters poll a few times while the leader is still fetching.
    for (let i = 0; i < 5; i += 1) await tick();
    expect(calls).toBe(1);
    gate.resolve("shared");

    const results = await Promise.all(requests);
    expect(calls).toBe(1);
    expect(results.every((r) => r.value === "shared")).toBe(true);
    expect(results.filter((r) => !r.servedFromCache)).toHaveLength(1);
    expect(results.filter((r) => r.servedFromCache)).toHaveLength(7);
  });

  it("releases the lock after a fetcher failure so the next request can proceed", async () => {
    const { manager, cache } = setup();
    await expect(
      manager.getOrCompute("search", "k", CATEGORY, {}, () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(cache.lockHolder("k")).toBeNull();

    const retry = await manager.getOrCompute("search", "k", CATEGORY, {}, () =>
      Promise.resolve("ok"),
    );
    expect(retry).toEqual({ value: "ok", servedFromCache: false });
  });

  it("recovers an expired lock left by a crashed holder", async () => {
    const { manager, cache, clock } = setup();
    expect(await cache.acquireLock("k", "crashed-owner", LOCK_TTL_SECONDS)).toBe(true);
    clock.advanceSeconds(LOCK_TTL_SECONDS + 1);

    const source = counting("v");
    const result = await manager.getOrCompute("search", "k", CATEGORY, {}, source.fetcher);
    expect(result).toEqual({ value: "v", servedFromCache: false });
    expect(source.calls()).toBe(1);
  });

  it("throws CacheWaitTimeoutError without calling the fetcher when the lock stays held", async () => {
    const { manager, cache } = setup({ waitTimeoutMs: 1000 });
    // The holder's lock outlives the wait timeout.
    await cache.acquireLock("k", "other-owner", 3600);
    const source = counting("v");

    const error: unknown = await manager
      .getOrCompute("search", "k", CATEGORY, {}, source.fetcher)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CacheWaitTimeoutError);
    expect((error as CacheWaitTimeoutError).cacheKey).toBe("k");
    expect(source.calls()).toBe(0);
    expect(cache.lockHolder("k")).toBe("other-owner");
  });

  it("leaves one consistent entry when concurrent writers refresh the same key", async () => {
    const { manager, cache } = setup({ refreshEnabled: true });
    let version = 0;
    const fetcher = async (): Promise<number> => {
      const mine = ++version;
      await tick();
      return mine;
    };

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        manager.getOrCompute("search", "k", CATEGORY, { refresh: true }, fetcher),
      ),
    );
    // Writers are serialized by the lock: each got its own value, and the last write wins.
    expect(new Set(results.map((r) => r.value)).size).toBe(6);
    expect((await cache.getStats()).search.entryCount).toBe(1);
    expect(cache.lockHolder("k")).toBeNull();

    const final = await manager.getOrCompute("search", "k", CATEGORY, {}, fetcher);
    expect(final).toEqual({ value: 6, servedFromCache: true });
  });
});
