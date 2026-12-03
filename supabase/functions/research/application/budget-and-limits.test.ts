import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FixedClock } from "../testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../testing/in-memory-cache-provider.ts";
import { InMemoryExtractionProvider } from "../testing/in-memory-extraction-provider.ts";
import { InMemoryLLMProvider } from "../testing/in-memory-llm-provider.ts";
import { InMemoryProgressCounter } from "../testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "../testing/in-memory-progress-reporter.ts";
import { InMemoryResearchPool } from "../testing/in-memory-research-pool.ts";
import { InMemorySearchProvider } from "../testing/in-memory-search-provider.ts";
import { SequentialIdGenerator } from "../testing/sequential-id-generator.ts";
import { BudgetExceededError, makeBudgetEnforcer } from "./budget-enforcer.ts";
import { makeCacheManager } from "./cache/cache-manager.ts";
import { makeConcurrencyLimiter } from "./concurrency-limiter.ts";
import { makeAnalysisFacade } from "./facades/analysis-facade.ts";
import { makeExtractionFacade } from "./facades/extraction-facade.ts";
import { makeSearchFacade } from "./facades/search-facade.ts";
import type { PipelineSettings } from "./pipeline-settings.ts";
import type { SearchProvider, SearchRequest } from "./ports/search-provider.ts";
import type { ScopeLimits } from "./ports/scope-limits-provider.ts";

// The core tsconfig has no DOM/Node lib; the test runtime provides setTimeout.
declare const setTimeout: (callback: () => void, delayMs: number) => unknown;

// Feature: research-pipeline, Property 6 (in-memory counterpart): reservations grant exactly the remaining units
// **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 23.10**

const SESSION = "session-1";
const HASH = "a".repeat(64);

function searchResult(url: string) {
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

function extracted(url: string) {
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

function searchRequest(query: string): SearchRequest {
  return { query, sourceType: "community", maxResults: 10, searchDepth: "basic" };
}

const OutputSchema = z.object({ answer: z.string() }).strict();

function llmRequest(content: string) {
  return {
    systemInstruction: "Summarize.",
    untrustedContent: [content],
    outputSchema: OutputSchema,
  };
}

const DESCRIPTOR = {
  agentType: "pain_hunter",
  promptVersion: "v1",
  outputSchemaVersion: "v1",
} as never;

function setup(limits: Partial<ScopeLimits> = {}, searchOverride?: SearchProvider) {
  const clock = new FixedClock();
  const settings = {
    cache: {
      enabled: true,
      refreshEnabled: false,
      maxEntries: 100,
      aiTtlSeconds: 100,
      categoryTtlSeconds: {
        searchGeneral: 100,
        extractionCommunity: 100,
        extractionArticle: 100,
      },
    },
    lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
  } as unknown as PipelineSettings;
  const cacheManager = makeCacheManager({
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
  const budget = makeBudgetEnforcer(counters);
  const progress = new InMemoryProgressReporter();
  const scopeLimits: ScopeLimits = {
    maxSources: 10,
    maxQueries: 5,
    maxExtractions: 5,
    maxAnalyses: 5,
    maxConcurrency: 2,
    ...limits,
  };
  const searchProvider = new InMemorySearchProvider();
  const extractionProvider = new InMemoryExtractionProvider();
  const llm = new InMemoryLLMProvider();
  const search = makeSearchFacade({
    provider: searchOverride ?? searchProvider,
    cacheManager,
    budget,
    pool,
    progress,
    sessionId: SESSION,
    region: "CL",
    languages: ["es"],
    scopeLimits,
    providerConfigVersion: "v1",
    stage: "pain_discovery",
  });
  const extraction = makeExtractionFacade({
    provider: extractionProvider,
    cacheManager,
    budget,
    pool,
    progress,
    isAcceptableUrl: () => true,
    clock,
    sessionId: SESSION,
    scopeLimits,
    stage: "pain_validation",
  });
  const analyze = makeAnalysisFacade({
    provider: llm,
    cacheManager,
    budget,
    progress,
    sessionId: SESSION,
    scopeLimits,
    model: "in-memory-model",
  });
  return { search, extraction, analyze, searchProvider, extractionProvider, llm, counters, pool };
}

function refusalLimit(result: PromiseSettledResult<unknown>): string | null {
  return result.status === "rejected" && result.reason instanceof BudgetExceededError
    ? result.reason.limitName
    : null;
}

describe("limit refusal", () => {
  it("refuses a search at maxQueries before any provider request", async () => {
    const { search, searchProvider, counters } = setup({ maxQueries: 1 });
    searchProvider.setDefault([searchResult("https://example.com/a")]);
    await search.search(searchRequest("one"));
    await expect(search.search(searchRequest("two"))).rejects.toMatchObject({
      name: "BudgetExceededError",
      limitName: "maxQueries",
    });
    expect(searchProvider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).queriesUsed).toBe(1);
  });

  it("refuses an extraction at maxExtractions before any provider request", async () => {
    const { extraction, extractionProvider, counters } = setup({ maxExtractions: 1 });
    extractionProvider.setDefault(extracted("https://example.com/a"));
    await extraction.extract({ url: "https://example.com/a" });
    await expect(extraction.extract({ url: "https://example.com/b" })).rejects.toMatchObject({
      limitName: "maxExtractions",
    });
    expect(extractionProvider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).extractionsUsed).toBe(1);
  });

  it("refuses an analysis at maxAnalyses before any provider request", async () => {
    const { analyze, llm, counters } = setup({ maxAnalyses: 1 });
    llm.script({ answer: "x" }, { answer: "y" });
    await analyze(llmRequest("first"), DESCRIPTOR);
    await expect(analyze(llmRequest("second"), DESCRIPTOR)).rejects.toMatchObject({
      limitName: "maxAnalyses",
    });
    expect(llm.calls).toHaveLength(1);
    expect(counters.counts(SESSION).analysesUsed).toBe(1);
  });

  it("refuses to pool a new source at maxSources and returns only pooled results", async () => {
    const { search, searchProvider, pool } = setup({ maxSources: 2 });
    searchProvider.setDefault([
      searchResult("https://example.com/a"),
      searchResult("https://example.com/b"),
      searchResult("https://example.com/c"),
    ]);
    const out = await search.search(searchRequest("q"));
    expect(out.map((r) => r.url)).toEqual(["https://example.com/a", "https://example.com/b"]);
    expect(await pool.listSources(SESSION)).toHaveLength(2);
  });
});

describe("exact grants under concurrent reservations", () => {
  it("grants exactly maxQueries of concurrent distinct searches", async () => {
    const { search, searchProvider, counters } = setup({ maxQueries: 3 });
    searchProvider.setDefault([searchResult("https://example.com/a")]);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => search.search(searchRequest(`query ${i}`))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((r) => refusalLimit(r) === "maxQueries")).toHaveLength(7);
    expect(searchProvider.calls).toHaveLength(3);
    expect(counters.counts(SESSION).queriesUsed).toBe(3);
  });

  it("grants exactly maxExtractions of concurrent distinct extractions", async () => {
    const { extraction, extractionProvider, counters } = setup({ maxExtractions: 2 });
    extractionProvider.setDefault(extracted("https://example.com/a"));
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => extraction.extract({ url: `https://example.com/p${i}` })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((r) => refusalLimit(r) === "maxExtractions")).toHaveLength(6);
    expect(extractionProvider.calls).toHaveLength(2);
    expect(counters.counts(SESSION).extractionsUsed).toBe(2);
  });

  it("grants exactly maxAnalyses of concurrent distinct analyses", async () => {
    const { analyze, llm, counters } = setup({ maxAnalyses: 2 });
    llm.script(...Array.from({ length: 8 }, () => ({ answer: "x" })));
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => analyze(llmRequest(`content ${i}`), DESCRIPTOR)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(results.filter((r) => refusalLimit(r) === "maxAnalyses")).toHaveLength(6);
    expect(llm.calls).toHaveLength(2);
    expect(counters.counts(SESSION).analysesUsed).toBe(2);
  });

  it("pools exactly maxSources distinct URLs under concurrent searches", async () => {
    const { search, searchProvider, pool } = setup({ maxSources: 3, maxQueries: 10 });
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => {
        searchProvider.enqueue([searchResult(`https://example.com/u${i}`)]);
        return search.search(searchRequest(`query ${i}`));
      }),
    );
    expect(await pool.listSources(SESSION)).toHaveLength(3);
  });
});

describe("no consumption on cache or pool hits", () => {
  it("spends nothing on a repeated search served from cache", async () => {
    const { search, searchProvider, counters } = setup();
    searchProvider.setDefault([searchResult("https://example.com/a")]);
    await search.search(searchRequest("same"));
    await search.search(searchRequest("same"));
    expect(searchProvider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).queriesUsed).toBe(1);
  });

  it("spends nothing on a repeated analysis served from cache", async () => {
    const { analyze, llm, counters } = setup();
    llm.script({ answer: "x" });
    await analyze(llmRequest("same"), DESCRIPTOR);
    await analyze(llmRequest("same"), DESCRIPTOR);
    expect(llm.calls).toHaveLength(1);
    expect(counters.counts(SESSION).analysesUsed).toBe(1);
  });

  it("spends nothing on an extraction served from cache", async () => {
    const { extraction, extractionProvider, counters } = setup({ maxSources: 1 });
    extractionProvider.setDefault(extracted("https://example.com/a"));
    await extraction.extract({ url: "https://example.com/a" });
    await extraction.extract({ url: "https://example.com/a" });
    expect(extractionProvider.calls).toHaveLength(1);
    expect(counters.counts(SESSION).extractionsUsed).toBe(1);
  });

  it("spends nothing on an extraction served from pooled content, even at a spent budget", async () => {
    const { extraction, extractionProvider, pool, counters } = setup({ maxExtractions: 0 });
    await pool.addSource(
      SESSION,
      {
        canonicalUrl: "https://example.com/a",
        originalUrl: "https://example.com/a",
        sourceType: "web",
        origin: "extraction",
        provider: "tavily",
        discoveredByStage: "pain_validation",
        discoveryQuery: null,
        reusedFromCache: false,
        extractedContent: "pooled text",
        contentHash: HASH,
        contentTruncated: false,
      },
      10,
    );
    const out = await extraction.extract({ url: "https://example.com/a" });
    expect(out.text).toBe("pooled text");
    expect(extractionProvider.calls).toHaveLength(0);
    expect(counters.counts(SESSION).extractionsUsed).toBe(0);
  });
});

describe("failed requests still count", () => {
  it("keeps the query unit spent when the provider fails", async () => {
    const { search, searchProvider, counters } = setup();
    searchProvider.failWith("TIMEOUT");
    await expect(search.search(searchRequest("q"))).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(counters.counts(SESSION).queriesUsed).toBe(1);
  });

  it("keeps the extraction unit spent when the provider fails", async () => {
    const { extraction, extractionProvider, counters } = setup();
    extractionProvider.failWith("UNAVAILABLE");
    await expect(extraction.extract({ url: "https://example.com/a" })).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(counters.counts(SESSION).extractionsUsed).toBe(1);
  });

  it("keeps the analysis unit spent when the output is rejected", async () => {
    const { analyze, llm, counters } = setup();
    llm.script({ wrong: true });
    await expect(analyze(llmRequest("c"), DESCRIPTOR)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(counters.counts(SESSION).analysesUsed).toBe(1);
  });
});

describe("source cap and existing URLs", () => {
  it("never refuses a URL already in the pool at the source cap", async () => {
    const { search, searchProvider, pool } = setup({ maxSources: 1 });
    searchProvider.enqueue([searchResult("https://example.com/a")]);
    searchProvider.enqueue([
      searchResult("https://example.com/a?utm_source=x"),
      searchResult("https://example.com/b"),
    ]);
    await search.search(searchRequest("first"));
    const out = await search.search(searchRequest("second"));
    expect(out.map((r) => r.url)).toEqual(["https://example.com/a?utm_source=x"]);
    expect(await pool.listSources(SESSION)).toHaveLength(1);
  });

  it("attaches content to an existing pooled URL at the source cap", async () => {
    const { search, extraction, searchProvider, extractionProvider, pool } = setup({
      maxSources: 1,
    });
    searchProvider.setDefault([searchResult("https://example.com/a")]);
    extractionProvider.setDefault(extracted("https://example.com/a"));
    await search.search(searchRequest("q"));
    await extraction.extract({ url: "https://example.com/a" });
    const source = await pool.getByCanonicalUrl(SESSION, "https://example.com/a");
    expect(source?.extractedContent).toBe("page text");
  });

  it("returns content for a new URL at the source cap without pooling it", async () => {
    const { search, extraction, searchProvider, extractionProvider, pool } = setup({
      maxSources: 1,
    });
    searchProvider.setDefault([searchResult("https://example.com/a")]);
    extractionProvider.setDefault(extracted("https://example.com/b"));
    await search.search(searchRequest("q"));
    const out = await extraction.extract({ url: "https://example.com/b" });
    expect(out.text).toBe("page text");
    expect(await pool.getByCanonicalUrl(SESSION, "https://example.com/b")).toBeNull();
    expect(await pool.listSources(SESSION)).toHaveLength(1);
  });
});

describe("maxConcurrency bound through the Facades", () => {
  it("never runs more than maxConcurrency facade calls at once and completes them all", async () => {
    const maxConcurrency = 2;
    const inner = new InMemorySearchProvider();
    inner.setDefault([searchResult("https://example.com/a")]);
    let inFlight = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    const gated: SearchProvider = {
      async search(request) {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((resolve) => releases.push(resolve));
        inFlight -= 1;
        return inner.search(request);
      },
    };
    const { search } = setup({ maxConcurrency, maxQueries: 10 }, gated);
    const limiter = makeConcurrencyLimiter(maxConcurrency);
    const runs = Array.from({ length: 6 }, (_, i) =>
      limiter.run(() => search.search(searchRequest(`query ${i}`))),
    );
    let finished = 0;
    while (finished < 6) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(inFlight).toBeLessThanOrEqual(maxConcurrency);
      const batch = releases.splice(0);
      finished += batch.length;
      batch.forEach((release) => release());
    }
    await expect(Promise.all(runs)).resolves.toHaveLength(6);
    expect(peak).toBe(maxConcurrency);
  });

  it("releases the slot when a facade call is refused", async () => {
    const { search } = setup({ maxQueries: 0 });
    const limiter = makeConcurrencyLimiter(1);
    const first = limiter.run(() => search.search(searchRequest("a")));
    const second = limiter.run(() => search.search(searchRequest("b")));
    await expect(first).rejects.toBeInstanceOf(BudgetExceededError);
    await expect(second).rejects.toBeInstanceOf(BudgetExceededError);
  });
});
