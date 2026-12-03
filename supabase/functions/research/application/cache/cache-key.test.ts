import { describe, expect, it } from "vitest";
import type { PipelineSettings } from "../pipeline-settings.ts";
import { CACHE_CATEGORIES, defaultExtractionCategory, ttlSecondsFor } from "./cache-category.ts";
import {
  buildAnalysisCacheKey,
  buildExtractionCacheKey,
  buildSearchCacheKey,
  type AnalysisCacheKeyInput,
  type SearchCacheKeyInput,
} from "./cache-key.ts";

// Feature: research-pipeline, Property 9: Each Cache_Key builder treats every listed parameter as key material
// **Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.16, 23.8**

const searchBase: SearchCacheKeyInput = {
  query: "invoice pain",
  region: "AR",
  languages: ["en", "es"],
  searchDepth: "basic",
  sourceType: "community",
  maxResults: 10,
  countryCode: "AR",
  provider: "tavily",
  providerConfigVersion: "v1",
};

const searchVariants: Readonly<Record<keyof SearchCacheKeyInput, Partial<SearchCacheKeyInput>>> = {
  query: { query: "other query" },
  region: { region: "BR" },
  languages: { languages: ["en"] },
  searchDepth: { searchDepth: "advanced" },
  sourceType: { sourceType: "tech_community" },
  maxResults: { maxResults: 5 },
  countryCode: { countryCode: "BR" },
  provider: { provider: "other" },
  providerConfigVersion: { providerConfigVersion: "v2" },
};

const analysisBase: AnalysisCacheKeyInput = {
  contentHash: "a".repeat(64),
  agentType: "pain_hunter",
  promptVersion: "1",
  model: "gemini-x",
  analysisParameters: { temperature: 0, topK: 3 },
  outputSchemaVersion: "1",
  scopeId: "session-1",
};

const analysisVariants: Readonly<
  Record<keyof AnalysisCacheKeyInput, Partial<AnalysisCacheKeyInput>>
> = {
  contentHash: { contentHash: "b".repeat(64) },
  agentType: { agentType: "market_hunter" },
  promptVersion: { promptVersion: "2" },
  model: { model: "gemini-y" },
  analysisParameters: { analysisParameters: { temperature: 1, topK: 3 } },
  outputSchemaVersion: { outputSchemaVersion: "2" },
  scopeId: { scopeId: "session-2" },
};

describe("buildSearchCacheKey", () => {
  it("changes when any single parameter changes", async () => {
    const base = await buildSearchCacheKey(searchBase);
    for (const [name, change] of Object.entries(searchVariants)) {
      const varied = await buildSearchCacheKey({ ...searchBase, ...change });
      expect(varied, name).not.toBe(base);
    }
  });

  it("differs between a null and a searchable source type, and with/without countryCode", async () => {
    const base = await buildSearchCacheKey(searchBase);
    expect(await buildSearchCacheKey({ ...searchBase, sourceType: null })).not.toBe(base);
    const { countryCode: _omitted, ...withoutCountry } = searchBase;
    expect(await buildSearchCacheKey(withoutCountry)).not.toBe(base);
  });

  it("is stable for identical input, a JSON round-trip, and reordered keys", async () => {
    const base = await buildSearchCacheKey(searchBase);
    expect(await buildSearchCacheKey({ ...searchBase })).toBe(base);
    expect(
      await buildSearchCacheKey(JSON.parse(JSON.stringify(searchBase)) as SearchCacheKeyInput),
    ).toBe(base);
    const reordered = Object.fromEntries(
      Object.entries(searchBase).reverse(),
    ) as unknown as SearchCacheKeyInput;
    expect(await buildSearchCacheKey(reordered)).toBe(base);
  });

  it("normalizes query case, whitespace, and language order", async () => {
    const base = await buildSearchCacheKey(searchBase);
    expect(
      await buildSearchCacheKey({
        ...searchBase,
        query: "  Invoice   PAIN ",
        languages: ["es", "en"],
      }),
    ).toBe(base);
  });
});

describe("buildExtractionCacheKey", () => {
  it("changes when the canonical URL or provider changes", async () => {
    const base = await buildExtractionCacheKey("https://example.com/a", "tavily");
    expect(await buildExtractionCacheKey("https://example.com/b", "tavily")).not.toBe(base);
    expect(await buildExtractionCacheKey("https://example.com/a", "other")).not.toBe(base);
  });

  it("does not accept the content hash as key material (Requirement 15.3)", () => {
    // The builder takes only (canonicalUrl, provider): a content hash cannot influence the key.
    expect(buildExtractionCacheKey.length).toBe(2);
  });

  it("is stable for identical input", async () => {
    expect(await buildExtractionCacheKey("https://example.com/a", "tavily")).toBe(
      await buildExtractionCacheKey("https://example.com/a", "tavily"),
    );
  });
});

describe("buildAnalysisCacheKey", () => {
  it("changes when any single parameter changes", async () => {
    const base = await buildAnalysisCacheKey(analysisBase);
    for (const [name, change] of Object.entries(analysisVariants)) {
      const varied = await buildAnalysisCacheKey({ ...analysisBase, ...change });
      expect(varied, name).not.toBe(base);
    }
  });

  it("yields different keys for two sessions with otherwise identical input", async () => {
    const first = await buildAnalysisCacheKey({ ...analysisBase, scopeId: "session-a" });
    const second = await buildAnalysisCacheKey({ ...analysisBase, scopeId: "session-b" });
    expect(first).not.toBe(second);
  });

  it("is stable for identical input, a JSON round-trip, and reordered nested keys", async () => {
    const base = await buildAnalysisCacheKey(analysisBase);
    expect(
      await buildAnalysisCacheKey(
        JSON.parse(JSON.stringify(analysisBase)) as AnalysisCacheKeyInput,
      ),
    ).toBe(base);
    expect(
      await buildAnalysisCacheKey({
        ...analysisBase,
        analysisParameters: { topK: 3, temperature: 0 },
      }),
    ).toBe(base);
  });
});

describe("ttlSecondsFor", () => {
  const settings = {
    cache: {
      aiTtlSeconds: 10,
      categoryTtlSeconds: {
        searchProblems: 1,
        searchGeneral: 2,
        searchCompetitors: 3,
        searchPricing: 4,
        searchTimeSensitive: 5,
        extractionCommunity: 6,
        extractionArticle: 7,
        extractionDocumentation: 8,
        extractionPricing: 9,
      },
    },
  } as unknown as PipelineSettings;

  it("returns a distinct configured TTL for every category", () => {
    const ttls = CACHE_CATEGORIES.map((category) => ttlSecondsFor(category, settings));
    expect(ttls.every((ttl) => Number.isInteger(ttl) && ttl > 0)).toBe(true);
    expect(new Set(ttls).size).toBe(CACHE_CATEGORIES.length);
  });

  it("maps default extraction categories to community_post or article", () => {
    expect(defaultExtractionCategory("community")).toBe("extraction_community_post");
    expect(defaultExtractionCategory("reviews")).toBe("extraction_article");
  });
});
