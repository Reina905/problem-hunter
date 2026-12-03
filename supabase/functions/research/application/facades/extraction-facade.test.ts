import { describe, expect, it } from "vitest";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../../testing/in-memory-cache-provider.ts";
import { InMemoryExtractionProvider } from "../../testing/in-memory-extraction-provider.ts";
import { InMemoryProgressCounter } from "../../testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "../../testing/in-memory-progress-reporter.ts";
import { InMemoryResearchPool } from "../../testing/in-memory-research-pool.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import { BudgetExceededError, makeBudgetEnforcer } from "../budget-enforcer.ts";
import { type CacheManager, makeCacheManager } from "../cache/cache-manager.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import { makeExtractionFacade } from "./extraction-facade.ts";

// Feature: research-pipeline, Extraction_Facade
// **Validates: Requirements 12.3, 13.9, 13.10, 14.5, 14.6, 17.2, 17.6**
const SESSION = "session-1";
// Stand-in for the infra URL_Guard, which application code receives as a dependency.
const isAcceptableExtractionUrl = (url: string): boolean => !url.includes("127.0.0.1");
const HASH = "a".repeat(64);

function content(url: string) {
  return {
    url,
    host: "example.com",
    text: "page text",
    contentHash: HASH,
    truncated: false,
    provider: "tavily",
    extractedAt: "2025-01-01T00:00:00.000Z",
  };
}

function setup(limits: Partial<ScopeLimits> = {}, sharedCache?: CacheManager) {
  const clock = new FixedClock();
  const settings = {
    cache: {
      enabled: true,
      refreshEnabled: false,
      maxEntries: 100,
      categoryTtlSeconds: { extractionCommunity: 100, extractionArticle: 100 },
    },
    lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
  } as unknown as PipelineSettings;
  const cache = new InMemoryCacheProvider(clock);
  const cacheManager =
    sharedCache ??
    makeCacheManager({
      cache,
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
  const provider = new InMemoryExtractionProvider();
  const facade = makeExtractionFacade({
    provider,
    cacheManager,
    budget: makeBudgetEnforcer(counters),
    pool,
    progress: new InMemoryProgressReporter(),
    isAcceptableUrl: isAcceptableExtractionUrl,
    clock,
    sessionId: SESSION,
    scopeLimits: {
      maxSources: 10,
      maxQueries: 5,
      maxExtractions: 5,
      maxAnalyses: 5,
      maxConcurrency: 2,
      ...limits,
    },
    stage: "pain_validation",
  });
  return { facade, provider, pool, counters, cacheManager };
}

describe("Extraction_Facade", () => {
  it("rejects an unsafe URL with UNSAFE_URL before cache, pool, or budget", async () => {
    const { facade, provider, counters } = setup();
    await expect(facade.extract({ url: "http://127.0.0.1/admin" })).rejects.toMatchObject({
      name: "ProviderError",
      code: "UNSAFE_URL",
    });
    expect(provider.calls).toHaveLength(0);
    expect(counters.counts(SESSION).extractionsUsed).toBe(0);
  });

  it("extracts, attaches content to a pooled source, and spends one unit", async () => {
    const { facade, provider, pool, counters } = setup();
    provider.setDefault(content("https://example.com/post?utm_source=x"));
    const out = await facade.extract({ url: "https://example.com/post?utm_source=x" });
    expect(out.text).toBe("page text");
    const source = await pool.getByCanonicalUrl(SESSION, "https://example.com/post");
    expect(source).toMatchObject({ extractedContent: "page text", contentHash: HASH });
    expect(counters.counts(SESSION).extractionsUsed).toBe(1);
  });

  it("returns pooled content without a cache read, provider call, or budget unit", async () => {
    const { facade, provider, counters } = setup();
    provider.setDefault(content("https://example.com/post"));
    await facade.extract({ url: "https://example.com/post" });
    const again = await facade.extract({ url: "https://example.com/post#frag" });
    expect(again.text).toBe("page text");
    expect(provider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).extractionsUsed).toBe(1);
  });

  it("raises BudgetExceededError and sends no request when the extraction limit is reached", async () => {
    const { facade, provider } = setup({ maxExtractions: 0 });
    provider.setDefault(content("https://example.com/post"));
    await expect(facade.extract({ url: "https://example.com/post" })).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
    expect(provider.calls).toHaveLength(0);
  });

  it("passes Provider_Errors through unchanged without retrying", async () => {
    const { facade, provider, pool } = setup();
    provider.failWith("TIMEOUT");
    await expect(facade.extract({ url: "https://example.com/post" })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    expect(provider.calls).toHaveLength(1);
    expect(await pool.listSources(SESSION)).toHaveLength(0);
  });

  it("serves a cache hit in another session with an equal value, no provider call or budget unit, and marks the source reused", async () => {
    const first = setup();
    first.provider.setDefault(content("https://example.com/post"));
    const original = await first.facade.extract({ url: "https://example.com/post" });
    const second = setup({}, first.cacheManager);
    const hit = await second.facade.extract({ url: "https://example.com/post" });
    expect(hit).toEqual(original);
    expect(second.provider.calls).toHaveLength(0);
    expect(second.counters.counts(SESSION).extractionsUsed).toBe(0);
    const source = await second.pool.getByCanonicalUrl(SESSION, "https://example.com/post");
    expect(source).toMatchObject({
      origin: "extraction",
      reusedFromCache: true,
      discoveredByStage: "pain_validation",
      contentHash: HASH,
    });
  });

  it("rejects a URL the canonicalizer refuses with UNSAFE_URL before cache, pool, or budget", async () => {
    const { facade, provider, pool, counters } = setup();
    provider.setDefault(content("ftp://example.com/file"));
    await expect(facade.extract({ url: "ftp://example.com/file" })).rejects.toMatchObject({
      code: "UNSAFE_URL",
    });
    expect(provider.calls).toHaveLength(0);
    expect(await pool.listSources(SESSION)).toHaveLength(0);
    expect(counters.counts(SESSION).extractionsUsed).toBe(0);
  });
});
