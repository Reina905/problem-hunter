import type { EconomicDataProvider } from "../../application/ports/economic-data-provider.ts";
import type { ExtractionProvider } from "../../application/ports/extraction-provider.ts";
import type { LLMProvider } from "../../application/ports/llm-provider.ts";
import type { SearchProvider } from "../../application/ports/search-provider.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import { makeFallbackLLMProvider, type FallbackEvent } from "./fallback-llm-provider.ts";
import { makeGeminiAdapter } from "./gemini-adapter.ts";
import { makeGroqAdapter } from "./groq-adapter.ts";
import { createGuardedHttpClient, type HttpClient } from "./http-client.ts";
import { makeTavilyExtractionAdapter } from "./tavily-extraction-adapter.ts";
import { makeTavilySearchAdapter } from "./tavily-search-adapter.ts";
import { makeWorldBankAdapter } from "./world-bank-adapter.ts";

export interface ProviderFactoryResult {
  readonly llm: LLMProvider;
  readonly search: SearchProvider;
  readonly extraction: ExtractionProvider;
  readonly economicData: EconomicDataProvider;
}

/**
 * Composes the four Adapters. Each gets its own guarded client so it uses the
 * timeout of its own operation. LLM_PROVIDER and SEARCH_PROVIDER each have a
 * single value today, so there is nothing to branch on; add a switch when a
 * second value exists. When the fallback LLM is configured, the LLM port is Gemini
 * with Groq behind it. Reads no environment variable.
 */
export function makeProviderFactory(
  config: ProviderConfiguration,
  httpClient: HttpClient,
  log: (event: FallbackEvent) => void = () => undefined,
): ProviderFactoryResult {
  const guard = (timeoutMs: number) =>
    createGuardedHttpClient(httpClient, { timeoutMs, maxResponseBytes: config.maxResponseBytes });

  const gemini = makeGeminiAdapter(config, guard(config.llm.timeoutMs));
  return {
    llm:
      config.llmFallback === undefined
        ? gemini
        : makeFallbackLLMProvider(
            gemini,
            makeGroqAdapter(config.llmFallback, guard(config.llm.timeoutMs)),
            log,
          ),
    search: makeTavilySearchAdapter(config.search, guard(config.search.timeoutMs)),
    extraction: makeTavilyExtractionAdapter(config, guard(config.extraction.timeoutMs)),
    economicData: makeWorldBankAdapter(guard(config.economicData.timeoutMs)),
  };
}
