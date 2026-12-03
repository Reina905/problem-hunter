import { describe, expect, it } from "vitest";
import { FixedClock } from "../research/testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../research/testing/in-memory-cache-provider.ts";
import { makeCacheInvalidateHandler, type CacheInvalidateLogEntry } from "./index.ts";

const SECRET = "admin-secret-value-0123456789";
const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function setup() {
  const calls: string[] = [];
  const cache = new InMemoryCacheProvider(new FixedClock(), {
    before: (operation) => calls.push(operation),
    after: () => {},
  });
  const logs: CacheInvalidateLogEntry[] = [];
  const handler = makeCacheInvalidateHandler(
    { cache, settings: { secrets: { cacheAdminSecret: SECRET } } },
    { log: (entry) => logs.push(entry) },
  );
  return { cache, calls, handler, logs };
}

function post(
  body: unknown,
  headers: Record<string, string> = { "x-admin-secret": SECRET },
  options: { raw?: string; contentType?: string | null; method?: string } = {},
): Request {
  const init: RequestInit = {
    method: options.method ?? "POST",
    headers: {
      ...(options.contentType === null
        ? {}
        : { "content-type": options.contentType ?? "application/json" }),
      ...headers,
    },
  };
  if ((options.method ?? "POST") !== "GET") init.body = options.raw ?? JSON.stringify(body);
  return new Request("https://example.test/functions/v1/cache-invalidate", init);
}

const VALID = { mode: "expired", kind: "all" };

describe("cache-invalidate", () => {
  describe("authorization", () => {
    it("invalidates and returns per-kind counts for the right secret", async () => {
      const { handler } = setup();
      const response = await handler(post(VALID));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        mode: "expired",
        deleted: { search: 0, extraction: 0, ai_analysis: 0 },
      });
    });

    it.each([
      ["missing secret", {}],
      ["wrong secret", { "x-admin-secret": "wrong" }],
      ["empty secret", { "x-admin-secret": "" }],
      ["a user JWT alone", { authorization: "Bearer eyJhbGciOi.user.jwt" }],
      [
        "the publishable key alone",
        { authorization: "Bearer sb_publishable_x", apikey: "sb_publishable_x" },
      ],
      [
        "a user JWT with a wrong secret",
        { authorization: "Bearer user.jwt", "x-admin-secret": "no" },
      ],
      ["the worker secret header", { "x-worker-secret": SECRET }],
    ])("answers %s with an identical 403 and touches nothing", async (_name, headers) => {
      const { handler, calls } = setup();
      const baseline = await handler(post(VALID, {}));
      const response = await handler(post(VALID, headers));
      expect(response.status).toBe(403);
      expect(await response.text()).toBe(await baseline.text());
      expect(calls).toEqual([]);
    });

    it("authorizes before the method, content type, and body", async () => {
      const { handler } = setup();
      expect((await handler(post(null, {}, { method: "GET" }))).status).toBe(403);
      expect((await handler(post(null, {}, { contentType: "text/plain", raw: "x" }))).status).toBe(
        403,
      );
      expect((await handler(post(null, {}, { raw: "{bad" }))).status).toBe(403);
    });
  });

  describe("methods, content type, and size", () => {
    it.each(["GET", "PUT", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = setup();
      const response = await handler(post(null, { "x-admin-secret": SECRET }, { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    });

    it("rejects a non-JSON content type with 415", async () => {
      const { handler, calls } = setup();
      const response = await handler(
        post(null, undefined, { contentType: "text/plain", raw: JSON.stringify(VALID) }),
      );
      expect(response.status).toBe(415);
      expect(calls).toEqual([]);
    });

    it("rejects a missing content type with 415", async () => {
      const { handler } = setup();
      const response = await handler(post(null, undefined, { contentType: null, raw: "{}" }));
      expect(response.status).toBe(415);
    });

    it("rejects an oversized body with 413", async () => {
      const { handler, calls } = setup();
      const response = await handler(
        post({ mode: "key", kind: "search", cacheKey: "k".repeat(5000) }),
      );
      expect(response.status).toBe(413);
      expect(calls).toEqual([]);
    });

    it("rejects an oversized streamed body that understates its length", async () => {
      const { handler } = setup();
      const request = new Request("https://example.test/x", {
        method: "POST",
        headers: {
          "x-admin-secret": SECRET,
          "content-type": "application/json",
          "content-length": "5",
        },
        body: JSON.stringify({ pad: "p".repeat(5000) }),
      });
      expect((await handler(request)).status).toBe(413);
    });

    it.each([
      ["malformed JSON", "{bad"],
      ["an empty body", ""],
      ["an unknown mode", JSON.stringify({ mode: "everything" })],
      ["an extra field", JSON.stringify({ ...VALID, extra: 1 })],
      ["a missing kind", JSON.stringify({ mode: "category", category: "x" })],
      [
        "an unsafe cache key",
        JSON.stringify({ mode: "key", kind: "search", cacheKey: "a b'; drop" }),
      ],
      ["a non-UUID session scope", JSON.stringify({ mode: "session_analyses", scope_id: "1" })],
      ["two modes at once", JSON.stringify({ mode: "expired", kind: "all", scope_id: SESSION_ID })],
    ])("rejects %s with a controlled 400", async (_name, raw) => {
      const { handler, calls } = setup();
      const response = await handler(post(null, undefined, { raw }));
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(Object.keys(JSON.parse(text)).sort()).toEqual(["code", "message"]);
      expect(text).not.toMatch(/zod|stack|\.ts/i);
      expect(calls).toEqual([]);
    });
  });

  describe("behavior, audit, and errors", () => {
    it("accepts a session_analyses invalidation and audits mode and counts only", async () => {
      const { handler, logs } = setup();
      const response = await handler(post({ mode: "session_analyses", scope_id: SESSION_ID }));
      expect(response.status).toBe(200);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ event: "cache_invalidated", mode: "session_analyses" });
      expect(JSON.stringify(logs)).not.toContain(SECRET);
    });

    it("never logs the cache key or secret of a key invalidation", async () => {
      const { handler, logs } = setup();
      await handler(post({ mode: "key", kind: "search", cacheKey: "search:private-key" }));
      expect(JSON.stringify(logs)).not.toMatch(/private-key|admin-secret/);
    });

    it("never sends a CORS header, even for a preflight", async () => {
      const { handler } = setup();
      const preflight = await handler(
        new Request("https://example.test/x", {
          method: "OPTIONS",
          headers: { origin: "https://app.example.com" },
        }),
      );
      expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
      const real = await handler(
        post(VALID, { "x-admin-secret": SECRET, origin: "https://app.example.com" }),
      );
      expect(real.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("returns a fixed 500 without internals when the cache fails", async () => {
      const logs: CacheInvalidateLogEntry[] = [];
      const cache = new InMemoryCacheProvider(new FixedClock(), {
        before: (operation) => {
          if (operation === "invalidate") throw new Error("pg password=hunter2 at x.ts:1");
        },
        after: () => {},
      });
      const handler = makeCacheInvalidateHandler(
        { cache, settings: { secrets: { cacheAdminSecret: SECRET } } },
        { log: (entry) => logs.push(entry) },
      );
      const response = await handler(post(VALID));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toMatch(/hunter2|\.ts/);
      expect(logs).toEqual([{ event: "cache_invalidate_failed" }]);
    });
  });
});
