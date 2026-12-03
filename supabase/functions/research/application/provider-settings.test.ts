import type { ProviderEnv } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { toProviderConfiguration } from "./provider-settings.ts";

// Distinct values per field so a swapped mapping is detected.
const env: ProviderEnv = {
  LLM_PROVIDER: "gemini",
  LLM_API_KEY: "llm-key",
  LLM_MODEL: "model-x",
  SEARCH_PROVIDER: "tavily",
  SEARCH_API_KEY: "search-key",
  LLM_TIMEOUT_MS: 1111,
  SEARCH_TIMEOUT_MS: 2222,
  EXTRACTION_TIMEOUT_MS: 3333,
  ECONOMIC_DATA_TIMEOUT_MS: 4444,
  PROVIDER_MAX_RESPONSE_BYTES: 5555,
  LLM_MAX_INPUT_CHARS: 6666,
  LLM_MAX_OUTPUT_TOKENS: 7777,
  EXTRACTION_MAX_CONTENT_CHARS: 8888,
} as ProviderEnv;

describe("toProviderConfiguration", () => {
  it("maps each field to its section without transformation", () => {
    expect(toProviderConfiguration(env)).toEqual({
      llm: { provider: "gemini", apiKey: "llm-key", model: "model-x", timeoutMs: 1111 },
      search: { provider: "tavily", apiKey: "search-key", timeoutMs: 2222 },
      extraction: { timeoutMs: 3333, maxContentChars: 8888 },
      economicData: { timeoutMs: 4444 },
      maxResponseBytes: 5555,
      llmMaxInputChars: 6666,
      llmMaxOutputTokens: 7777,
    });
  });

  it("holds no defaults: missing input values stay undefined", () => {
    const partial = { ...env, LLM_TIMEOUT_MS: undefined } as unknown as ProviderEnv;
    expect(toProviderConfiguration(partial).llm.timeoutMs).toBeUndefined();
  });
});
