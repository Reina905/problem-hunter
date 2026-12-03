import { describe, expect, it } from "vitest";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../../testing/in-memory-cache-provider.ts";
import { InMemoryEconomicDataProvider } from "../../testing/in-memory-economic-data-provider.ts";
import { InMemoryProgressReporter } from "../../testing/in-memory-progress-reporter.ts";
import { InMemoryResearchPool } from "../../testing/in-memory-research-pool.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import { makeCacheManager, type CacheManager } from "../cache/cache-manager.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { IndicatorRequest } from "../ports/economic-data-provider.ts";
import { ProviderError } from "../provider-error.ts";
import { makeEconomicDataFacade } from "./economic-data-facade.ts";

// Feature: research-pipeline, Economic_Data_Facade
// **Validates: Requirements 14.4, 14.6, 17.4, 17.5, 17.6, 23.1, 23.8**

const SESSION = "session-1";
const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60;
const REQUEST: IndicatorRequest = {
  indicatorCode: "NY.GDP.PCAP.CD",
  codes: ["CL"],
  startYear: 2020,
  endYear: 2022,
};

function observation(
  year: number,
  sourceUrl = "https://data.worldbank.org/indicator/NY.GDP.PCAP.CD",
) {
  return {
    indicatorCode: "NY.GDP.PCAP.CD",
    indicatorName: "GDP per capita",
    code: "CL",
    name: "Chile",
    year,
    value: 1000 + year,
    sourceType: "official_statistics",
    sourceUrl,
    retrievedAt: "2025-01-01T00:00:00.000Z",
  };
}

function setup(sharedCache?: CacheManager) {
  const clock = new FixedClock();
  const settings = {
    cache: {
      enabled: true,
      refreshEnabled: false,
      maxEntries: 100,
      categoryTtlSeconds: { extractionDocumentation: THIRTY_DAYS_SECONDS },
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
  const pool = new InMemoryResearchPool();
  pool.createSession(SESSION);
  const provider = new InMemoryEconomicDataProvider();
  const progress = new InMemoryProgressReporter();
  const facade = makeEconomicDataFacade({
    provider,
    cacheManager,
    pool,
    progress,
    sessionId: SESSION,
    scopeLimits: {
      maxSources: 10,
      maxQueries: 0,
      maxExtractions: 0,
      maxAnalyses: 0,
      maxConcurrency: 2,
    },
    providerConfigVersion: "v1",
    stage: "audience_research",
  });
  return { facade, provider, pool, progress, cacheManager, clock };
}

describe("Economic_Data_Facade", () => {
  it("pools each observation as an official_statistics source with provenance, consuming no query budget", async () => {
    const { facade, provider, pool } = setup();
    provider.setDefault([
      observation(2020),
      observation(2021, "https://data.worldbank.org/indicator/NY.GDP.PCAP.CD?utm_source=x"),
    ]);
    const out = await facade.getIndicator(REQUEST);
    expect(out).toHaveLength(2);
    const sources = await pool.listSources(SESSION);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      sourceType: "official_statistics",
      origin: "economic_data",
      provider: "world_bank",
      discoveredByStage: "audience_research",
      discoveryQuery: "NY.GDP.PCAP.CD",
      reusedFromCache: false,
      extractedContent: null,
    });
  });

  it("serves a repeat from cache with an equal value and no provider call, and reports progress", async () => {
    const { facade, provider, progress } = setup();
    provider.setDefault([observation(2020)]);
    const first = await facade.getIndicator(REQUEST);
    const second = await facade.getIndicator(REQUEST);
    expect(second).toEqual(first);
    expect(provider.calls).toHaveLength(1);
    expect(progress.counterReports.length).toBe(1);
  });

  it("marks sources first added by a cache hit as reused from cache", async () => {
    const first = setup();
    first.provider.setDefault([observation(2020)]);
    await first.facade.getIndicator(REQUEST);
    const second = setup(first.cacheManager);
    await second.facade.getIndicator(REQUEST);
    expect(second.provider.calls).toHaveLength(0);
    const sources = await second.pool.listSources(SESSION);
    expect(sources[0]?.reusedFromCache).toBe(true);
  });

  it("ignores an observation whose source URL the canonicalizer rejects", async () => {
    const { facade, provider, pool } = setup();
    provider.setDefault([
      observation(2020),
      observation(2021, "ftp://data.worldbank.org/indicator/x"),
    ]);
    const out = await facade.getIndicator(REQUEST);
    expect(out).toHaveLength(2);
    expect(await pool.listSources(SESSION)).toHaveLength(1);
  });

  it("caches observations for 30 days", async () => {
    const { facade, provider, clock } = setup();
    provider.setDefault([observation(2020)]);
    await facade.getIndicator(REQUEST);
    clock.advanceMs((THIRTY_DAYS_SECONDS - 1) * 1000);
    await facade.getIndicator(REQUEST);
    expect(provider.calls).toHaveLength(1);
    clock.advanceMs(2000);
    await facade.getIndicator(REQUEST);
    expect(provider.calls).toHaveLength(2);
  });

  it("passes Provider_Errors through unchanged, caches nothing, and pools nothing", async () => {
    const { facade, provider, pool } = setup();
    provider.failWith("RATE_LIMITED");
    await expect(facade.getIndicator(REQUEST)).rejects.toBeInstanceOf(ProviderError);
    provider.clearFailure().setDefault([observation(2020)]);
    await expect(facade.getIndicator(REQUEST)).resolves.toHaveLength(1);
    expect(provider.calls).toHaveLength(2);
    expect(await pool.listSources(SESSION)).toHaveLength(1);
  });

  it("does not store an empty result", async () => {
    const { facade, provider } = setup();
    provider.setDefault([]);
    await facade.getIndicator(REQUEST);
    await facade.getIndicator(REQUEST);
    expect(provider.calls).toHaveLength(2);
  });
});
