import { describe, expect, it } from "vitest";
import { ProviderError } from "../../application/provider-error.ts";
import {
  SEARCHABLE_SOURCE_TYPES,
  type SearchRequest,
} from "../../application/ports/search-provider.ts";
import { createFakeHttpClient, type ScriptedStep } from "../../testing/fake-http-client.ts";
import { tavilySearchEmpty } from "../../testing/fixtures/tavily-search-empty.ts";
import {
  LONG_SNIPPET,
  LONG_TITLE,
  tavilySearchMixedAcceptability,
} from "../../testing/fixtures/tavily-search-mixed-acceptability.ts";
import { tavilySearchSchemaMismatch } from "../../testing/fixtures/tavily-search-schema-mismatch.ts";
import { tavilySearchSuccess } from "../../testing/fixtures/tavily-search-success.ts";
import { TAVILY_COUNTRY_BY_CODE } from "./country-codes.ts";
import { createGuardedHttpClient } from "./http-client.ts";
import { SOURCE_CATALOG, type SearchableSourceType } from "./source-catalog.ts";
import { makeTavilySearchAdapter } from "./tavily-search-adapter.ts";

const API_KEY = "tvly-test-secret-key";
const FIXED_NOW = new Date("2025-06-01T12:00:00.000Z");

function setup(
  steps: ScriptedStep[] = [],
  options: { timeoutMs?: number; maxResponseBytes?: number } = {},
) {
  const fake = createFakeHttpClient(steps);
  const guarded = createGuardedHttpClient(fake.client, {
    timeoutMs: options.timeoutMs ?? 1000,
    maxResponseBytes: options.maxResponseBytes ?? 100_000,
  });
  const adapter = makeTavilySearchAdapter(
    { provider: "tavily", apiKey: API_KEY, timeoutMs: 1000 },
    guarded,
    {
      clock: { now: () => FIXED_NOW },
    },
  );
  return { fake, adapter };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("Expected the search to fail");
}

const baseRequest: SearchRequest = {
  query: "freelancers late invoice payments",
  sourceType: "community",
  maxResults: 10,
  searchDepth: "basic",
};

function bodyOf(fake: ReturnType<typeof setup>["fake"], index = 0): Record<string, unknown> {
  return JSON.parse(fake.requests[index]?.body ?? "{}") as Record<string, unknown>;
}

// Feature: provider-integration, Property 9: Search request validation enforces its boundaries, including Country_Code resolution
// **Validates: Requirements 2.8, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 15.1**
describe("Property 9: Search request validation enforces its boundaries, including Country_Code resolution", () => {
  const queryCases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["empty", "", false],
    ["whitespace only", "   \t ", false],
    ["one character", "a", true],
    ["one character after trimming", "  a  ", true],
    ["400 characters", "q".repeat(400), true],
    ["400 characters after trimming", ` ${"q".repeat(400)} `, true],
    ["401 characters", "q".repeat(401), false],
  ];
  it.each(queryCases)("query %s", async (_name, query, accepted) => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    const outcome = adapter.search({ ...baseRequest, query });
    if (accepted) {
      await expect(outcome).resolves.toEqual([]);
      expect(fake.requests).toHaveLength(1);
    } else {
      expect((await failureOf(outcome)).code).toBe("INVALID_REQUEST");
      expect(fake.requests).toHaveLength(0);
    }
  });

  it("sends the trimmed query", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    await adapter.search({ ...baseRequest, query: "  late invoices  " });
    expect(bodyOf(fake).query).toBe("late invoices");
  });

  const resultCases: ReadonlyArray<readonly [number, boolean]> = [
    [0, false],
    [1, true],
    [20, true],
    [21, false],
    [1.5, false],
    [-1, false],
  ];
  it.each(resultCases)("maxResults %s", async (maxResults, accepted) => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    const outcome = adapter.search({ ...baseRequest, maxResults });
    if (accepted) {
      await expect(outcome).resolves.toEqual([]);
      expect(bodyOf(fake).max_results).toBe(maxResults);
    } else {
      expect((await failureOf(outcome)).code).toBe("INVALID_REQUEST");
      expect(fake.requests).toHaveLength(0);
    }
  });

  it("applies the defaults for maxResults and searchDepth", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    await adapter.search({ query: "x", sourceType: "web" } as SearchRequest);
    expect(bodyOf(fake)).toMatchObject({ max_results: 10, search_depth: "basic" });
  });

  it("rejects official_statistics with no request", async () => {
    const { fake, adapter } = setup();
    const error = await failureOf(
      adapter.search({ ...baseRequest, sourceType: "official_statistics" as never }),
    );
    expect(error.code).toBe("INVALID_REQUEST");
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects unknown fields", async () => {
    const { fake, adapter } = setup();
    const error = await failureOf(adapter.search({ ...baseRequest, extra: 1 } as never));
    expect(error.code).toBe("INVALID_REQUEST");
    expect(fake.requests).toHaveLength(0);
  });

  describe("Country_Code", () => {
    it.each(["us", "Us", "USA", "U", "U1", "", " US", "US "])(
      "rejects malformed code %j with no request",
      async (countryCode) => {
        const { fake, adapter } = setup();
        const error = await failureOf(adapter.search({ ...baseRequest, countryCode }));
        expect(error.code).toBe("INVALID_REQUEST");
        expect(fake.requests).toHaveLength(0);
      },
    );

    it("rejects an uppercase code absent from the table with no request", async () => {
      expect(Object.hasOwn(TAVILY_COUNTRY_BY_CODE, "ZZ")).toBe(false);
      const { fake, adapter } = setup();
      const error = await failureOf(adapter.search({ ...baseRequest, countryCode: "ZZ" }));
      expect(error.code).toBe("INVALID_REQUEST");
      expect(fake.requests).toHaveLength(0);
    });

    it("rejects CD (deliberately unmapped) with no request", async () => {
      const { fake, adapter } = setup();
      const error = await failureOf(adapter.search({ ...baseRequest, countryCode: "CD" }));

      expect(error.code).toBe("INVALID_REQUEST");
      expect(fake.requests).toHaveLength(0);
    });

    it("rejects a prototype property name as a code", async () => {
      const { fake, adapter } = setup();
      const error = await failureOf(adapter.search({ ...baseRequest, countryCode: "__" }));
      expect(error.code).toBe("INVALID_REQUEST");
      expect(fake.requests).toHaveLength(0);
    });

    it.each([
      ["US", "united states"],
      ["BR", "brazil"],
      ["AR", "argentina"],
    ])("sends the exact Tavily country for %s", async (countryCode, country) => {
      const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
      await adapter.search({ ...baseRequest, countryCode });
      expect(bodyOf(fake).country).toBe(country);
      expect(TAVILY_COUNTRY_BY_CODE[countryCode]).toBe(country);
    });

    it("resolves every code in the table to its table value", async () => {
      for (const [code, country] of Object.entries(TAVILY_COUNTRY_BY_CODE)) {
        const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
        await adapter.search({ ...baseRequest, countryCode: code });
        expect(bodyOf(fake).country).toBe(country);
      }
    });

    it("sends no country without a code", async () => {
      const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
      await adapter.search(baseRequest);
      expect(bodyOf(fake)).not.toHaveProperty("country");
    });
  });
});

describe("request construction", () => {
  it("posts JSON to the Tavily search endpoint with the key only in the Authorization header", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    await adapter.search({ ...baseRequest, searchDepth: "advanced", maxResults: 7 });

    const request = fake.requests[0];
    const url = new URL(request?.url ?? "");
    expect(request?.method).toBe("POST");
    expect(url.protocol).toBe("https:");
    expect(url.host).toBe("api.tavily.com");
    expect(url.pathname).toBe("/search");
    expect(url.search).toBe("");
    expect(fake.headerValueForAssertion(0, "authorization")).toBe(`Bearer ${API_KEY}`);
    expect(fake.headerValueForAssertion(0, "content-type")).toBe("application/json");
    expect(request?.url).not.toContain(API_KEY);
    expect(request?.body).not.toContain(API_KEY);
    expect(bodyOf(fake)).toEqual({
      query: baseRequest.query,
      include_raw_content: "text",
      search_depth: "advanced",
      max_results: 7,
      include_domains: [...SOURCE_CATALOG.community.domains],
    });
  });

  const domainTypes = SEARCHABLE_SOURCE_TYPES.filter(
    (type) => SOURCE_CATALOG[type].domains.length > 0,
  );
  it.each(domainTypes)("sends include_domains for %s", async (sourceType) => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    await adapter.search({ ...baseRequest, sourceType });
    expect(bodyOf(fake).include_domains).toEqual([...SOURCE_CATALOG[sourceType].domains]);
  });

  it("sends no include_domains for web", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
    await adapter.search({ ...baseRequest, sourceType: "web" });
    expect(bodyOf(fake)).not.toHaveProperty("include_domains");
  });

  it.each(SEARCHABLE_SOURCE_TYPES)(
    "requests the page text but no answer or images for %s",
    async (sourceType) => {
      const { fake, adapter } = setup([{ json: tavilySearchEmpty }]);
      await adapter.search({ ...baseRequest, sourceType, countryCode: "US" });
      const body = bodyOf(fake);
      for (const field of ["include_answer", "include_images"]) {
        expect(body).not.toHaveProperty(field);
      }
      expect(body).toHaveProperty("include_raw_content", "text");
    },
  );
});

describe("response handling", () => {
  it("normalizes a valid response", async () => {
    const { adapter } = setup([{ json: tavilySearchSuccess }]);
    const results = await adapter.search(baseRequest);
    expect(results).toEqual([
      {
        url: "https://www.reddit.com/r/freelance/comments/abc123/how_do_you_chase_late_client_payments/",
        host: "www.reddit.com",
        title: "How do you chase late client payments?",
        snippet:
          "Several freelancers describe waiting weeks for invoices and chasing clients by email.",
        sourceType: "community",
        provider: "tavily",
        retrievedAt: FIXED_NOW.toISOString(),
        relevanceScore: 0.91,
        publishedAt: "2025-03-11T17:00:00.000Z",
      },
      {
        url: "https://www.quora.com/What-invoicing-tools-send-automatic-reminders",
        host: "www.quora.com",
        title: "Invoicing tools that remind clients automatically",
        snippet: "A thread comparing reminder features in invoicing tools.",
        sourceType: "community",
        provider: "tavily",
        retrievedAt: FIXED_NOW.toISOString(),
        relevanceScore: 0.74,
      },
    ]);
  });

  it("does not present the Country_Code as result origin", async () => {
    const { adapter } = setup([{ json: tavilySearchSuccess }]);
    const results = await adapter.search({ ...baseRequest, countryCode: "US" });
    for (const result of results) {
      expect(JSON.stringify(result)).not.toMatch(/country|united states|"US"/i);
    }
  });

  it("omits an unparseable published date", async () => {
    const { adapter } = setup([
      {
        json: {
          results: [
            {
              title: "t",
              url: "https://www.reddit.com/r/a/",
              content: "c",
              published_date: "not a date",
            },
          ],
        },
      },
    ]);
    const [result] = await adapter.search(baseRequest);
    expect(result).not.toHaveProperty("publishedAt");
  });

  it("caps the list at maxResults", async () => {
    const results = Array.from({ length: 5 }, (_, index) => ({
      title: `t${index}`,
      url: `https://www.reddit.com/r/a/${index}`,
      content: "c",
    }));
    const { adapter } = setup([{ json: { results } }]);
    const found = await adapter.search({ ...baseRequest, maxResults: 3 });
    expect(found.map((result) => result.title)).toEqual(["t0", "t1", "t2"]);
  });
});

// Feature: provider-integration, Property 10: Search result normalization filters, de-duplicates, truncates, and strips control characters correctly
// **Validates: Requirements 2.8, 2.11, 2.12, 10.9, 10.10, 10.11, 10.12, 10.13, 10.15, 10.16, 10.17, 15.12**
describe("Property 10: Search result normalization filters, de-duplicates, truncates, and strips control characters correctly", () => {
  it("keeps only the acceptable first-occurrence results for community", async () => {
    const { adapter } = setup([{ json: tavilySearchMixedAcceptability }]);
    const results = await adapter.search({ ...baseRequest, maxResults: 20 });

    expect(results.map((result) => result.url)).toEqual([
      "https://Old.Reddit.com/r/freelance/comments/1/late_payments/",
      "https://www.quora.com/Why-do-clients-pay-late",
      "https://www.indiehackers.com/post/late-payments",
    ]);
    expect(results[0]?.host).toBe("old.reddit.com");
    expect(results[0]?.title).toBe("Accepted subdomain");

    // at, under, and over the limits
    expect(LONG_TITLE.length).toBeGreaterThan(300);
    expect(LONG_SNIPPET.length).toBeGreaterThan(2000);
    expect(results[1]?.title).toBe("T".repeat(300));
    expect(results[1]?.snippet).toBe("S".repeat(2000));
    expect(results[0]?.title.length).toBeLessThan(300);

    // control characters removed, ordinary whitespace kept
    expect(results[2]?.title).toBe("Control chars and\ttabs");
    expect(results[2]?.snippet).toBe("Line one\nLine two with controls.");
    for (const result of results) {
      expect(result.title + result.snippet).not.toMatch(
        // eslint-disable-next-line no-control-regex
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/,
      );
      expect(result.title.length).toBeLessThanOrEqual(300);
      expect(result.snippet.length).toBeLessThanOrEqual(2000);
    }
  });

  it("truncates exactly at the limits and keeps text at the limits whole", async () => {
    const { adapter } = setup([
      {
        json: {
          results: [
            {
              title: "a".repeat(300),
              url: "https://www.reddit.com/r/a/1",
              content: "b".repeat(2000),
            },
            {
              title: "a".repeat(299),
              url: "https://www.reddit.com/r/a/2",
              content: "b".repeat(1999),
            },
            {
              title: "a".repeat(301),
              url: "https://www.reddit.com/r/a/3",
              content: "b".repeat(2001),
            },
          ],
        },
      },
    ]);
    const results = await adapter.search(baseRequest);
    expect(results.map((result) => [result.title.length, result.snippet.length])).toEqual([
      [300, 2000],
      [299, 1999],
      [300, 2000],
    ]);
  });

  it("keeps GitHub results only with an issues or discussions path for developer_issues", async () => {
    const { adapter } = setup([{ json: tavilySearchMixedAcceptability }]);
    const results = await adapter.search({
      ...baseRequest,
      sourceType: "developer_issues",
      maxResults: 20,
    });
    expect(results.map((result) => result.url)).toEqual([
      "https://github.com/example/project/issues/42",
    ]);
  });

  const lookalikes: Record<SearchableSourceType, string[]> = {
    community: [],
    tech_community: [],
    developer_issues: [],
    reviews: [],
    web: [],
  };
  for (const type of SEARCHABLE_SOURCE_TYPES) {
    for (const domain of SOURCE_CATALOG[type].domains) {
      lookalikes[type].push(
        `https://evil${domain}/issues/1`,
        `https://${domain}.evil.io/issues/1`,
        `https://${domain}@evil.io/issues/1`,
        `https://evil.io/${domain}/issues/1`,
        `https://evil.io/issues/1?u=${domain}`,
        `https://${domain}./issues/1`,
        `ftp://${domain}/issues/1`,
      );
    }
  }
  const domainTypes = SEARCHABLE_SOURCE_TYPES.filter(
    (type) => SOURCE_CATALOG[type].domains.length > 0,
  );

  it.each(domainTypes)(
    "discards every lookalike for %s but keeps exact, subdomain, and uppercase hosts",
    async (sourceType) => {
      const domain = SOURCE_CATALOG[sourceType].domains[0] ?? "";
      const good = [
        `https://${domain}/issues/1`,
        `https://sub.${domain}/issues/2`,
        `https://${domain.toUpperCase()}/issues/3`,
      ];
      const entries = [...lookalikes[sourceType], ...good].map((url, index) => ({
        title: `t${index}`,
        url,
        content: "c",
      }));
      const { adapter } = setup([{ json: { results: entries } }]);
      const results = await adapter.search({ ...baseRequest, sourceType, maxResults: 20 });
      expect(results.map((result) => result.host)).toEqual([
        domain,
        `sub.${domain}`,
        domain.toLowerCase(),
      ]);
    },
  );

  it("returns [] when no result is acceptable", async () => {
    const { adapter } = setup([
      { json: { results: [{ title: "t", url: "https://evilreddit.com/x", content: "c" }] } },
    ]);
    await expect(adapter.search(baseRequest)).resolves.toEqual([]);
  });
});

describe("one request per search", () => {
  it("returns [] for an empty response and sends no fallback request", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchEmpty }, { json: tavilySearchSuccess }]);
    await expect(adapter.search(baseRequest)).resolves.toEqual([]);
    expect(fake.requests).toHaveLength(1);
    expect(fake.remainingSteps()).toBe(1);
  });

  it("sends no fallback after zero acceptable results, and does not substitute the source type", async () => {
    const { fake, adapter } = setup([{ json: tavilySearchMixedAcceptability }]);
    await adapter.search({ ...baseRequest, sourceType: "reviews" });
    expect(fake.requests).toHaveLength(1);
  });
});

// Feature: provider-integration, shared failure scenarios of Requirement 15 criterion 2
// **Validates: Requirements 15.2**
describe("failure scenarios", () => {
  it("rejects a body failing the response schema with INVALID_RESPONSE", async () => {
    const { adapter } = setup([{ json: tavilySearchSchemaMismatch }]);
    const error = await failureOf(adapter.search(baseRequest));
    expect(error.code).toBe("INVALID_RESPONSE");
    expect(error.retryable).toBe(false);
  });

  it("rejects a response without a results array", async () => {
    const { adapter } = setup([{ json: { query: "x" } }]);
    expect((await failureOf(adapter.search(baseRequest))).code).toBe("INVALID_RESPONSE");
  });

  it("rejects a malformed JSON body", async () => {
    const { adapter } = setup([
      { rawBody: '{"results": [', headers: { "content-type": "application/json" } },
    ]);
    expect((await failureOf(adapter.search(baseRequest))).code).toBe("INVALID_RESPONSE");
  });

  it("rejects a non-JSON body", async () => {
    const { adapter } = setup([
      { rawBody: "<html>nope</html>", headers: { "content-type": "text/html" } },
    ]);
    expect((await failureOf(adapter.search(baseRequest))).code).toBe("INVALID_RESPONSE");
  });

  const statuses: ReadonlyArray<
    readonly [number, string, Record<string, string> | undefined, number | undefined]
  > = [
    [400, "INVALID_REQUEST", undefined, undefined],
    [401, "AUTHENTICATION_FAILED", undefined, undefined],
    [402, "INVALID_REQUEST", undefined, undefined],
    [403, "AUTHENTICATION_FAILED", undefined, undefined],
    [404, "INVALID_REQUEST", undefined, undefined],
    [429, "RATE_LIMITED", undefined, undefined],
    [429, "RATE_LIMITED", { "retry-after": "30" }, 30],
    [432, "QUOTA_EXCEEDED", undefined, undefined],
    [433, "QUOTA_EXCEEDED", undefined, undefined],
    [500, "UNAVAILABLE", undefined, undefined],
    [503, "UNAVAILABLE", undefined, undefined],
  ];
  it.each(statuses)("classifies status %s as %s", async (status, code, headers, retryAfter) => {
    const { fake, adapter } = setup([
      { status, headers, json: { detail: { error: `secret ${API_KEY} body` } } },
    ]);
    const error = await failureOf(adapter.search(baseRequest));
    expect(error.code).toBe(code);
    expect(error.retryAfterSeconds).toBe(retryAfter);
    expect(error.provider).toBe("tavily");
    expect(error.operation).toBe("search");
    expect(JSON.stringify(error)).not.toContain(API_KEY);
    expect(error.message).not.toContain("secret");
    expect(fake.requests).toHaveLength(1);
  });

  it("classifies a redirect as INVALID_RESPONSE without following it", async () => {
    const { fake, adapter } = setup([{ redirectTo: "https://evil.example/search" }]);
    expect((await failureOf(adapter.search(baseRequest))).code).toBe("INVALID_RESPONSE");
    expect(fake.requests).toHaveLength(1);
  });

  it("classifies a timeout as TIMEOUT", async () => {
    const { adapter } = setup([{ json: tavilySearchSuccess, delayMs: 200 }], { timeoutMs: 20 });
    const error = await failureOf(adapter.search(baseRequest));
    expect(error.code).toBe("TIMEOUT");
    expect(error.retryable).toBe(true);
  });

  it("classifies a network failure as NETWORK_ERROR", async () => {
    const { adapter } = setup([{ networkFailure: new TypeError("connect ECONNRESET") }]);
    const error = await failureOf(adapter.search(baseRequest));
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.retryable).toBe(true);
  });

  it("classifies an oversized body as RESPONSE_TOO_LARGE", async () => {
    const { adapter } = setup([{ json: tavilySearchSuccess }], { maxResponseBytes: 50 });
    expect((await failureOf(adapter.search(baseRequest))).code).toBe("RESPONSE_TOO_LARGE");
  });
});

describe("page text in results", () => {
  it("puts the summary and then the page text into the snippet the agents quote from", async () => {
    const { adapter } = setup([
      {
        json: {
          results: [
            {
              title: "Thread",
              url: "https://www.reddit.com/r/smallbusiness/comments/abc/thread",
              content: "Short summary.",
              raw_content: "I spend every Sunday reconciling invoices by hand.",
            },
          ],
        },
      },
    ]);
    const [result] = await adapter.search({ ...baseRequest, sourceType: "community" });
    expect(result?.snippet).toBe(
      "Short summary.\nI spend every Sunday reconciling invoices by hand.",
    );
  });
});
