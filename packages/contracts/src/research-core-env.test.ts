import { describe, expect, it } from "vitest";
import { BackendEnvSchema, parseBackendEnv } from "./env.js";
import { parseResearchCoreEnv } from "./research-core-env.js";

const validEnv: Record<string, string> = {
  ANONYMOUS_SESSION_TTL_SECONDS: "86400",
  SCOPE_STANDARD_MAX_SOURCES: "40",
  SCOPE_STANDARD_MAX_QUERIES: "36",
  SCOPE_STANDARD_MAX_EXTRACTIONS: "20",
  SCOPE_STANDARD_MAX_ANALYSES: "24",
  SCOPE_STANDARD_MAX_CONCURRENCY: "3",
  ANONYMOUS_MAX_ACTIVE_SESSIONS: "1",
  USER_MAX_ACTIVE_SESSIONS: "3",
};

const variableNames = Object.keys(validEnv);

/** Invalid values; each embeds a unique marker so a leak into the error is detectable. */
const invalidCases: ReadonlyArray<{ label: string; value: string | undefined }> = [
  { label: "zero", value: "0" },
  { label: "negative", value: "-7731" },
  { label: "non-integer", value: "12.5" },
  { label: "non-numeric", value: "abc-SENTINEL" },
  { label: "unsafe integer", value: "9007199254740993" },
];

function errorMessageFor(raw: Record<string, string | undefined>): string {
  try {
    parseResearchCoreEnv(raw);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected parseResearchCoreEnv to throw");
}

describe("parseResearchCoreEnv", () => {
  it("accepts the reference values and returns numbers", () => {
    expect(parseResearchCoreEnv(validEnv)).toEqual({
      ANONYMOUS_SESSION_TTL_SECONDS: 86400,
      SCOPE_STANDARD_MAX_SOURCES: 40,
      SCOPE_STANDARD_MAX_QUERIES: 36,
      SCOPE_STANDARD_MAX_EXTRACTIONS: 20,
      SCOPE_STANDARD_MAX_ANALYSES: 24,
      SCOPE_STANDARD_MAX_CONCURRENCY: 3,
      ANONYMOUS_MAX_ACTIVE_SESSIONS: 1,
      USER_MAX_ACTIVE_SESSIONS: 3,
    });
  });

  describe.each(variableNames)("%s", (name) => {
    it("rejects a missing value naming the variable", () => {
      const raw = { ...validEnv };
      delete raw[name];
      expect(errorMessageFor(raw)).toContain(name);
    });

    it("rejects an empty value naming the variable", () => {
      expect(errorMessageFor({ ...validEnv, [name]: "" })).toContain(name);
    });

    it.each(invalidCases)(
      "rejects $label, naming the variable and omitting the value",
      ({ value }) => {
        const message = errorMessageFor({ ...validEnv, [name]: value });
        expect(message).toContain(name);
        expect(message).not.toContain(value as string);
      },
    );

    it("does not name unrelated valid variables", () => {
      const message = errorMessageFor({ ...validEnv, [name]: "0" });
      // The cross-field rule legitimately names both scope variables when sources is 0.
      const related = new Set(["SCOPE_STANDARD_MAX_SOURCES", "SCOPE_STANDARD_MAX_EXTRACTIONS"]);
      for (const other of variableNames.filter((n) => n !== name && !related.has(n))) {
        expect(message).not.toContain(other);
      }
    });
  });

  describe("extractions over sources", () => {
    it("names both variables and no values", () => {
      const message = errorMessageFor({
        ...validEnv,
        SCOPE_STANDARD_MAX_SOURCES: "10",
        SCOPE_STANDARD_MAX_EXTRACTIONS: "11",
      });
      expect(message).toContain("SCOPE_STANDARD_MAX_EXTRACTIONS");
      expect(message).toContain("SCOPE_STANDARD_MAX_SOURCES");
      expect(message).not.toMatch(/\b11\b/);
    });

    it("accepts extractions equal to sources", () => {
      const parsed = parseResearchCoreEnv({
        ...validEnv,
        SCOPE_STANDARD_MAX_SOURCES: "20",
        SCOPE_STANDARD_MAX_EXTRACTIONS: "20",
      });
      expect(parsed.SCOPE_STANDARD_MAX_EXTRACTIONS).toBe(20);
    });
  });
});

describe("BackendEnvSchema is unchanged by the Research Core schema", () => {
  const backendEnv: Record<string, string> = {
    LLM_PROVIDER: "gemini",
    LLM_API_KEY: "llm-key",
    LLM_MODEL: "model",
    SEARCH_PROVIDER: "tavily",
    SEARCH_API_KEY: "search-key",
    CACHE_ENABLED: "true",
    SEARCH_CACHE_TTL: "604800",
    EXTRACTION_CACHE_TTL: "604800",
    AI_CACHE_TTL: "259200",
    CACHE_REFRESH_ENABLED: "false",
    CACHE_MAX_ENTRIES: "10000",
  };

  it("does not require the Research Core variables", () => {
    expect(parseBackendEnv(backendEnv).CACHE_MAX_ENTRIES).toBe(10000);
  });

  it("strips Research Core variables from its output", () => {
    const parsed = BackendEnvSchema.parse({ ...backendEnv, ...validEnv });
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(backendEnv).sort());
  });

  it("still rejects a missing backend variable, naming only it", () => {
    const raw = { ...backendEnv, ...validEnv };
    delete (raw as Record<string, string | undefined>).LLM_MODEL;
    expect(() => parseBackendEnv(raw)).toThrow(/LLM_MODEL/);
  });
});
