import { describe, expect, it } from "vitest";
import { AgentEnvSchema, parseAgentEnv } from "./agent-env.js";
import { parseBackendEnv } from "./env.js";
import { parsePipelineEnv } from "./pipeline-env.js";
import { parseProviderEnv } from "./provider-env.js";
import { parseResearchCoreEnv } from "./research-core-env.js";

/** Reference values of Decision D20. */
const validAgentEnv: Record<string, string> = {
  PAIN_POINTS_MAX: "5",
  COMPETITORS_PER_PAIN_POINT_MAX: "4",
  OPPORTUNITIES_PER_PAIN_POINT_MAX: "2",
  EVIDENCE_EXCERPT_MAX_CHARS: "600",
  AGENT_TIME_MARGIN_MS: "5000",
  RESULTS_PAGE_SIZE_MAX: "50",
};

const variableNames = Object.keys(validAgentEnv);

/** Each attempted value carries a distinctive digit run so a leak is detectable. */
const invalidCases: ReadonlyArray<{ label: string; value: string | undefined }> = [
  { label: "missing", value: undefined },
  { label: "empty", value: "" },
  { label: "zero", value: "0" },
  { label: "negative", value: "-7731" },
  { label: "fractional", value: "12.5731" },
  { label: "exponent-form", value: "1e7731" },
  { label: "above safe integer", value: "9007199254740993" },
];

function messageFor(raw: Record<string, string | undefined>): string {
  try {
    parseAgentEnv(raw);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected parseAgentEnv to throw");
}

// Feature: evidence-and-opportunities, Property 14: AgentEnvSchema rejects every invalid variable and names it
// Validates: Requirements 25.1, 25.2, 25.3
describe("parseAgentEnv", () => {
  it("accepts the reference values and returns numbers", () => {
    expect(parseAgentEnv(validAgentEnv)).toEqual({
      PAIN_POINTS_MAX: 5,
      COMPETITORS_PER_PAIN_POINT_MAX: 4,
      OPPORTUNITIES_PER_PAIN_POINT_MAX: 2,
      EVIDENCE_EXCERPT_MAX_CHARS: 600,
      AGENT_TIME_MARGIN_MS: 5000,
      RESULTS_PAGE_SIZE_MAX: 50,
    });
  });

  it("holds exactly the six variables and no defaults", () => {
    expect(Object.keys(AgentEnvSchema.shape).sort()).toEqual([...variableNames].sort());
    expect(() => parseAgentEnv({})).toThrow();
  });

  it("ignores unrelated process variables", () => {
    expect(parseAgentEnv({ ...validAgentEnv, PATH: "/usr/bin" }).PAIN_POINTS_MAX).toBe(5);
  });

  describe.each(variableNames)("%s", (name) => {
    it.each(invalidCases)("rejects $label naming the variable and no value", ({ value }) => {
      const raw: Record<string, string | undefined> = { ...validAgentEnv };
      if (value === undefined) delete raw[name];
      else raw[name] = value;
      const message = messageFor(raw);
      expect(message).toContain(name);
      for (const other of variableNames.filter((candidate) => candidate !== name)) {
        expect(message).not.toContain(other);
      }
      if (value) expect(message).not.toContain(value);
      for (const valid of Object.values(validAgentEnv)) {
        // Valid values are short digit strings; check the message holds none as a standalone token.
        expect(message).not.toMatch(new RegExp(`(?<![A-Z_\\d])${valid}(?![A-Z_\\d])`));
      }
    });
  });
});

describe("existing environment schemas are unaffected by the agent variables", () => {
  const backend: Record<string, string> = {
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
  const provider: Record<string, string> = {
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
  const researchCore: Record<string, string> = {
    ANONYMOUS_SESSION_TTL_SECONDS: "86400",
    SCOPE_STANDARD_MAX_SOURCES: "40",
    SCOPE_STANDARD_MAX_QUERIES: "24",
    SCOPE_STANDARD_MAX_EXTRACTIONS: "20",
    SCOPE_STANDARD_MAX_ANALYSES: "16",
    SCOPE_STANDARD_MAX_CONCURRENCY: "3",
    ANONYMOUS_MAX_ACTIVE_SESSIONS: "1",
    USER_MAX_ACTIVE_SESSIONS: "3",
  };
  const pipeline: Record<string, string> = {
    STAGE_LEASE_SECONDS: "180",
    PIPELINE_WORKER_BUDGET_MS: "100000",
    STAGE_MAX_ATTEMPTS: "3",
    STAGE_RETRY_BASE_DELAY_SECONDS: "10",
    STAGE_RETRY_MAX_DELAY_SECONDS: "300",
    WORKER_BATCH_SIZE: "2",
    SESSION_STALL_TIMEOUT_SECONDS: "900",
    RECOVERY_SWEEP_BATCH_SIZE: "50",
    CACHE_TTL_SEARCH_PROBLEMS: "604800",
    CACHE_TTL_SEARCH_GENERAL: "604800",
    CACHE_TTL_SEARCH_COMPETITORS: "259200",
    CACHE_TTL_SEARCH_PRICING: "86400",
    CACHE_TTL_SEARCH_TIME_SENSITIVE: "43200",
    CACHE_TTL_EXTRACTION_COMMUNITY: "604800",
    CACHE_TTL_EXTRACTION_ARTICLE: "1209600",
    CACHE_TTL_EXTRACTION_DOCUMENTATION: "2592000",
    CACHE_TTL_EXTRACTION_PRICING: "86400",
    CACHE_LOCK_TTL_SECONDS: "90",
    CACHE_LOCK_WAIT_TIMEOUT_MS: "30000",
    CACHE_LOCK_POLL_INTERVAL_MS: "250",
    PROGRESS_MIN_INTERVAL_MS: "1000",
    PIPELINE_WORKER_SECRET: "a".repeat(32),
    CACHE_ADMIN_SECRET: "b".repeat(32),
  };

  const schemas: ReadonlyArray<{
    name: string;
    parse: (raw: Record<string, string | undefined>) => unknown;
    valid: Record<string, string>;
    invalidVariable: string;
  }> = [
    {
      name: "BackendEnvSchema",
      parse: parseBackendEnv,
      valid: backend,
      invalidVariable: "AI_CACHE_TTL",
    },
    {
      name: "provider env schema",
      parse: parseProviderEnv,
      valid: provider,
      invalidVariable: "LLM_TIMEOUT_MS",
    },
    {
      name: "ResearchCoreEnvSchema",
      parse: parseResearchCoreEnv,
      valid: researchCore,
      invalidVariable: "SCOPE_STANDARD_MAX_SOURCES",
    },
    {
      name: "PipelineEnvSchema",
      parse: parsePipelineEnv,
      valid: pipeline,
      invalidVariable: "STAGE_LEASE_SECONDS",
    },
  ];

  describe.each(schemas)("$name", ({ parse, valid, invalidVariable }) => {
    it("accepts its reference input, with or without the agent variables, with the same result", () => {
      const withAgent = parse({ ...valid, ...validAgentEnv });
      expect(withAgent).toEqual(parse(valid));
      for (const name of variableNames) expect(withAgent).not.toHaveProperty(name);
    });

    it("still rejects an invalid value naming the same variable, with or without the agent variables", () => {
      const bad = { ...valid, [invalidVariable]: "0" };
      const failure = (raw: Record<string, string | undefined>): string => {
        try {
          parse(raw);
        } catch (error) {
          return (error as Error).message;
        }
        throw new Error("expected parse to throw");
      };
      const plain = failure(bad);
      expect(plain).toContain(invalidVariable);
      expect(failure({ ...bad, ...validAgentEnv })).toBe(plain);
    });
  });
});
