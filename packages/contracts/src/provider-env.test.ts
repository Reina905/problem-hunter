import { describe, expect, it } from "vitest";
import { BackendEnvSchema } from "./env.js";
import { parseProviderEnv } from "./provider-env.js";

const NUMERIC_VARIABLES = [
  "LLM_TIMEOUT_MS",
  "SEARCH_TIMEOUT_MS",
  "EXTRACTION_TIMEOUT_MS",
  "ECONOMIC_DATA_TIMEOUT_MS",
  "PROVIDER_MAX_RESPONSE_BYTES",
  "LLM_MAX_INPUT_CHARS",
  "LLM_MAX_OUTPUT_TOKENS",
  "EXTRACTION_MAX_CONTENT_CHARS",
] as const;

/** Valid input at the reference values. */
const validProviderEnv: Record<string, string> = {
  LLM_PROVIDER: "gemini",
  LLM_API_KEY: "llm-secret-key-A1B2C3",
  LLM_MODEL: "model-name-xyz",
  SEARCH_PROVIDER: "tavily",
  SEARCH_API_KEY: "search-secret-key-D4E5F6",
  LLM_TIMEOUT_MS: "60000",
  SEARCH_TIMEOUT_MS: "15000",
  EXTRACTION_TIMEOUT_MS: "30000",
  ECONOMIC_DATA_TIMEOUT_MS: "10000",
  PROVIDER_MAX_RESPONSE_BYTES: "2000000",
  LLM_MAX_INPUT_CHARS: "200000",
  LLM_MAX_OUTPUT_TOKENS: "8192",
  EXTRACTION_MAX_CONTENT_CHARS: "50000",
};

interface InvalidCase {
  readonly label: string;
  readonly variable: string;
  /** `undefined` means the variable is absent. */
  readonly value: string | undefined;
}

const invalidCases: InvalidCase[] = [];
for (const variable of Object.keys(validProviderEnv)) {
  invalidCases.push({ label: `${variable} missing`, variable, value: undefined });
  invalidCases.push({ label: `${variable} empty`, variable, value: "" });
}
invalidCases.push(
  { label: "LLM_PROVIDER out of set", variable: "LLM_PROVIDER", value: "openai-SENTINEL1" },
  { label: "SEARCH_PROVIDER out of set", variable: "SEARCH_PROVIDER", value: "bing-SENTINEL2" },
);
for (const variable of NUMERIC_VARIABLES) {
  invalidCases.push(
    { label: `${variable} non-integer`, variable, value: "1.5" },
    { label: `${variable} zero`, variable, value: "0" },
    { label: `${variable} negative`, variable, value: "-7" },
    { label: `${variable} unsafe integer`, variable, value: "9007199254740993" },
  );
}

function messageFor(env: Record<string, string | undefined>): string {
  try {
    parseProviderEnv(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected parseProviderEnv to throw");
}

// Feature: provider-integration, Property 1: Provider environment validation rejects every invalid category
// Validates: Requirements 3.3
describe("parseProviderEnv", () => {
  it("parses the reference environment into numbers", () => {
    const parsed = parseProviderEnv(validProviderEnv);
    expect(parsed.LLM_PROVIDER).toBe("gemini");
    expect(parsed.SEARCH_PROVIDER).toBe("tavily");
    expect(parsed.LLM_TIMEOUT_MS).toBe(60000);
    expect(parsed.SEARCH_TIMEOUT_MS).toBe(15000);
    expect(parsed.EXTRACTION_TIMEOUT_MS).toBe(30000);
    expect(parsed.ECONOMIC_DATA_TIMEOUT_MS).toBe(10000);
    expect(parsed.PROVIDER_MAX_RESPONSE_BYTES).toBe(2000000);
    expect(parsed.LLM_MAX_INPUT_CHARS).toBe(200000);
    expect(parsed.LLM_MAX_OUTPUT_TOKENS).toBe(8192);
    expect(parsed.EXTRACTION_MAX_CONTENT_CHARS).toBe(50000);
  });

  it.each(invalidCases)(
    "rejects $label, naming only that variable and no attempted value",
    ({ variable, value }) => {
      const env: Record<string, string | undefined> = { ...validProviderEnv };
      if (value === undefined) delete env[variable];
      else env[variable] = value;

      const message = messageFor(env);
      expect(message).toBe(`Invalid provider environment configuration for: ${variable}`);
      if (value) expect(message).not.toContain(value);
      for (const other of Object.values(validProviderEnv)) {
        expect(message).not.toContain(other);
      }
    },
  );

  it("accepts only gemini for LLM_PROVIDER and only tavily for SEARCH_PROVIDER", () => {
    expect(parseProviderEnv({ ...validProviderEnv, LLM_PROVIDER: "gemini" }).LLM_PROVIDER).toBe(
      "gemini",
    );
    expect(
      parseProviderEnv({ ...validProviderEnv, SEARCH_PROVIDER: "tavily" }).SEARCH_PROVIDER,
    ).toBe("tavily");
    for (const wrong of ["Gemini", "tavily", "openai"]) {
      expect(() => parseProviderEnv({ ...validProviderEnv, LLM_PROVIDER: wrong })).toThrow(
        /LLM_PROVIDER$/,
      );
    }
    for (const wrong of ["Tavily", "gemini", "bing"]) {
      expect(() => parseProviderEnv({ ...validProviderEnv, SEARCH_PROVIDER: wrong })).toThrow(
        /SEARCH_PROVIDER$/,
      );
    }
  });
});

const completeBackendEnv: Record<string, string> = {
  LLM_PROVIDER: "gemini",
  LLM_API_KEY: "llm-key",
  LLM_MODEL: "model-x",
  SEARCH_PROVIDER: "tavily",
  SEARCH_API_KEY: "search-key",
  CACHE_ENABLED: "true",
  SEARCH_CACHE_TTL: "604800",
  EXTRACTION_CACHE_TTL: "1209600",
  AI_CACHE_TTL: "259200",
  CACHE_REFRESH_ENABLED: "false",
  CACHE_MAX_ENTRIES: "10000",
};

interface BackendCase {
  readonly label: string;
  readonly overrides: Record<string, string | undefined>;
  /** Outcome of `BackendEnvSchema.safeParse` before this spec (inline field definitions). */
  readonly expectedSuccess: boolean;
}

const backendCases: BackendCase[] = [
  { label: "unchanged valid input", overrides: {}, expectedSuccess: true },
  {
    label: "boolean 1/0 forms",
    overrides: { CACHE_ENABLED: "1", CACHE_REFRESH_ENABLED: "0" },
    expectedSuccess: true,
  },
  { label: "LLM_PROVIDER missing", overrides: { LLM_PROVIDER: undefined }, expectedSuccess: false },
  {
    label: "LLM_PROVIDER other value",
    overrides: { LLM_PROVIDER: "openai" },
    expectedSuccess: false,
  },
  { label: "LLM_API_KEY empty", overrides: { LLM_API_KEY: "" }, expectedSuccess: false },
  { label: "LLM_MODEL missing", overrides: { LLM_MODEL: undefined }, expectedSuccess: false },
  {
    label: "SEARCH_PROVIDER other value",
    overrides: { SEARCH_PROVIDER: "bing" },
    expectedSuccess: false,
  },
  { label: "SEARCH_API_KEY empty", overrides: { SEARCH_API_KEY: "" }, expectedSuccess: false },
  { label: "CACHE_ENABLED invalid", overrides: { CACHE_ENABLED: "maybe" }, expectedSuccess: false },
  { label: "SEARCH_CACHE_TTL zero", overrides: { SEARCH_CACHE_TTL: "0" }, expectedSuccess: false },
  { label: "AI_CACHE_TTL non-integer", overrides: { AI_CACHE_TTL: "1.5" }, expectedSuccess: false },
  {
    label: "CACHE_MAX_ENTRIES missing",
    overrides: { CACHE_MAX_ENTRIES: undefined },
    expectedSuccess: false,
  },
  // Provider-only variables are not part of BackendEnvSchema; z.object strips unknown keys.
  {
    label: "extra provider variables are ignored",
    overrides: { LLM_TIMEOUT_MS: "not-a-number" },
    expectedSuccess: true,
  },
];

// Feature: provider-integration, Property 2: BackendEnvSchema is unchanged by this spec
// Validates: Requirements 3.4, 15.7
describe("BackendEnvSchema after sharing provider credential fields", () => {
  it.each(backendCases)("$label", ({ overrides, expectedSuccess }) => {
    const env: Record<string, string | undefined> = { ...completeBackendEnv, ...overrides };
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete env[key];
    }
    const result = BackendEnvSchema.safeParse(env);
    expect(result.success).toBe(expectedSuccess);
    if (result.success) {
      expect(result.data).toEqual({
        LLM_PROVIDER: "gemini",
        LLM_API_KEY: "llm-key",
        LLM_MODEL: "model-x",
        SEARCH_PROVIDER: "tavily",
        SEARCH_API_KEY: "search-key",
        CACHE_ENABLED: env.CACHE_ENABLED === "true" || env.CACHE_ENABLED === "1",
        SEARCH_CACHE_TTL: 604800,
        EXTRACTION_CACHE_TTL: 1209600,
        AI_CACHE_TTL: 259200,
        CACHE_REFRESH_ENABLED:
          env.CACHE_REFRESH_ENABLED === "true" || env.CACHE_REFRESH_ENABLED === "1",
        CACHE_MAX_ENTRIES: 10000,
      });
    }
  });
});

describe("parseProviderEnv fallback LLM", () => {
  const fallbackEnv: Record<string, string> = {
    LLM_FALLBACK_PROVIDER: "groq",
    LLM_FALLBACK_API_KEY: "fallback-secret-key-Z9Y8",
    LLM_FALLBACK_MODEL: "openai/gpt-oss-120b",
    LLM_FALLBACK_MAX_INPUT_CHARS: "12000",
    LLM_FALLBACK_MAX_OUTPUT_TOKENS: "2500",
  };
  it("is optional", () => {
    expect(parseProviderEnv(validProviderEnv).LLM_FALLBACK_API_KEY).toBeUndefined();
  });
  it("parses a complete fallback configuration", () => {
    const parsed = parseProviderEnv({ ...validProviderEnv, ...fallbackEnv });
    expect(parsed.LLM_FALLBACK_MAX_INPUT_CHARS).toBe(12000);
    expect(parsed.LLM_FALLBACK_MAX_OUTPUT_TOKENS).toBe(2500);
  });
  it.each(Object.keys(fallbackEnv))("rejects a partial configuration without %s", (name) => {
    const { [name]: _removed, ...rest } = fallbackEnv;
    const env = { ...validProviderEnv, ...rest };
    expect(() => parseProviderEnv(env)).toThrow(name);
  });
  it("never prints the fallback key in an error", () => {
    const env = { ...validProviderEnv, ...fallbackEnv, LLM_FALLBACK_MAX_INPUT_CHARS: "0" };
    expect(() => parseProviderEnv(env)).toThrow("LLM_FALLBACK_MAX_INPUT_CHARS");
    try {
      parseProviderEnv(env);
    } catch (error) {
      expect(String(error)).not.toContain(fallbackEnv.LLM_FALLBACK_API_KEY);
    }
  });
});
