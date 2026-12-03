import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import { createFakeHttpClient, type ScriptedStep } from "../../testing/fake-http-client.ts";
import failedResult from "../../testing/fixtures/tavily-extract-failed-result.json";
import missingEntry from "../../testing/fixtures/tavily-extract-missing-entry.json";
import schemaMismatch from "../../testing/fixtures/tavily-extract-schema-mismatch.json";
import success from "../../testing/fixtures/tavily-extract-success.json";
import { createGuardedHttpClient } from "./http-client.ts";
import { makeTavilyExtractionAdapter } from "./tavily-extraction-adapter.ts";

const API_KEY = "test-search-key-0000";
const URL_UNDER_TEST = "https://example.com/blog/invoicing-pain";
const FIXED_NOW = new Date("2026-01-02T03:04:05.000Z");

function configuration(maxContentChars: number): ProviderConfiguration {
  return {
    llm: { provider: "gemini", apiKey: "unused-llm-key", model: "test-model", timeoutMs: 1000 },
    search: { provider: "tavily", apiKey: API_KEY, timeoutMs: 1000 },
    extraction: { timeoutMs: 1000, maxContentChars },
    economicData: { timeoutMs: 1000 },
    maxResponseBytes: 1_000_000,
    llmMaxInputChars: 1000,
    llmMaxOutputTokens: 100,
  };
}

interface HarnessOptions {
  readonly maxContentChars?: number;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

function harness(steps: readonly ScriptedStep[], options: HarnessOptions = {}) {
  const fake = createFakeHttpClient(steps);
  const guarded = createGuardedHttpClient(fake.client, {
    timeoutMs: options.timeoutMs ?? 1000,
    maxResponseBytes: options.maxResponseBytes ?? 1_000_000,
  });
  const adapter = makeTavilyExtractionAdapter(
    configuration(options.maxContentChars ?? 1000),
    guarded,
    {
      now: () => FIXED_NOW,
    },
  );
  return { fake, adapter };
}

function extractResponse(rawContent: string, url: string = URL_UNDER_TEST) {
  return { results: [{ url, raw_content: rawContent }], failed_results: [] };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("Expected the extraction to fail");
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

// Independent re-statement of the control-character rule: Cc except tab, LF, CR.
function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  const isCc = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  return isCc && code !== 0x09 && code !== 0x0a && code !== 0x0d;
}
const hasStrayControl = (text: string): boolean => [...text].some(isControl);
const stripExpected = (text: string): string => [...text].filter((c) => !isControl(c)).join("");

async function extractText(raw: string, maxContentChars: number) {
  const { adapter } = harness([{ json: extractResponse(raw) }], { maxContentChars });
  return adapter.extract({ url: URL_UNDER_TEST });
}

// Feature: provider-integration, Property 11: Extracted content normalization truncates, flags, and hashes the stored text correctly
describe("Tavily_Extraction_Adapter content normalization", () => {
  // **Validates: Requirements 11.2, 11.3, 11.4, 11.5, 11.6, 11.7**
  const LIMIT = 20;
  const cases: ReadonlyArray<{ name: string; raw: string; expectTruncated: boolean }> = [
    { name: "under the limit", raw: "short text", expectTruncated: false },
    { name: "exactly at the limit", raw: "a".repeat(LIMIT), expectTruncated: false },
    { name: "one over the limit", raw: "a".repeat(LIMIT + 1), expectTruncated: true },
    { name: "far over the limit", raw: "b".repeat(LIMIT * 10), expectTruncated: true },
    {
      name: "control characters mixed with ordinary whitespace, under the limit",
      raw: "a\u0000b\tc\nd\re\u0007f \u007fg\u009fh",
      expectTruncated: false,
    },
    {
      name: "control characters removed so the stripped text lands exactly at the limit",
      raw: `${"x".repeat(LIMIT)}\u0000\u0001\u0002`,
      expectTruncated: false,
    },
    {
      name: "control characters present while the stripped text exceeds the limit",
      raw: `\u0000${"y\n".repeat(LIMIT)}\u0008`,
      expectTruncated: true,
    },
    {
      name: "a multi-byte character over the limit",
      raw: "é".repeat(LIMIT + 5),
      expectTruncated: true,
    },
  ];

  it.each(cases)("normalizes text $name", async ({ raw, expectTruncated }) => {
    const result = await extractText(raw, LIMIT);
    const stripped = stripExpected(raw);

    expect(result.text.length).toBeLessThanOrEqual(LIMIT);
    expect(hasStrayControl(result.text)).toBe(false);
    expect(result.truncated).toBe(stripped.length > LIMIT);
    expect(result.truncated).toBe(expectTruncated);
    expect(stripped.startsWith(result.text)).toBe(true);
    if (!expectTruncated) expect(result.text).toBe(stripped);
    expect(result.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.contentHash).toBe(sha256Hex(result.text));
  });

  it("keeps tab, newline, and carriage return", async () => {
    const result = await extractText("a\tb\nc\rd", LIMIT);
    expect(result.text).toBe("a\tb\nc\rd");
  });

  it("hashes the stored (truncated) text, not the raw text", async () => {
    const raw = "z".repeat(LIMIT + 10);
    const result = await extractText(raw, LIMIT);
    expect(result.contentHash).toBe(sha256Hex("z".repeat(LIMIT)));
    expect(result.contentHash).not.toBe(sha256Hex(raw));
  });

  it("never splits a surrogate pair when truncating", async () => {
    const result = await extractText("😀".repeat(LIMIT), LIMIT);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(LIMIT);
    expect(result.text).toBe("😀".repeat(LIMIT / 2));
  });

  it("returns the normalized value for the success fixture", async () => {
    const { adapter, fake } = harness([{ json: success }]);
    const result = await adapter.extract({ url: URL_UNDER_TEST });
    expect(fake.requests).toHaveLength(1);
    expect(result).toEqual({
      url: URL_UNDER_TEST,
      host: "example.com",
      text: success.results[0]!.raw_content,
      contentHash: sha256Hex(success.results[0]!.raw_content),
      truncated: false,
      provider: "tavily",
      extractedAt: FIXED_NOW.toISOString(),
    });
  });

  it("accepts a response that echoes a normalized form of the URL", async () => {
    const { adapter } = harness([
      { json: extractResponse("body", "https://EXAMPLE.com/blog/invoicing-pain") },
    ]);
    const result = await adapter.extract({ url: URL_UNDER_TEST });
    expect(result.text).toBe("body");
    expect(result.url).toBe(URL_UNDER_TEST);
  });
});

// Feature: provider-integration, Property 12: The content hash discriminates
describe("Tavily_Extraction_Adapter content hash", () => {
  // **Validates: Requirements 11.8, 11.9**
  const equalPairs: ReadonlyArray<readonly [string, string]> = [
    ["x", "x"],
    ["same ascii text", "same ascii text"],
    ["multi-byte é 日本語 😀", "multi-byte é 日本語 😀"],
    ["trailing space ", "trailing space "],
  ];
  const differentPairs: ReadonlyArray<readonly [string, string]> = [
    ["ascii text a", "ascii text b"],
    ["multi-byte é", "multi-byte e"],
    ["multi-byte é", "multi-byte è"],
    ["日本語", "日本誤"],
    ["trailing whitespace", "trailing whitespace "],
    ["trailing newline", "trailing newline\n"],
    ["case", "Case"],
  ];

  it.each(equalPairs)("gives equal hashes for equal texts %j", async (first, second) => {
    const [a, b] = await Promise.all([extractText(first, 1000), extractText(second, 1000)]);
    expect(a.contentHash).toBe(b.contentHash);
  });

  it.each(differentPairs)("gives different hashes for %j and %j", async (first, second) => {
    const [a, b] = await Promise.all([extractText(first, 1000), extractText(second, 1000)]);
    expect(a.text).toBe(first);
    expect(b.text).toBe(second);
    expect(a.contentHash).not.toBe(b.contentHash);
  });
});

describe("Tavily_Extraction_Adapter request construction", () => {
  // **Validates: Requirements 6.7, 15.1**
  it("posts to the Tavily Extract endpoint with the credential only in the Authorization header", async () => {
    const { adapter, fake } = harness([{ json: success }]);
    await adapter.extract({ url: URL_UNDER_TEST });

    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    const url = new URL(request.url);
    expect(request.method).toBe("POST");
    expect(url.protocol).toBe("https:");
    expect(url.host).toBe("api.tavily.com");
    expect(url.pathname).toBe("/extract");
    expect(url.search).toBe("");

    expect(fake.headerValueForAssertion(0, "authorization")).toBe(`Bearer ${API_KEY}`);
    expect(fake.headerValueForAssertion(0, "content-type")).toBe("application/json");
    expect(request.url).not.toContain(API_KEY);
    expect(request.body).not.toContain(API_KEY);

    expect(JSON.parse(request.body ?? "null")).toEqual({
      urls: [URL_UNDER_TEST],
      include_images: false,
    });
  });
});

describe("Tavily_Extraction_Adapter rejected requests", () => {
  // **Validates: Requirements 6.7, 15.1**
  const rejectedUrls = [
    "http://localhost/admin",
    "http://127.0.0.1/",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/internal",
    "https://user:pass@example.com/",
    "https://example.com:8443/",
    "ftp://example.com/file",
    "javascript:alert(1)",
    "not a url",
    "https://intranet/",
    "https://service.internal/",
  ];

  it.each(rejectedUrls)("rejects %s with UNSAFE_URL and sends no request", async (url) => {
    const { adapter, fake } = harness([{ json: success }]);
    const error = await failureOf(adapter.extract({ url }));
    expect(error.code).toBe("UNSAFE_URL");
    expect(error.provider).toBe("tavily");
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects a non-string URL with UNSAFE_URL and sends no request", async () => {
    const { adapter, fake } = harness([{ json: success }]);
    const error = await failureOf(adapter.extract({ url: 42 as unknown as string }));
    expect(error.code).toBe("UNSAFE_URL");
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects an extra request field with INVALID_REQUEST and sends no request", async () => {
    const { adapter, fake } = harness([{ json: success }]);
    const error = await failureOf(
      adapter.extract({ url: URL_UNDER_TEST, extra: true } as unknown as { url: string }),
    );
    expect(error.code).toBe("INVALID_REQUEST");
    expect(fake.requests).toHaveLength(0);
  });
});

describe("Tavily_Extraction_Adapter response handling", () => {
  // **Validates: Requirements 11.2, 11.3, 15.2**
  it("raises CONTENT_BLOCKED for a failed result", async () => {
    const { adapter } = harness([{ json: failedResult }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("CONTENT_BLOCKED");
  });

  it.each([
    ["an empty string", ""],
    ["whitespace only", "  \n\t \r\n"],
    ["control characters only", "\u0000\u0001\u007f"],
    ["control characters and whitespace only", "\u0000 \n\u0008"],
  ])("raises CONTENT_BLOCKED for %s", async (_name, raw) => {
    const { adapter } = harness([{ json: extractResponse(raw) }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("CONTENT_BLOCKED");
  });

  it("raises INVALID_RESPONSE when the URL is missing from both arrays", async () => {
    const { adapter } = harness([{ json: missingEntry }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for an empty result with no failed entry", async () => {
    const { adapter } = harness([{ json: { results: [], failed_results: [] } }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for a body that fails the response schema", async () => {
    const { adapter } = harness([{ json: schemaMismatch }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });
});

describe("Tavily_Extraction_Adapter shared failure scenarios", () => {
  // **Validates: Requirements 15.1, 15.2**
  const statusCases: ReadonlyArray<{
    status: number;
    headers?: Record<string, string>;
    code: ProviderErrorCode;
    retryAfterSeconds?: number;
  }> = [
    { status: 400, code: "INVALID_REQUEST" },
    { status: 401, code: "AUTHENTICATION_FAILED" },
    { status: 402, code: "INVALID_REQUEST" },
    { status: 403, code: "AUTHENTICATION_FAILED" },
    { status: 404, code: "INVALID_REQUEST" },
    { status: 429, code: "RATE_LIMITED" },
    { status: 429, headers: { "retry-after": "17" }, code: "RATE_LIMITED", retryAfterSeconds: 17 },
    { status: 432, code: "QUOTA_EXCEEDED" },
    { status: 433, code: "QUOTA_EXCEEDED" },
    { status: 500, code: "UNAVAILABLE" },
    { status: 503, code: "UNAVAILABLE" },
  ];

  it.each(statusCases)(
    "maps status $status (headers $headers) to $code",
    async ({ status, headers, code, retryAfterSeconds }) => {
      const { adapter, fake } = harness([{ status, headers, json: { detail: "error" } }]);
      const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
      expect(error.code).toBe(code);
      expect(error.provider).toBe("tavily");
      expect(error.retryAfterSeconds).toBe(retryAfterSeconds);
      expect(fake.requests).toHaveLength(1);
    },
  );

  it("raises INVALID_RESPONSE for a redirect", async () => {
    const { adapter } = harness([{ redirectTo: "https://example.com/elsewhere" }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("raises TIMEOUT when the provider does not answer in time", async () => {
    const { adapter } = harness([{ json: success, delayMs: 500 }], { timeoutMs: 20 });
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("TIMEOUT");
  });

  it("raises NETWORK_ERROR for a network failure", async () => {
    const { adapter } = harness([{ networkFailure: new TypeError("connect ECONNREFUSED") }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("NETWORK_ERROR");
  });

  it("raises RESPONSE_TOO_LARGE for an oversized body", async () => {
    const { adapter } = harness([{ json: extractResponse("q".repeat(5000)) }], {
      maxResponseBytes: 512,
    });
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("RESPONSE_TOO_LARGE");
  });

  it("raises INVALID_RESPONSE for a non-JSON body", async () => {
    const { adapter } = harness([
      { rawBody: "<html>nope</html>", headers: { "content-type": "text/html" } },
    ]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for a malformed JSON body", async () => {
    const { adapter } = harness([
      { rawBody: '{"results": [', headers: { "content-type": "application/json" } },
    ]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("does not leak the credential or response content through the error", async () => {
    const { adapter } = harness([{ status: 401, json: { detail: "secret-provider-detail" } }]);
    const error = await failureOf(adapter.extract({ url: URL_UNDER_TEST }));
    const serialized = JSON.stringify(error) + error.message;
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toContain("secret-provider-detail");
  });
});
