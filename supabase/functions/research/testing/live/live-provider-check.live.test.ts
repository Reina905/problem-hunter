import { parseProviderEnv } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { IndicatorObservationSchema } from "../../application/ports/economic-data-provider.ts";
import { ExtractedContentSchema } from "../../application/ports/extraction-provider.ts";
import { SearchResultSchema } from "../../application/ports/search-provider.ts";
import { toProviderConfiguration } from "../../application/provider-settings.ts";
import { makeProviderFactory } from "../../infra/providers/provider-factory.ts";

/**
 * Opt-in Live_Provider_Check. Run only through `pnpm test:providers:live`; the
 * default configuration excludes this directory. It prints no credential value
 * and no response body.
 */

// Defaults mirror .env.example for settings other than the credentials.
const DEFAULT_SETTINGS: Record<string, string> = {
  LLM_PROVIDER: "gemini",
  LLM_MODEL: "gemini-2.5-flash",
  SEARCH_PROVIDER: "tavily",
  LLM_TIMEOUT_MS: "60000",
  SEARCH_TIMEOUT_MS: "15000",
  EXTRACTION_TIMEOUT_MS: "30000",
  ECONOMIC_DATA_TIMEOUT_MS: "10000",
  PROVIDER_MAX_RESPONSE_BYTES: "2000000",
  LLM_MAX_INPUT_CHARS: "200000",
  LLM_MAX_OUTPUT_TOKENS: "8192",
  EXTRACTION_MAX_CONTENT_CHARS: "50000",
};

// The schema requires both credentials. The missing one is a non-secret
// placeholder, and the checks that would use it are skipped.
const UNUSED_CREDENTIAL = "unused-placeholder";

const hasLlmKey = (process.env["LLM_API_KEY"] ?? "").length > 0;
const hasSearchKey = (process.env["SEARCH_API_KEY"] ?? "").length > 0;

function fromEnvOrDefault(name: string): string {
  const value = process.env[name];
  return value !== undefined && value.length > 0 ? value : (DEFAULT_SETTINGS[name] ?? "");
}

const config = toProviderConfiguration(
  parseProviderEnv({
    ...Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((n) => [n, fromEnvOrDefault(n)])),
    LLM_API_KEY: hasLlmKey ? process.env["LLM_API_KEY"] : UNUSED_CREDENTIAL,
    SEARCH_API_KEY: hasSearchKey ? process.env["SEARCH_API_KEY"] : UNUSED_CREDENTIAL,
  }),
);

const factory = makeProviderFactory(config, (url, init) => fetch(url, init));

function skipNotice(check: string, variable: string): void {
  console.log(`[live-provider-check] SKIPPED ${check}: ${variable} is not set`);
}

describe("Live_Provider_Check", () => {
  it.skipIf(!hasLlmKey)("Gemini generate returns a value matching the output schema", async () => {
    const outputSchema = z.object({ answer: z.string().min(1) });
    const response = await factory.llm.generate({
      systemInstruction: 'Reply with a JSON object of the form {"answer": "ok"}.',
      untrustedContent: ["ping"],
      outputSchema,
      temperature: 0,
      maxOutputTokens: 64,
    });
    expect(outputSchema.safeParse(response.value).success).toBe(true);
    expect(response.model.length).toBeGreaterThan(0);
  });
  if (!hasLlmKey) skipNotice("Gemini generate", "LLM_API_KEY");

  it.skipIf(!hasSearchKey)("Tavily search returns normalized results", async () => {
    const results = await factory.search.search({
      query: "project management software reviews",
      sourceType: "web",
      maxResults: 1,
      searchDepth: "basic",
    });
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(SearchResultSchema.safeParse(result).success).toBe(true);
    }
  });
  if (!hasSearchKey) skipNotice("Tavily search", "SEARCH_API_KEY");

  it.skipIf(!hasSearchKey)("Tavily extract returns normalized content", async () => {
    const content = await factory.extraction.extract({ url: "https://example.com" });
    expect(ExtractedContentSchema.safeParse(content).success).toBe(true);
    expect(content.text.length).toBeGreaterThan(0);
  });
  if (!hasSearchKey) skipNotice("Tavily extract", "SEARCH_API_KEY");

  it("World Bank getIndicator returns normalized observations without a credential", async () => {
    const endYear = new Date().getFullYear() - 1;
    const observations = await factory.economicData.getIndicator({
      indicatorCode: "NY.GDP.PCAP.CD",
      codes: ["US"],
      startYear: endYear - 5,
      endYear,
    });
    expect(observations.length).toBeGreaterThan(0);
    for (const observation of observations) {
      expect(IndicatorObservationSchema.safeParse(observation).success).toBe(true);
    }
  });
});
