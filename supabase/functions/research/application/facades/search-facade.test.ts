import { describe, expect, it } from "vitest";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../../testing/in-memory-cache-provider.ts";
import { InMemoryProgressCounter } from "../../testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "../../testing/in-memory-progress-reporter.ts";
import { InMemoryResearchPool } from "../../testing/in-memory-research-pool.ts";
import { InMemorySearchProvider } from "../../testing/in-memory-search-provider.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import { BudgetExceededError, makeBudgetEnforcer } from "../budget-enforcer.ts";
import { type CacheManager, makeCacheManager } from "../cache/cache-manager.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import { ProviderError } from "../provider-error.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import { makeSearchFacade } from "./search-facade.ts";

// Feature: research-pipeline, Search_Facade
// **Validates: Requirements 12.3, 14.7, 14.8, 17.1, 17.5, 17.6**
const SESSION = "session-1";

function result(url: string) {
  return {
    url,
    host: "example.com",
    title: "t",
    snippet: "s",
    sourceType: "community",
    provider: "tavily",
    retrievedAt: "2025-01-01T00:00:00.000Z",
  };
}

function setup(limits: Partial<ScopeLimits> = {}, sharedCache?: CacheManager) {
  const clock = new FixedClock();
  const settings = {
    cache: {
      enabled: true,
      refreshEnabled: false,
      maxEntries: 100,
      categoryTtlSeconds: { searchGeneral: 100 },
    },
    lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
  } as unknown as PipelineSettings;
  const cacheManager =
    sharedCache ??
    makeCacheManager({
      cache: new InMemoryCacheProvider(clock),
      clock,
      ids: new SequentialIdGenerator(),
      settings,
      sleep: (ms) => {
        clock.advanceMs(ms);
        return Promise.resolve();
      },
      log: () => undefined,
    });
  const counters = new InMemoryProgressCounter();
  counters.createSession(SESSION);
  const pool = new InMemoryResearchPool();
  pool.createSession(SESSION);
  const provider = new InMemorySearchProvider();
  const progress = new InMemoryProgressReporter();
  const facade = makeSearchFacade({
    provider,
    cacheManager,
    budget: makeBudgetEnforcer(counters),
    pool,
    progress,
    sessionId: SESSION,
    region: "CL",
    languages: ["es", "en"],
    scopeLimits: {
      maxSources: 10,
      maxQueries: 5,
      maxExtractions: 5,
      maxAnalyses: 5,
      maxConcurrency: 2,
      ...limits,
    },
    providerConfigVersion: "v1",
    stage: "pain_discovery",
  });
  return { facade, provider, pool, counters, progress, cacheManager };
}

const REQUEST = { query: "bad invoicing", sourceType: "community", maxResults: 10 } as const;

describe("Search_Facade", () => {
  it("pools results with provenance and spends one query unit", async () => {
    const { facade, provider, pool, counters } = setup();
    provider.setDefault([result("https://example.com/a?utm_source=x")]);
    const out = await facade.search({ ...REQUEST, searchDepth: "basic" });
    expect(out).toHaveLength(1);
    const source = await pool.getByCanonicalUrl(SESSION, "https://example.com/a");
    expect(source).toMatchObject({
      origin: "search",
      discoveryQuery: "bad invoicing",
      reusedFromCache: false,
      discoveredByStage: "pain_discovery",
    });
    expect(counters.counts(SESSION).queriesUsed).toBe(1);
  });

  it("serves a repeat from cache without a provider call or budget unit and reports progress", async () => {
    const { facade, provider, counters, progress } = setup();
    provider.setDefault([result("https://example.com/a")]);
    const first = await facade.search({ ...REQUEST, searchDepth: "basic" });
    const second = await facade.search({ ...REQUEST, searchDepth: "basic" });
    expect(second).toEqual(first);
    expect(provider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).queriesUsed).toBe(1);
    expect(progress.counterReports.length).toBeGreaterThanOrEqual(2);
  });

  it("marks sources first added by a cache hit as reused from cache", async () => {
    const first = setup();
    first.provider.setDefault([result("https://example.com/a")]);
    await first.facade.search({ ...REQUEST, searchDepth: "basic" });
    const second = setup({}, first.cacheManager);
    await second.facade.search({ ...REQUEST, searchDepth: "basic" });
    expect(second.provider.calls).toHaveLength(0);
    expect(second.counters.counts(SESSION).queriesUsed).toBe(0);
    const source = await second.pool.getByCanonicalUrl(SESSION, "https://example.com/a");
    expect(source?.reusedFromCache).toBe(true);
  });

  it("returns only results that became Pool_Sources and ignores invalid URLs", async () => {
    const { facade, provider } = setup({ maxSources: 1 });
    provider.setDefault([
      result("https://example.com/a"),
      result("https://example.com/b"),
      result("ftp://example.com/c"),
    ]);
    const out = await facade.search({ ...REQUEST, searchDepth: "basic" });
    expect(out.map((r) => r.url)).toEqual(["https://example.com/a"]);
  });

  it("raises BudgetExceededError and sends no request when the query limit is reached", async () => {
    const { facade, provider } = setup({ maxQueries: 0 });
    provider.setDefault([result("https://example.com/a")]);
    await expect(facade.search({ ...REQUEST, searchDepth: "basic" })).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
    expect(provider.calls).toHaveLength(0);
  });

  it("passes Provider_Errors through unchanged without retrying, still spending the unit", async () => {
    const { facade, provider, counters } = setup();
    provider.failWith("RATE_LIMITED");
    await expect(facade.search({ ...REQUEST, searchDepth: "basic" })).rejects.toMatchObject({
      name: "ProviderError",
      code: "RATE_LIMITED",
    });
    await expect(facade.search({ ...REQUEST, searchDepth: "basic" })).rejects.toBeInstanceOf(
      ProviderError,
    );
    expect(provider.calls).toHaveLength(2);
    expect(counters.counts(SESSION).queriesUsed).toBe(2);
  });

  it("rejects a malformed request before any cache, budget, or provider work", async () => {
    const { facade, provider, counters } = setup();
    await expect(facade.search({ query: "", sourceType: "community" } as never)).rejects.toThrow();
    expect(provider.calls).toHaveLength(0);
    expect(counters.counts(SESSION).queriesUsed).toBe(0);
  });
});
