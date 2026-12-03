import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ZodObject, ZodRawShape } from "zod";
import {
  ExtractedContentSchema,
  type ExtractedContent,
} from "../application/ports/extraction-provider.ts";
import {
  IndicatorObservationSchema,
  type IndicatorObservation,
} from "../application/ports/economic-data-provider.ts";
import { SearchResultSchema, type SearchResult } from "../application/ports/search-provider.ts";
import type { ProviderConfiguration } from "../application/provider-settings.ts";
import { createGuardedHttpClient } from "../infra/providers/http-client.ts";
import { SOURCE_CATALOG } from "../infra/providers/source-catalog.ts";
import { makeTavilyExtractionAdapter } from "../infra/providers/tavily-extraction-adapter.ts";
import { makeTavilySearchAdapter } from "../infra/providers/tavily-search-adapter.ts";
import { makeWorldBankAdapter } from "../infra/providers/world-bank-adapter.ts";
import { createFakeHttpClient, type ScriptedStep } from "./fake-http-client.ts";
import { tavilySearchMixedAcceptability } from "./fixtures/tavily-search-mixed-acceptability.ts";
import { tavilySearchSuccess } from "./fixtures/tavily-search-success.ts";

const FIXTURES_DIR = new URL("./fixtures/", import.meta.url);
const NOW = new Date("2025-06-01T12:00:00.000Z");

function jsonFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES_DIR), "utf8"));
}

function guarded(steps: readonly ScriptedStep[]) {
  return createGuardedHttpClient(createFakeHttpClient(steps).client, {
    timeoutMs: 1000,
    maxResponseBytes: 1_000_000,
  });
}

async function searchResults(): Promise<SearchResult[]> {
  const out: SearchResult[] = [];
  const cases: ReadonlyArray<[unknown, "community" | "web"]> = [
    [tavilySearchSuccess, "community"],
    [tavilySearchMixedAcceptability, "community"],
    [tavilySearchMixedAcceptability, "web"],
  ];
  for (const [body, sourceType] of cases) {
    const adapter = makeTavilySearchAdapter(
      { provider: "tavily", apiKey: "test-key", timeoutMs: 1000 },
      guarded([{ json: body }]),
      { clock: { now: () => NOW } },
    );
    out.push(
      ...(await adapter.search({
        query: "late invoices",
        sourceType,
        maxResults: 10,
        searchDepth: "basic",
      })),
    );
  }
  return out;
}

async function extractedContents(): Promise<ExtractedContent[]> {
  const configuration: ProviderConfiguration = {
    llm: { provider: "gemini", apiKey: "unused", model: "m", timeoutMs: 1000 },
    search: { provider: "tavily", apiKey: "test-key", timeoutMs: 1000 },
    extraction: { timeoutMs: 1000, maxContentChars: 1000 },
    economicData: { timeoutMs: 1000 },
    maxResponseBytes: 1_000_000,
    llmMaxInputChars: 1000,
    llmMaxOutputTokens: 100,
  };
  const out: ExtractedContent[] = [];
  // Full text, and a limit small enough to force truncation.
  for (const maxContentChars of [1000, 20]) {
    const adapter = makeTavilyExtractionAdapter(
      { ...configuration, extraction: { timeoutMs: 1000, maxContentChars } },
      guarded([{ json: jsonFixture("tavily-extract-success") }]),
      { now: () => NOW },
    );
    out.push(await adapter.extract({ url: "https://example.com/blog/invoicing-pain" }));
  }
  return out;
}

async function indicatorObservations(): Promise<IndicatorObservation[]> {
  const out: IndicatorObservation[] = [];
  const cases = [
    { fixture: "world-bank-success", indicatorCode: "NY.GDP.PCAP.CD", codes: ["BRA"] },
    { fixture: "world-bank-null-value", indicatorCode: "SL.EMP.SELF.ZS", codes: ["ARG"] },
  ] as const;
  for (const item of cases) {
    const adapter = makeWorldBankAdapter(guarded([{ json: jsonFixture(item.fixture) }]), () => NOW);
    out.push(
      ...(await adapter.getIndicator({
        indicatorCode: item.indicatorCode,
        codes: [...item.codes],
        startYear: 2022,
        endYear: 2024,
      })),
    );
  }
  return out;
}

// Feature: provider-integration, Property 15: Normalized values round-trip through JSON
// **Validates: Requirements 13.4, 13.5**
describe("Property 15: Normalized values round-trip through JSON", () => {
  it("round-trips every SearchResult produced from the fixtures", async () => {
    const results = await searchResults();
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      const parsed = SearchResultSchema.parse(JSON.parse(JSON.stringify(result)));
      expect(parsed).toEqual(result);
    }
  });

  it("round-trips every ExtractedContent produced from the fixtures, truncated or not", async () => {
    const contents = await extractedContents();
    expect(contents.map((c) => c.truncated)).toEqual([false, true]);
    for (const content of contents) {
      const parsed = ExtractedContentSchema.parse(JSON.parse(JSON.stringify(content)));
      expect(parsed).toEqual(content);
    }
  });

  it("round-trips every IndicatorObservation, keeping null values null", async () => {
    const observations = await indicatorObservations();
    expect(observations.some((o) => o.value === null)).toBe(true);
    for (const observation of observations) {
      const parsed = IndicatorObservationSchema.parse(JSON.parse(JSON.stringify(observation)));
      expect(parsed).toEqual(observation);
    }
  });
});

// **Validates: Requirements 15.8**
describe("fixture hygiene", () => {
  const files = readdirSync(FIXTURES_DIR).filter((name) => /\.(json|ts)$/.test(name));
  const MAX_BYTES = 20 * 1024;

  // Hosts allowed in fixtures: the example hosts and the Source_Catalog domains.
  const catalogDomains = Object.values(SOURCE_CATALOG).flatMap((entry) => [...entry.domains]);
  const allowedDomains = ["example.com", "example.org", ...catalogDomains];
  // Deliberately hostile look-alike URLs that the host-matching tests need.
  const ADVERSARIAL_HOSTS = new Set(["evilreddit.com", "reddit.com.evil.io", "evil.io"]);

  function hostAllowed(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return (
      ADVERSARIAL_HOSTS.has(host) ||
      allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))
    );
  }

  it("finds the expected fixture files", () => {
    expect(files.length).toBeGreaterThanOrEqual(18);
  });

  it.each(files)("%s is at most 20 KB", (name) => {
    expect(statSync(new URL(name, FIXTURES_DIR)).size).toBeLessThanOrEqual(MAX_BYTES);
  });

  it.each(files.filter((name) => name.endsWith(".json")))("%s is valid JSON", (name) => {
    expect(() => JSON.parse(readFileSync(new URL(name, FIXTURES_DIR), "utf8"))).not.toThrow();
  });

  it.each(files)("%s has no http URL on a host outside the example and catalog hosts", (name) => {
    const text = readFileSync(new URL(name, FIXTURES_DIR), "utf8");
    const urls = text.match(/https?:\/\/[^\s"'`<>)\\]+/g) ?? [];
    const disallowed = urls.filter((raw) => {
      try {
        return !hostAllowed(new URL(raw).hostname);
      } catch {
        return true;
      }
    });
    expect(disallowed).toEqual([]);
  });

  it("flags a live-looking host (self-check of the hygiene rule)", () => {
    expect(hostAllowed("www.nytimes.com")).toBe(false);
    expect(hostAllowed("www.reddit.com")).toBe(true);
  });
});

// **Validates: Requirements 13.4, 13.5**
describe("normalized value schemas carry no provider-specific fields", () => {
  const PROVIDER_FIELD_NAMES = [
    // Tavily search and extraction
    "raw_content",
    "failed_results",
    "response_time",
    "request_id",
    "published_date",
    "score",
    "content",
    "results",
    "images",
    "favicon",
    // Gemini
    "candidates",
    "usageMetadata",
    "promptFeedback",
    "finishReason",
    "safetyRatings",
    // World Bank
    "countryiso3code",
    "country",
    "indicator",
    "date",
    "obs_status",
    "decimal",
    "lastupdated",
    "sourceid",
    "per_page",
  ];
  const schemas: ReadonlyArray<[string, ZodObject<ZodRawShape>]> = [
    ["SearchResult", SearchResultSchema as unknown as ZodObject<ZodRawShape>],
    ["ExtractedContent", ExtractedContentSchema as unknown as ZodObject<ZodRawShape>],
    ["IndicatorObservation", IndicatorObservationSchema as unknown as ZodObject<ZodRawShape>],
  ];

  it.each(schemas)("%s has no provider or raw response field name", (_name, schema) => {
    const keys = Object.keys(schema.shape);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => PROVIDER_FIELD_NAMES.includes(key))).toEqual([]);
  });

  it("produced values carry no key outside their schema", async () => {
    const allowed = (schema: ZodObject<ZodRawShape>) => new Set(Object.keys(schema.shape));
    for (const r of await searchResults()) {
      for (const key of Object.keys(r)) expect(allowed(schemas[0]![1]).has(key)).toBe(true);
    }
    for (const c of await extractedContents()) {
      for (const key of Object.keys(c)) expect(allowed(schemas[1]![1]).has(key)).toBe(true);
    }
    for (const o of await indicatorObservations()) {
      for (const key of Object.keys(o)) expect(allowed(schemas[2]![1]).has(key)).toBe(true);
    }
  });
});
