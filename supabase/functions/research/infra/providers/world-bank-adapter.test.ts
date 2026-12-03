import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";
import {
  type IndicatorRequest,
  IndicatorObservationSchema,
} from "../../application/ports/economic-data-provider.ts";
import { createFakeHttpClient, type ScriptedStep } from "../../testing/fake-http-client.ts";
import { createGuardedHttpClient } from "./http-client.ts";
import { makeWorldBankAdapter } from "./world-bank-adapter.ts";

function fixture(name: string): unknown {
  const url = new URL(`../../testing/fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

const NOW = new Date("2025-06-01T12:00:00.000Z");
const CURRENT_YEAR = new Date().getFullYear();
const BASE_REQUEST: IndicatorRequest = {
  indicatorCode: "NY.GDP.PCAP.CD",
  codes: ["BRA"],
  startYear: 2022,
  endYear: 2023,
};

function setup(steps: readonly ScriptedStep[] = [], maxResponseBytes = 100_000) {
  const fake = createFakeHttpClient(steps);
  const guarded = createGuardedHttpClient(fake.client, { timeoutMs: 1000, maxResponseBytes });
  const adapter = makeWorldBankAdapter(guarded, () => NOW);
  return { fake, adapter };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("Expected the request to fail");
}

function emptyPage(perPage = 50): unknown {
  return [{ page: 1, pages: 1, per_page: perPage, total: 0 }, null];
}

function codes(count: number): string[] {
  const letters = "ABCDEFGHIJKLMNOP";
  return Array.from({ length: count }, (_, i) => `A${letters[i]}`);
}

// Feature: provider-integration, Property 13: Indicator request validation enforces its boundaries
describe("World_Bank_Adapter request validation boundaries", () => {
  const rejected: [string, Partial<Record<keyof IndicatorRequest | "extra", unknown>>][] = [
    ["an indicator outside the allow-list", { indicatorCode: "SP.POP.TOTL" }],
    ["0 codes", { codes: [] }],
    ["11 codes", { codes: codes(11) }],
    ["a code with a digit (B2)", { codes: ["B2"] }],
    ["a code starting with a digit (1W)", { codes: ["1W"] }],
    ["a lowercase code", { codes: ["bra"] }],
    ["a one-letter code", { codes: ["B"] }],
    ["a four-letter code", { codes: ["BRAZ"] }],
    ["a code that alters the path", { codes: ["BR/A"] }],
    ["an end year 21 after the start", { startYear: 1990, endYear: 2011 }],
    ["an end year before the start", { startYear: 2000, endYear: 1999 }],
    ["a start year before 1960", { startYear: 1959, endYear: 1960 }],
    ["an end year in the future", { startYear: CURRENT_YEAR, endYear: CURRENT_YEAR + 1 }],
    ["a non-integer year", { startYear: 2000.5, endYear: 2001 }],
    ["an unknown extra field", { extra: true }],
  ];

  it.each(rejected)("rejects %s with INVALID_REQUEST and sends no request", async (_n, patch) => {
    const { fake, adapter } = setup([{ json: emptyPage() }]);
    const error = await failureOf(adapter.getIndicator({ ...BASE_REQUEST, ...patch } as never));
    expect(error.code).toBe("INVALID_REQUEST");
    expect(fake.requests).toHaveLength(0);
  });

  const accepted: [string, IndicatorRequest][] = [
    ["an end year exactly 20 after the start", { ...BASE_REQUEST, startYear: 1990, endYear: 2010 }],
    ["an end year equal to the start", { ...BASE_REQUEST, startYear: 2000, endYear: 2000 }],
    ["a start year of 1960", { ...BASE_REQUEST, startYear: 1960, endYear: 1960 }],
    [
      "an end year of the current year",
      { ...BASE_REQUEST, startYear: CURRENT_YEAR, endYear: CURRENT_YEAR },
    ],
    ["10 codes", { ...BASE_REQUEST, codes: codes(10) }],
    ["the WLD aggregate", { ...BASE_REQUEST, codes: ["WLD"] }],
    ["a two-letter code", { ...BASE_REQUEST, codes: ["BR"] }],
    ["each allow-listed indicator", { ...BASE_REQUEST, indicatorCode: "SL.EMP.SELF.ZS" }],
  ];

  it.each(accepted)("accepts %s", async (_n, request) => {
    const { fake, adapter } = setup([{ json: emptyPage() }]);
    await expect(adapter.getIndicator(request)).resolves.toEqual([]);
    expect(fake.requests).toHaveLength(1);
  });

  it("uses per_page 220 for 10 codes over 21 years", async () => {
    const { fake, adapter } = setup([{ json: emptyPage(220) }]);
    await adapter.getIndicator({
      ...BASE_REQUEST,
      codes: codes(10),
      startYear: 1990,
      endYear: 2010,
    });
    expect(new URL(fake.requests[0]!.url).searchParams.get("per_page")).toBe("220");
  });

  it("uses per_page 50 for one code and one year", async () => {
    const { fake, adapter } = setup([{ json: emptyPage() }]);
    await adapter.getIndicator({ ...BASE_REQUEST, startYear: 2023, endYear: 2023 });
    expect(new URL(fake.requests[0]!.url).searchParams.get("per_page")).toBe("50");
  });
});

describe("World_Bank_Adapter request construction", () => {
  it("issues a GET to the allow-listed host with the documented path and query and no credential", async () => {
    const { fake, adapter } = setup([{ json: emptyPage() }]);
    await adapter.getIndicator({ ...BASE_REQUEST, codes: ["BRA", "WLD"] });
    const request = fake.requests[0]!;
    const url = new URL(request.url);
    expect(request.method).toBe("GET");
    expect(url.protocol).toBe("https:");
    expect(url.host).toBe("api.worldbank.org");
    expect(url.pathname).toBe("/v2/country/BRA;WLD/indicator/NY.GDP.PCAP.CD");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("date")).toBe("2022:2023");
    expect(url.searchParams.get("per_page")).toBe("50");
    expect(request.body).toBeUndefined();
    for (const name of request.headerNames) {
      expect(["authorization", "x-api-key", "api-key", "x-goog-api-key", "cookie"]).not.toContain(
        name,
      );
    }
    expect(url.search).not.toMatch(/key|token|secret/i);
  });
});

// Feature: provider-integration, Property 14: Indicator normalization preserves a missing value as null
describe("World_Bank_Adapter normalization", () => {
  it("maps rows including the WLD aggregate and stamps source metadata", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-success") }]);
    const result = await adapter.getIndicator({ ...BASE_REQUEST, codes: ["BRA", "WLD"] });
    expect(result.map((o) => [o.code, o.year, o.value])).toEqual([
      ["BRA", 2023, 10412.3],
      ["BRA", 2022, 8917.7],
      ["WLD", 2023, 13138],
    ]);
    for (const observation of result) {
      expect(IndicatorObservationSchema.safeParse(observation).success).toBe(true);
      expect(observation.sourceType).toBe("official_statistics");
      expect(observation.sourceUrl).toBe("https://data.worldbank.org/indicator/NY.GDP.PCAP.CD");
      expect(observation.retrievedAt).toBe(NOW.toISOString());
    }
    expect(result[0]!.indicatorName).toBe("GDP per capita (current US$)");
    expect(result[0]!.name).toBe("Brazil");
  });

  it("keeps a null value as null and never as 0", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-null-value") }]);
    const result = await adapter.getIndicator({
      indicatorCode: "SL.EMP.SELF.ZS",
      codes: ["ARG"],
      startYear: 2023,
      endYear: 2024,
    });
    expect(result.map((o) => o.value)).toEqual([null, 22.4]);
    expect(result[0]!.value).not.toBe(0);
  });

  const valueCases: [string, number | null][] = [
    ["a positive number", 12.5],
    ["zero", 0],
    ["a negative number", -3.2],
    ["null", null],
  ];
  const countryCases: [string, string][] = [
    ["a country code", "BRA"],
    ["the WLD aggregate", "WLD"],
  ];

  for (const [valueName, value] of valueCases) {
    for (const [countryName, iso] of countryCases) {
      it(`preserves ${valueName} for ${countryName}`, async () => {
        const body = [
          { page: 1, pages: 1, per_page: 50, total: 1 },
          [
            {
              indicator: { id: "IT.NET.USER.ZS", value: "Internet users" },
              country: { id: "XX", value: "Somewhere" },
              countryiso3code: iso,
              date: "2020",
              value,
            },
          ],
        ];
        const { adapter } = setup([{ json: body }]);
        const [observation] = await adapter.getIndicator({
          ...BASE_REQUEST,
          indicatorCode: "IT.NET.USER.ZS",
          codes: [iso],
        });
        expect(observation!.value).toBe(value);
        expect(observation!.code).toBe(iso);
      });
    }
  }
});

describe("World_Bank_Adapter response failures", () => {
  it("raises RESPONSE_TOO_LARGE when more than one page is reported", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-multi-page") }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("RESPONSE_TOO_LARGE");
  });

  it("raises INVALID_REQUEST for the HTTP 200 error-shape response", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-error-shape") }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_REQUEST");
  });

  it("raises INVALID_RESPONSE for a body that fails the response schema", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-schema-mismatch") }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for a malformed body shape", async () => {
    const { adapter } = setup([{ json: { unexpected: true } }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_RESPONSE");
  });
});

// Requirement 15 criterion 2: shared failure scenarios.
describe("World_Bank_Adapter shared failure scenarios", () => {
  it("returns an empty list for a null data page", async () => {
    const { adapter } = setup([{ json: emptyPage() }]);
    await expect(adapter.getIndicator(BASE_REQUEST)).resolves.toEqual([]);
  });

  it("returns an empty list for an empty data array", async () => {
    const { adapter } = setup([{ json: [{ page: 1, pages: 1, per_page: 50, total: 0 }, []] }]);
    await expect(adapter.getIndicator(BASE_REQUEST)).resolves.toEqual([]);
  });

  it("raises INVALID_RESPONSE for invalid JSON", async () => {
    const { adapter } = setup([
      { rawBody: "{not json", headers: { "content-type": "application/json" } },
    ]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for a non-JSON body", async () => {
    const { adapter } = setup([
      { rawBody: "<html></html>", headers: { "content-type": "text/html" } },
    ]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_RESPONSE");
  });

  const statusCases: [number, ProviderErrorCode][] = [
    [400, "INVALID_REQUEST"],
    [401, "AUTHENTICATION_FAILED"],
    [402, "INVALID_REQUEST"],
    [403, "AUTHENTICATION_FAILED"],
    [404, "INVALID_REQUEST"],
    [429, "RATE_LIMITED"],
    [432, "QUOTA_EXCEEDED"],
    [433, "QUOTA_EXCEEDED"],
    [500, "UNAVAILABLE"],
    [503, "UNAVAILABLE"],
  ];

  it.each(statusCases)("maps HTTP %i to %s", async (status, code) => {
    const { adapter } = setup([{ status, json: { error: "x" } }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe(code);
  });

  it("keeps Retry-After seconds for HTTP 429", async () => {
    const { adapter } = setup([{ status: 429, headers: { "retry-after": "30" }, json: {} }]);
    const error = await failureOf(adapter.getIndicator(BASE_REQUEST));
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterSeconds).toBe(30);
  });

  it("omits retryAfterSeconds for HTTP 429 without Retry-After", async () => {
    const { adapter } = setup([{ status: 429, json: {} }]);
    const error = await failureOf(adapter.getIndicator(BASE_REQUEST));
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterSeconds).toBeUndefined();
  });

  it("treats a redirect as INVALID_RESPONSE", async () => {
    const { adapter } = setup([{ redirectTo: "https://evil.example/" }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("INVALID_RESPONSE");
  });

  it("raises TIMEOUT when the response is too slow", async () => {
    const fake = createFakeHttpClient([{ json: emptyPage(), delayMs: 500 }]);
    const guarded = createGuardedHttpClient(fake.client, {
      timeoutMs: 20,
      maxResponseBytes: 100_000,
    });
    const adapter = makeWorldBankAdapter(guarded, () => NOW);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("TIMEOUT");
  });

  it("raises NETWORK_ERROR when the client rejects", async () => {
    const { adapter } = setup([{ networkFailure: new TypeError("connection reset") }]);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("NETWORK_ERROR");
  });

  it("raises RESPONSE_TOO_LARGE for an oversized body", async () => {
    const { adapter } = setup([{ json: fixture("world-bank-success") }], 100);
    expect((await failureOf(adapter.getIndicator(BASE_REQUEST))).code).toBe("RESPONSE_TOO_LARGE");
  });
});
