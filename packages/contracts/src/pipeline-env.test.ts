import { describe, expect, it } from "vitest";
import { BackendEnvSchema, parseBackendEnv } from "./env.js";
import { parsePipelineEnv, PipelineEnvSchema } from "./pipeline-env.js";
import { parseProviderEnv } from "./provider-env.js";
import { parseResearchCoreEnv } from "./research-core-env.js";

const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(32);

/** Reference values of Decisions D5, D10, D12, D22, D23 and D26. */
const validEnv: Record<string, string> = {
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
  PIPELINE_WORKER_SECRET: SECRET_A,
  CACHE_ADMIN_SECRET: SECRET_B,
};

const secretNames = ["PIPELINE_WORKER_SECRET", "CACHE_ADMIN_SECRET"];
const integerNames = Object.keys(validEnv).filter((name) => !secretNames.includes(name));

/** Each invalid value is distinctive so a leak into an error message is detectable. */
const invalidIntegers: ReadonlyArray<{ label: string; value: string }> = [
  { label: "zero", value: "0" },
  { label: "negative", value: "-7731" },
  { label: "non-integer", value: "12.5731" },
  { label: "unsafe integer", value: "9007199254740993" },
];

function messageFor(raw: Record<string, string | undefined>): string {
  try {
    parsePipelineEnv(raw);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected parsePipelineEnv to throw");
}

// Feature: research-pipeline, Property 10: PipelineEnvSchema's cross-field checks reject exactly the documented boundary violations
// Validates: Requirements 2.2, 2.3, 2.4, 2.5, 23.13
describe("parsePipelineEnv", () => {
  it("accepts the reference values and returns numbers for integers", () => {
    const parsed = parsePipelineEnv(validEnv);
    expect(parsed.STAGE_LEASE_SECONDS).toBe(180);
    expect(parsed.PIPELINE_WORKER_BUDGET_MS).toBe(100000);
    expect(parsed.CACHE_TTL_EXTRACTION_DOCUMENTATION).toBe(2592000);
    expect(parsed.PIPELINE_WORKER_SECRET).toBe(SECRET_A);
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(validEnv).sort());
  });

  describe.each(Object.keys(validEnv))("%s", (name) => {
    it("rejects a missing value naming only the variable", () => {
      const raw: Record<string, string | undefined> = { ...validEnv };
      delete raw[name];
      const message = messageFor(raw);
      expect(message).toContain(name);
      expect(message).not.toContain(SECRET_A);
    });

    it("rejects an empty value naming the variable", () => {
      expect(messageFor({ ...validEnv, [name]: "" })).toContain(name);
    });
  });

  describe.each(integerNames)("%s integer validation", (name) => {
    it.each(invalidIntegers)(
      "rejects $label, naming the variable and omitting the value",
      ({ value }) => {
        const message = messageFor({ ...validEnv, [name]: value });
        expect(message).toContain(name);
        // Standalone-token match: the cross-field message legitimately contains "1000".
        const escaped = value.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
        expect(message).not.toMatch(new RegExp(`(?<![\\w.-])${escaped}(?![\\w.])`));
      },
    );
  });

  describe.each(secretNames)("%s length", (name) => {
    it("rejects 31 characters without echoing the value", () => {
      const short = "s".repeat(31);
      const message = messageFor({ ...validEnv, [name]: short });
      expect(message).toContain(name);
      expect(message).not.toContain(short);
    });

    it("accepts 32 characters", () => {
      expect(
        parsePipelineEnv({ ...validEnv, [name]: "s".repeat(32) })[name as "CACHE_ADMIN_SECRET"],
      ).toBe("s".repeat(32));
    });
  });

  describe("cross-field comparisons", () => {
    // Lease 180 s gives a 180000 ms ceiling: the budget must be strictly below it.
    it.each([
      { budget: "179999", ok: true },
      { budget: "180000", ok: false },
      { budget: "180001", ok: false },
    ])("budget $budget ms against lease 180 s accepted=$ok", ({ budget, ok }) => {
      const raw = { ...validEnv, PIPELINE_WORKER_BUDGET_MS: budget };
      if (ok) {
        expect(PipelineEnvSchema.safeParse(raw).success).toBe(true);
        return;
      }
      const message = messageFor(raw);
      expect(message).toContain("PIPELINE_WORKER_BUDGET_MS");
      expect(message).toContain("STAGE_LEASE_SECONDS");
      expect(message).not.toContain(budget);
    });

    // The retry cap may equal but not fall below the base delay.
    it.each([
      { max: "9", ok: false },
      { max: "10", ok: true },
      { max: "11", ok: true },
    ])("retry max $max s against base 10 s accepted=$ok", ({ max, ok }) => {
      const raw = { ...validEnv, STAGE_RETRY_MAX_DELAY_SECONDS: max };
      if (ok) {
        expect(PipelineEnvSchema.safeParse(raw).success).toBe(true);
        return;
      }
      const message = messageFor(raw);
      expect(message).toContain("STAGE_RETRY_MAX_DELAY_SECONDS");
      expect(message).toContain("STAGE_RETRY_BASE_DELAY_SECONDS");
      expect(message).not.toMatch(/\b9\b/);
    });

    // The stall timeout must be strictly above the lease.
    it.each([
      { stall: "179", ok: false },
      { stall: "180", ok: false },
      { stall: "181", ok: true },
    ])("stall timeout $stall s against lease 180 s accepted=$ok", ({ stall, ok }) => {
      const raw = { ...validEnv, SESSION_STALL_TIMEOUT_SECONDS: stall };
      if (ok) {
        expect(PipelineEnvSchema.safeParse(raw).success).toBe(true);
        return;
      }
      const message = messageFor(raw);
      expect(message).toContain("SESSION_STALL_TIMEOUT_SECONDS");
      expect(message).toContain("STAGE_LEASE_SECONDS");
      expect(message).not.toMatch(/\b179\b/);
    });
  });
});

describe("sibling environment schemas are unchanged by the pipeline schema", () => {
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
  const researchCoreEnv: Record<string, string> = {
    ANONYMOUS_SESSION_TTL_SECONDS: "86400",
    SCOPE_STANDARD_MAX_SOURCES: "40",
    SCOPE_STANDARD_MAX_QUERIES: "24",
    SCOPE_STANDARD_MAX_EXTRACTIONS: "20",
    SCOPE_STANDARD_MAX_ANALYSES: "16",
    SCOPE_STANDARD_MAX_CONCURRENCY: "3",
    ANONYMOUS_MAX_ACTIVE_SESSIONS: "1",
    USER_MAX_ACTIVE_SESSIONS: "3",
  };
  const providerEnv: Record<string, string> = {
    ...backendEnv,
    LLM_TIMEOUT_MS: "60000",
    SEARCH_TIMEOUT_MS: "15000",
    EXTRACTION_TIMEOUT_MS: "30000",
    ECONOMIC_DATA_TIMEOUT_MS: "10000",
    PROVIDER_MAX_RESPONSE_BYTES: "2000000",
    LLM_MAX_INPUT_CHARS: "200000",
    LLM_MAX_OUTPUT_TOKENS: "8192",
    EXTRACTION_MAX_CONTENT_CHARS: "50000",
  };

  it("BackendEnvSchema accepts without, and strips, pipeline variables", () => {
    expect(parseBackendEnv(backendEnv).CACHE_MAX_ENTRIES).toBe(10000);
    const parsed = BackendEnvSchema.parse({ ...backendEnv, ...validEnv });
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(backendEnv).sort());
  });

  it("BackendEnvSchema still rejects a missing variable", () => {
    const raw: Record<string, string | undefined> = { ...backendEnv };
    delete raw.LLM_MODEL;
    expect(() => parseBackendEnv(raw)).toThrow(/LLM_MODEL/);
  });

  it("ResearchCoreEnvSchema accepts without pipeline variables and still rejects bad input", () => {
    expect(parseResearchCoreEnv(researchCoreEnv).SCOPE_STANDARD_MAX_SOURCES).toBe(40);
    expect(() =>
      parseResearchCoreEnv({ ...researchCoreEnv, SCOPE_STANDARD_MAX_SOURCES: "0" }),
    ).toThrow(/SCOPE_STANDARD_MAX_SOURCES/);
  });

  it("the provider env schema accepts without pipeline variables and still rejects bad input", () => {
    expect(parseProviderEnv(providerEnv).LLM_TIMEOUT_MS).toBe(60000);
    expect(() => parseProviderEnv({ ...providerEnv, LLM_TIMEOUT_MS: "0" })).toThrow(
      /LLM_TIMEOUT_MS/,
    );
  });
});
