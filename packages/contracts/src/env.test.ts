import { describe, expect, it } from "vitest";
import { parseBackendEnv } from "./env.js";

const validEnv: Record<string, string> = {
  LLM_PROVIDER: "gemini",
  LLM_API_KEY: "llm-secret-key-A1B2C3",
  LLM_MODEL: "model-name-xyz",
  SEARCH_PROVIDER: "tavily",
  SEARCH_API_KEY: "search-secret-key-D4E5F6",
  CACHE_ENABLED: "true",
  SEARCH_CACHE_TTL: "604800",
  EXTRACTION_CACHE_TTL: "604801",
  AI_CACHE_TTL: "259200",
  CACHE_REFRESH_ENABLED: "false",
  CACHE_MAX_ENTRIES: "10000",
};

/** A malformed value for each variable. Empty string is the only malformed string for free-text variables. */
const malformedValues: Record<string, string> = {
  LLM_PROVIDER: "not-a-provider-SENTINEL1",
  LLM_API_KEY: "",
  LLM_MODEL: "",
  SEARCH_PROVIDER: "not-a-search-SENTINEL2",
  SEARCH_API_KEY: "",
  CACHE_ENABLED: "maybe-SENTINEL3",
  SEARCH_CACHE_TTL: "abc-SENTINEL4",
  EXTRACTION_CACHE_TTL: "-5",
  AI_CACHE_TTL: "1.5",
  CACHE_REFRESH_ENABLED: "yes-SENTINEL5",
  CACHE_MAX_ENTRIES: "0",
};

function messageFor(env: Record<string, string | undefined>): string {
  try {
    parseBackendEnv(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected parseBackendEnv to throw");
}

function expectNoValueLeak(message: string, env: Record<string, string | undefined>): void {
  for (const value of Object.values(env)) {
    if (value) expect(message).not.toContain(value);
  }
}

describe("parseBackendEnv", () => {
  it("parses a valid environment", () => {
    const parsed = parseBackendEnv(validEnv);
    expect(parsed.LLM_PROVIDER).toBe("gemini");
    expect(parsed.SEARCH_CACHE_TTL).toBe(604800);
    expect(parsed.CACHE_MAX_ENTRIES).toBe(10000);
  });

  it("parses boolean strings strictly, including 'false'", () => {
    const parsed = parseBackendEnv({
      ...validEnv,
      CACHE_ENABLED: "false",
      CACHE_REFRESH_ENABLED: "true",
    });
    expect(parsed.CACHE_ENABLED).toBe(false);
    expect(parsed.CACHE_REFRESH_ENABLED).toBe(true);
    expect(parseBackendEnv({ ...validEnv, CACHE_ENABLED: "0" }).CACHE_ENABLED).toBe(false);
    expect(parseBackendEnv({ ...validEnv, CACHE_ENABLED: "1" }).CACHE_ENABLED).toBe(true);
  });

  describe.each(Object.keys(validEnv))("%s", (name) => {
    it("names the variable when missing and leaks no value", () => {
      const env: Record<string, string | undefined> = { ...validEnv };
      delete env[name];
      const message = messageFor(env);
      expect(message).toContain(name);
      expectNoValueLeak(message, env);
    });

    it("names the variable when malformed and leaks no value", () => {
      const env = { ...validEnv, [name]: malformedValues[name] as string };
      const message = messageFor(env);
      expect(message).toContain(name);
      expectNoValueLeak(message, env);
    });
  });
});
