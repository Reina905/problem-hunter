import type { ProviderEnv } from "@problem-hunter/contracts";

/** Plain data parsed once by the composition root; not a port. Credentials stay server-side. */
export interface ProviderConfiguration {
  readonly llm: {
    readonly provider: "gemini";
    readonly apiKey: string;
    readonly model: string;
    readonly timeoutMs: number;
    readonly thinkingLevel?: "minimal" | "low" | "medium" | "high";
  };
  /** Present only when the fallback LLM is configured. Same structure as `llm`, plus its own caps. */
  readonly llmFallback?: {
    readonly provider: "groq";
    readonly apiKey: string;
    readonly model: string;
    readonly maxInputChars: number;
    readonly maxOutputTokens: number;
  };
  readonly search: {
    readonly provider: "tavily";
    readonly apiKey: string;
    readonly timeoutMs: number;
  };
  readonly extraction: {
    readonly timeoutMs: number;
    readonly maxContentChars: number;
  };
  readonly economicData: {
    readonly timeoutMs: number;
  };
  readonly maxResponseBytes: number;
  readonly llmMaxInputChars: number;
  readonly llmMaxOutputTokens: number;
}

/** Maps validated `ProviderEnvSchema` output to camelCase configuration. Holds no fallback values. */
export function toProviderConfiguration(env: ProviderEnv): ProviderConfiguration {
  return {
    llm: {
      provider: env.LLM_PROVIDER,
      apiKey: env.LLM_API_KEY,
      model: env.LLM_MODEL,
      timeoutMs: env.LLM_TIMEOUT_MS,
      ...(env.LLM_THINKING_LEVEL === undefined ? {} : { thinkingLevel: env.LLM_THINKING_LEVEL }),
    },
    ...(env.LLM_FALLBACK_API_KEY !== undefined &&
    env.LLM_FALLBACK_PROVIDER !== undefined &&
    env.LLM_FALLBACK_MODEL !== undefined &&
    env.LLM_FALLBACK_MAX_INPUT_CHARS !== undefined &&
    env.LLM_FALLBACK_MAX_OUTPUT_TOKENS !== undefined
      ? {
          llmFallback: {
            provider: env.LLM_FALLBACK_PROVIDER,
            apiKey: env.LLM_FALLBACK_API_KEY,
            model: env.LLM_FALLBACK_MODEL,
            maxInputChars: env.LLM_FALLBACK_MAX_INPUT_CHARS,
            maxOutputTokens: env.LLM_FALLBACK_MAX_OUTPUT_TOKENS,
          },
        }
      : {}),
    search: {
      provider: env.SEARCH_PROVIDER,
      apiKey: env.SEARCH_API_KEY,
      timeoutMs: env.SEARCH_TIMEOUT_MS,
    },
    extraction: {
      timeoutMs: env.EXTRACTION_TIMEOUT_MS,
      maxContentChars: env.EXTRACTION_MAX_CONTENT_CHARS,
    },
    economicData: {
      timeoutMs: env.ECONOMIC_DATA_TIMEOUT_MS,
    },
    maxResponseBytes: env.PROVIDER_MAX_RESPONSE_BYTES,
    llmMaxInputChars: env.LLM_MAX_INPUT_CHARS,
    llmMaxOutputTokens: env.LLM_MAX_OUTPUT_TOKENS,
  };
}
