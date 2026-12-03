import { describe, expect, it } from "vitest";
import { FixedClock } from "../research/testing/fixed-clock.ts";
import { InMemoryCacheProvider } from "../research/testing/in-memory-cache-provider.ts";
import { makeCacheStatsHandler, type CacheStatsLogEntry } from "./index.ts";

const SECRET = "admin-secret-value-0123456789";
const NOW = new Date("2026-06-15T12:00:00.000Z");

function setup() {
  const cache = new InMemoryCacheProvider(new FixedClock(NOW));
  const logs: CacheStatsLogEntry[] = [];
  const handler = makeCacheStatsHandler(
    { cache, settings: { secrets: { cacheAdminSecret: SECRET } } },
    { now: () => NOW, log: (entry) => logs.push(entry) },
  );
  return { cache, handler, logs };
}

function req(headers: Record<string, string> = {}, query = "", method = "GET"): Request {
  return new Request(`https://example.test/functions/v1/cache-stats${query}`, { method, headers });
}

describe("cache-stats", () => {
  describe("authorization", () => {
    it("returns 200 with per-kind counts and a labeled estimate for the right secret", async () => {
      const { handler } = setup();
      const response = await handler(req({ "x-admin-secret": SECRET }));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.kinds.map((k: { kind: string }) => k.kind)).toEqual([
        "search",
        "extraction",
        "ai_analysis",
      ]);
      expect(body.estimatedSavings.isEstimate).toBe(true);
    });

    it.each([
      ["missing secret", {}],
      ["wrong secret", { "x-admin-secret": "wrong" }],
      ["empty secret", { "x-admin-secret": "" }],
      ["a prefix of the secret", { "x-admin-secret": SECRET.slice(0, 10) }],
      ["a user JWT alone", { authorization: "Bearer eyJhbGciOi.user.jwt" }],
      [
        "the publishable key alone",
        { authorization: "Bearer sb_publishable_x", apikey: "sb_publishable_x" },
      ],
      ["the worker secret header", { "x-worker-secret": SECRET }],
      ["an anonymous credential", { "x-anonymous-credential": SECRET }],
    ])("answers %s with an identical 403", async (_name, headers) => {
      const { handler } = setup();
      const missing = await handler(req({}));
      const response = await handler(req(headers));
      expect(response.status).toBe(403);
      expect(await response.text()).toBe(await missing.text());
    });

    it("rejects a user JWT even when it accompanies a wrong secret", async () => {
      const { handler } = setup();
      const response = await handler(
        req({ authorization: "Bearer user.jwt", "x-admin-secret": "nope" }),
      );
      expect(response.status).toBe(403);
    });

    it("checks the secret before the method and the query", async () => {
      const { handler } = setup();
      expect((await handler(req({}, "?from=garbage", "DELETE"))).status).toBe(403);
    });

    it("never reads the secret from the URL", async () => {
      const { handler } = setup();
      const response = await handler(req({}, `?secret=${SECRET}&x-admin-secret=${SECRET}`));
      expect(response.status).toBe(403);
    });

    it("never touches the cache before authorization", async () => {
      const calls: string[] = [];
      const cache = new InMemoryCacheProvider(new FixedClock(NOW), {
        before: (operation) => calls.push(operation),
        after: () => {},
      });
      const handler = makeCacheStatsHandler(
        { cache, settings: { secrets: { cacheAdminSecret: SECRET } } },
        { log: () => {} },
      );
      await handler(req({ "x-admin-secret": "wrong" }));
      expect(calls).toEqual([]);
    });
  });

  describe("methods and query", () => {
    it.each(["POST", "PUT", "DELETE", "PATCH"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = setup();
      const response = await handler(req({ "x-admin-secret": SECRET }, "", method));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
    });

    it.each([
      "?from=2026-01-01&to=2026-06-15",
      "?from=2026-13-40",
      "?from=2026-06-20&to=2026-06-15",
      "?unknown=1",
      "?from=2026-06-01&from=2026-06-02",
      "?from=not-a-date",
    ])("rejects the range %s with 400", async (query) => {
      const { handler } = setup();
      const response = await handler(req({ "x-admin-secret": SECRET }, query));
      expect(response.status).toBe(400);
    });

    it("accepts a range of exactly 90 days", async () => {
      const { handler } = setup();
      const response = await handler(
        req({ "x-admin-secret": SECRET }, "?from=2026-03-17&to=2026-06-15"),
      );
      expect(response.status).toBe(200);
    });
  });

  describe("headers and errors", () => {
    it("never sends a CORS header, even for a browser origin or preflight", async () => {
      const { handler } = setup();
      for (const request of [
        req({ "x-admin-secret": SECRET, origin: "https://app.example.com" }),
        req({ origin: "https://app.example.com" }),
        req({ origin: "https://app.example.com" }, "", "OPTIONS"),
      ]) {
        const response = await handler(request);
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
        expect(response.headers.get("access-control-allow-methods")).toBeNull();
      }
    });

    it("returns a fixed 500 and a log entry without detail when the cache fails", async () => {
      const logs: CacheStatsLogEntry[] = [];
      const cache = new InMemoryCacheProvider(new FixedClock(NOW), {
        before: (operation) => {
          if (operation === "getStats") throw new Error("pg password=hunter2 stack at x.ts:1");
        },
        after: () => {},
      });
      const handler = makeCacheStatsHandler(
        { cache, settings: { secrets: { cacheAdminSecret: SECRET } } },
        { log: (entry) => logs.push(entry) },
      );
      const response = await handler(req({ "x-admin-secret": SECRET }));
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).not.toMatch(/hunter2|stack|\.ts/);
      expect(JSON.stringify(logs)).not.toMatch(/hunter2|stack|\.ts|admin-secret/);
    });

    it("never echoes the secret in any response", async () => {
      const { handler } = setup();
      for (const request of [
        req({ "x-admin-secret": SECRET }),
        req({ "x-admin-secret": SECRET }, "?bad=1"),
        req({ "x-admin-secret": SECRET }, "", "POST"),
      ]) {
        expect(await (await handler(request)).text()).not.toContain(SECRET);
      }
    });
  });
});
