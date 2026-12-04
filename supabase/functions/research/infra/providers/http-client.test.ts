import { describe, expect, it } from "vitest";
import { ProviderError } from "../../application/provider-error.ts";
import { createFakeHttpClient } from "../../testing/fake-http-client.ts";
import { ALLOWED_HOSTS, createGuardedHttpClient, type HttpClient } from "./http-client.ts";

const OPTIONS = { timeoutMs: 1000, maxResponseBytes: 1024 };

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("Expected the request to fail");
}

// Feature: provider-integration, Property 3: The outbound host allow-list accepts exactly the four Allowed_Hosts over HTTPS
describe("guarded HTTP client host allow-list", () => {
  const allowedHosts = [...ALLOWED_HOSTS];

  it("holds exactly the four Allowed_Hosts", () => {
    expect([...allowedHosts].sort()).toEqual([
      "api.groq.com",
      "api.tavily.com",
      "api.worldbank.org",
      "generativelanguage.googleapis.com",
    ]);
  });

  const accepted: string[] = allowedHosts.flatMap((host) => [
    `https://${host}/v1/path?q=1`,
    `https://${host}`,
  ]);

  const rejected: string[] = allowedHosts.flatMap((host) => [
    `http://${host}/v1/path`,
    `https://${host}:8443/v1/path`,
    `http://${host}:443/v1/path`,
    `https://sub.${host}/v1/path`,
    `https://evil.example/${host}/v1/path`,
    `https://${host}.evil.example/v1/path`,
    `https://evil.example/?next=https://${host}/`,
    `https://${host}@evil.example/`,
    `https://${host}.`,
    `https://${host.toUpperCase()}.`,
    `https://${host}./v1/path`,
    `ftp://${host}/file`,
  ]);

  it.each(accepted)("sends a request for %s", async (url) => {
    const fake = createFakeHttpClient([{ json: { ok: true } }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const result = await guarded.requestJson(url, { method: "GET" }, "tavily", "test");
    expect(result.status).toBe(200);
    expect(fake.requests).toHaveLength(1);
  });

  it("accepts an uppercase hostname because URL parsing lowercases it", async () => {
    const fake = createFakeHttpClient([{ json: { ok: true } }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    await guarded.requestJson("https://API.TAVILY.COM/search", {}, "tavily", "test");
    expect(fake.requests).toHaveLength(1);
  });

  it.each(rejected)("rejects %s with UNSAFE_URL and records no request", async (url) => {
    const fake = createFakeHttpClient([{ json: { ok: true } }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "test"));
    expect(error.code).toBe("UNSAFE_URL");
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects an unparseable URL with UNSAFE_URL", async () => {
    const fake = createFakeHttpClient();
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const error = await failureOf(guarded.requestJson("not a url", {}, "gemini", "test"));
    expect(error.code).toBe("UNSAFE_URL");
    expect(fake.requests).toHaveLength(0);
  });
});

describe("guarded HTTP client transport behavior", () => {
  const url = "https://api.tavily.com/search";

  it.each([301, 302, 303, 307, 308] as const)(
    "treats redirect status %i as INVALID_RESPONSE",
    async (status) => {
      const fake = createFakeHttpClient([{ redirectTo: "https://evil.example/", status }]);
      const guarded = createGuardedHttpClient(fake.client, OPTIONS);
      const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
      expect(error.code).toBe("INVALID_RESPONSE");
    },
  );

  it("sends the request with manual redirect handling", async () => {
    let seenRedirect: string | undefined;
    const raw: HttpClient = (_url, init) => {
      seenRedirect = init?.redirect;
      return Promise.resolve(
        new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
      );
    };
    await createGuardedHttpClient(raw, OPTIONS).requestJson(url, {}, "tavily", "search");
    expect(seenRedirect).toBe("manual");
  });

  it("raises TIMEOUT when the response arrives after timeoutMs", async () => {
    const fake = createFakeHttpClient([{ json: {}, delayMs: 500 }]);
    const guarded = createGuardedHttpClient(fake.client, { timeoutMs: 20, maxResponseBytes: 1024 });
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
    expect(error.code).toBe("TIMEOUT");
    expect(error.retryable).toBe(true);
  });

  it("raises NETWORK_ERROR when the client rejects", async () => {
    const fake = createFakeHttpClient([{ networkFailure: new TypeError("connection reset") }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
    expect(error.code).toBe("NETWORK_ERROR");
  });

  it("raises RESPONSE_TOO_LARGE without reading the rest of the stream", async () => {
    let pulls = 0;
    let cancelled = false;
    const chunk = new Uint8Array(400).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const raw: HttpClient = () =>
      Promise.resolve(
        new Response(stream, { status: 200, headers: { "content-type": "application/json" } }),
      );
    const guarded = createGuardedHttpClient(raw, { timeoutMs: 1000, maxResponseBytes: 1000 });
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
    expect(error.code).toBe("RESPONSE_TOO_LARGE");
    expect(cancelled).toBe(true);
    // 3 chunks exceed 1000 bytes; the stream is endless, so a bounded pull count proves reading stopped.
    expect(pulls).toBeLessThanOrEqual(5);
  });

  it("accepts a body exactly at the cap", async () => {
    const body = JSON.stringify({ pad: "x".repeat(100) });
    const fake = createFakeHttpClient([
      { rawBody: body, headers: { "content-type": "application/json" } },
    ]);
    const guarded = createGuardedHttpClient(fake.client, {
      timeoutMs: 1000,
      maxResponseBytes: new TextEncoder().encode(body).byteLength,
    });
    const result = await guarded.requestJson(url, {}, "tavily", "search");
    expect(result.json).toEqual({ pad: "x".repeat(100) });
  });

  it("raises INVALID_RESPONSE for a 2xx response with a non-JSON content type", async () => {
    const fake = createFakeHttpClient([
      { rawBody: "{}", headers: { "content-type": "text/html" } },
    ]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("raises INVALID_RESPONSE for a 2xx response with invalid JSON", async () => {
    const fake = createFakeHttpClient([
      { rawBody: "{not json", headers: { "content-type": "application/json" } },
    ]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const error = await failureOf(guarded.requestJson(url, {}, "tavily", "search"));
    expect(error.code).toBe("INVALID_RESPONSE");
  });

  it("returns status, headers and parsed JSON for a 2xx JSON response", async () => {
    const fake = createFakeHttpClient([{ json: { results: [] }, headers: { "x-test": "1" } }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const result = await guarded.requestJson(url, {}, "tavily", "search");
    expect(result.status).toBe(200);
    expect(result.headers.get("x-test")).toBe("1");
    expect(result.json).toEqual({ results: [] });
  });

  it("returns status and headers for a non-2xx response with a non-JSON body without raising", async () => {
    const fake = createFakeHttpClient([
      {
        status: 503,
        rawBody: "<html>down</html>",
        headers: { "content-type": "text/html", "retry-after": "7" },
      },
    ]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const result = await guarded.requestJson(url, {}, "tavily", "search");
    expect(result.status).toBe(503);
    expect(result.headers.get("retry-after")).toBe("7");
    expect(result.json).toBeUndefined();
  });

  it("returns the parsed JSON of a non-2xx JSON response", async () => {
    const fake = createFakeHttpClient([{ status: 429, json: { error: "slow down" } }]);
    const guarded = createGuardedHttpClient(fake.client, OPTIONS);
    const result = await guarded.requestJson(url, {}, "tavily", "search");
    expect(result.status).toBe(429);
    expect(result.json).toEqual({ error: "slow down" });
  });
});
