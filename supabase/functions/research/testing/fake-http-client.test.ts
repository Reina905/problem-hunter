import { describe, expect, it } from "vitest";
import { createFakeHttpClient, UnscriptedRequestError } from "./fake-http-client.ts";

const URL_A = "https://api.example.test/a";

describe("Fake_HTTP_Client", () => {
  it("returns the scripted status, headers, and JSON body", async () => {
    const fake = createFakeHttpClient([
      { status: 201, headers: { "x-test": "yes" }, json: { ok: true } },
    ]);
    const response = await fake.client(URL_A);
    expect(response.status).toBe(201);
    expect(response.headers.get("x-test")).toBe("yes");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("defaults to status 200, honors an explicit content type, and sends rawBody verbatim", async () => {
    const fake = createFakeHttpClient([
      { rawBody: "not json", headers: { "content-type": "text/plain" } },
    ]);
    const response = await fake.client(URL_A);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe("not json");
  });

  it("consumes steps in FIFO order and supports script()", async () => {
    const fake = createFakeHttpClient([{ status: 200 }]);
    fake.script({ status: 500 });
    expect(fake.remainingSteps()).toBe(2);
    expect((await fake.client(URL_A)).status).toBe(200);
    expect((await fake.client(URL_A)).status).toBe(500);
    expect(fake.remainingSteps()).toBe(0);
  });

  it("delays the response and rejects with AbortError when the signal aborts first", async () => {
    const fake = createFakeHttpClient([{ delayMs: 200 }, { delayMs: 20 }]);
    const controller = new AbortController();
    const pending = fake.client(URL_A, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });

    const started = Date.now();
    const response = await fake.client(URL_A);
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });

  it("rejects with AbortError when the signal is already aborted", async () => {
    const fake = createFakeHttpClient([{ status: 200 }, { delayMs: 50 }]);
    const signal = AbortSignal.abort();
    await expect(fake.client(URL_A, { signal })).rejects.toMatchObject({ name: "AbortError" });
    await expect(fake.client(URL_A, { signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("throws the scripted network failure", async () => {
    const failure = new TypeError("fetch failed");
    const fake = createFakeHttpClient([{ networkFailure: failure }]);
    await expect(fake.client(URL_A)).rejects.toBe(failure);
  });

  it("returns a redirect with a location header and a default 302 status", async () => {
    const fake = createFakeHttpClient([
      { redirectTo: "https://other.example.test/x" },
      { redirectTo: "https://other.example.test/y", status: 308 },
    ]);
    const first = await fake.client(URL_A, { redirect: "manual" });
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("https://other.example.test/x");
    const second = await fake.client(URL_A);
    expect(second.status).toBe(308);
  });

  it("records method, URL, body, and lowercased header names only", async () => {
    const fake = createFakeHttpClient([{ status: 200 }]);
    await fake.client(URL_A, {
      method: "post",
      headers: { "X-Api-Key": "secret-value-123", Accept: "application/json" },
      body: '{"q":1}',
    });
    expect(fake.requests).toHaveLength(1);
    const [recorded] = fake.requests;
    expect(recorded?.url).toBe(URL_A);
    expect(recorded?.method).toBe("POST");
    expect(recorded?.body).toBe('{"q":1}');
    expect([...(recorded?.headerNames ?? [])].sort()).toEqual(["accept", "x-api-key"]);
    expect(JSON.stringify(recorded)).not.toContain("secret-value-123");
    expect(fake.headerValueForAssertion(0, "x-api-key")).toBe("secret-value-123");
    expect(fake.headerValueForAssertion(0, "missing")).toBeUndefined();
    expect(fake.headerValueForAssertion(5, "x-api-key")).toBeUndefined();
  });

  it("fails an unscripted request and lists it in unscriptedRequests", async () => {
    const fake = createFakeHttpClient([{ status: 200 }]);
    await fake.client(URL_A);
    await expect(fake.client("https://api.example.test/b")).rejects.toBeInstanceOf(
      UnscriptedRequestError,
    );
    expect(fake.requests).toHaveLength(2);
    expect(fake.unscriptedRequests.map((request) => request.url)).toEqual([
      "https://api.example.test/b",
    ]);
  });
});
