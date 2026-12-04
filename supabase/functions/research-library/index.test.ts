import { LibraryPageSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { encodeLibraryCursor } from "../research/application/library-cursor.ts";
import { makeListResearchLibrary } from "../research/application/use-cases/list-research-library.ts";
import { InMemoryResearchLibraryReader } from "../research/testing/in-memory-research-library-reader.ts";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import {
  ANON_KEY,
  asUser,
  ORIGIN,
  requestFor,
  TOKENS,
} from "../_shared/results-route.test-support.ts";
import type { ResultsRouteOptions } from "../_shared/results-route.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeResearchLibraryHandler } from "./index.ts";

const ROUTE = "research-library";
const PAGE_MAX = 5;

/** Feature: application, Property 7: the routes expose only the owner's data and fail safely. */
async function setup() {
  const harness = makeTestHarness();
  const reader = new InMemoryResearchLibraryReader();
  const listResearchLibrary = makeListResearchLibrary({
    reader,
    settings: { libraryPageSizeMax: PAGE_MAX },
  });
  const logs: RouteLogEntry[] = [];
  const options: ResultsRouteOptions = {
    allowedOrigins: [ORIGIN],
    projectKeys: [ANON_KEY],
    verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
    log: (entry) => logs.push(entry),
    newRequestId: () => "req-1",
    now: () => 0,
  };
  const handler = makeResearchLibraryHandler({ listResearchLibrary }, options);
  const call = (query: string, headers: Record<string, string> = {}, method = "GET") =>
    handler(requestFor(ROUTE, query, headers, method));

  /** Seeds into the repository and the reader one second apart so the order is fixed. */
  async function seed(userId: string, isSaved = false) {
    harness.clock.advanceSeconds(1);
    const session = await harness.seedSession({ owner: { kind: "user", userId }, isSaved });
    reader.add(session);
    return session;
  }
  return { harness, reader, logs, call, seed };
}

async function page(response: Response) {
  expect(response.status).toBe(200);
  return LibraryPageSchema.parse(await response.json());
}

describe("research-library route", () => {
  describe("authentication", () => {
    it("answers 401 AUTHENTICATION_REQUIRED for every caller that is not a verified user", async () => {
      const { harness, call, seed } = await setup();
      await seed("user-1");
      const anonymous = await harness.createAnonymousSession();
      const attempts: Record<string, string>[] = [
        {},
        { authorization: `Bearer ${ANON_KEY}` },
        { "x-anonymous-credential": anonymous.credential },
        { authorization: `Bearer ${ANON_KEY}`, "x-anonymous-credential": anonymous.credential },
        { authorization: "Bearer forged" },
        { authorization: "Basic abc" },
        { authorization: "Bearer forged", "x-anonymous-credential": anonymous.credential },
      ];
      for (const headers of attempts) {
        const response = await call("limit=5", headers);
        expect(response.status).toBe(401);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({
          code: "AUTHENTICATION_REQUIRED",
          message: expect.any(String),
        });
      }
    });

    it("never reads identity from the URL", async () => {
      const { call, seed } = await setup();
      await seed("user-1");
      for (const extra of ["userId=user-1", "credential=abc", "token=token-1"]) {
        expect((await call(`limit=5&${extra}`, asUser())).status).toBe(400);
      }
    });
  });

  describe("query validation", () => {
    it("rejects unknown, repeated, missing, and malformed parameters with VALIDATION_FAILED", async () => {
      const { call } = await setup();
      const queries = [
        "",
        "saved=true",
        "limit=5&unexpected=1",
        "limit=5&limit=5",
        "limit=5&saved=true&saved=true",
        "limit=5&cursor=a&cursor=a",
        "limit=5&__proto__=x",
        "limit=0",
        "limit=-1",
        "limit=1.5",
        "limit=abc",
        "limit=%205",
        `limit=${PAGE_MAX + 1}`,
        "limit=99999",
        "limit=5&saved=false",
        "limit=5&saved=1",
        "limit=5&saved=",
        "limit=5&cursor=",
        `limit=5&cursor=${"a".repeat(201)}`,
        "limit=5&cursor=not%20a%20cursor!",
        "limit=1%27%20OR%20%271%27%3D%271",
      ];
      for (const query of queries) {
        const response = await call(query, asUser());
        expect(response.status, query.slice(0, 60)).toBe(400);
        const body: unknown = await response.json();
        expect(Object.keys(body as object).sort()).toEqual(["code", "message"]);
        expect(body).toMatchObject({ code: "VALIDATION_FAILED" });
      }
    });

    it("rejects a malformed and an altered cursor, and echoes nothing", async () => {
      const { call, seed } = await setup();
      await seed("user-1");
      const valid = encodeLibraryCursor({ createdAt: "2025-01-01T00:00:00.000000Z", id: "abc" });
      const altered = `${valid.slice(0, -2)}${valid.endsWith("AA") ? "BB" : "AA"}`;
      for (const cursor of ["zzzz", altered]) {
        const response = await call(`limit=5&cursor=${cursor}`, asUser());
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain(cursor);
      }
    });
  });

  describe("methods", () => {
    it.each(["POST", "PUT", "PATCH", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { call } = await setup();
      const response = await call("limit=5", asUser(), method);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, OPTIONS");
    });

    it("answers preflight for allowed origins only", async () => {
      const { call } = await setup();
      const ok = await call("", { origin: ORIGIN }, "OPTIONS");
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await call("", { origin: "https://evil.example" }, "OPTIONS");
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  describe("reading", () => {
    it("returns the user's sessions newest first with the response headers", async () => {
      const { call, seed } = await setup();
      const first = await seed("user-1");
      const second = await seed("user-1");
      const response = await call("limit=5", asUser());
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const body = await page(response);
      expect(body.items.map((item) => item.id)).toEqual([second.id, first.id]);
      expect(body.nextCursor).toBeNull();
    });

    it("returns an empty page for a user without sessions", async () => {
      const { call } = await setup();
      expect(await page(await call("limit=5", asUser()))).toEqual({ items: [], nextCursor: null });
    });

    it("pages without gaps or repeats by following the cursor", async () => {
      const { call, seed } = await setup();
      const ids = [(await seed("user-1")).id, (await seed("user-1")).id, (await seed("user-1")).id];
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 5; guard += 1) {
        const query: string =
          cursor === null ? "limit=2" : `limit=2&cursor=${encodeURIComponent(cursor)}`;
        const body = await page(await call(query, asUser()));
        seen.push(...body.items.map((item) => item.id));
        cursor = body.nextCursor;
        if (cursor === null) break;
      }
      expect(seen).toEqual([...ids].reverse());
    });

    it("returns only saved sessions with saved=true", async () => {
      const { call, seed } = await setup();
      const kept = await seed("user-1", true);
      await seed("user-1", false);
      const saved = await page(await call("limit=5&saved=true", asUser()));
      expect(saved.items.map((item) => item.id)).toEqual([kept.id]);
      expect((await page(await call("limit=5", asUser()))).items).toHaveLength(2);
    });

    it("isolates users from each other and from Anonymous_Sessions", async () => {
      const { harness, reader, call, seed } = await setup();
      const mine = await seed("user-1");
      const theirs = await seed("user-2");
      const anonymous = await harness.createAnonymousSession();
      const anonymousSession = await harness.repo.findById(anonymous.sessionId);
      if (anonymousSession === null) throw new Error("fixture: anonymous session missing");
      reader.add(anonymousSession);

      const own = await page(await call("limit=5", asUser("token-1")));
      const other = await page(await call("limit=5", asUser("token-2")));

      expect(own.items.map((item) => item.id)).toEqual([mine.id]);
      expect(other.items.map((item) => item.id)).toEqual([theirs.id]);
    });
  });

  describe("secrecy", () => {
    it("leaks no owner, credential, hash, or internal text in any body, and logs once per request", async () => {
      const { harness, logs, call, seed } = await setup();
      await seed("user-1", true);
      const anonymous = await harness.createAnonymousSession();
      const hash = await harness.hasher.hash(anonymous.credential);
      const requests: [string, Record<string, string>][] = [
        ["limit=5", asUser()],
        ["limit=5&saved=true", asUser()],
        ["limit=5", { "x-anonymous-credential": anonymous.credential }],
        ["limit=5", {}],
        ["limit=bad", asUser()],
        ["limit=5", asUser("token-2")],
      ];
      const texts: string[] = [];
      for (const [query, headers] of requests)
        texts.push(await (await call(query, headers)).text());
      const everything = texts.join("\n") + JSON.stringify(logs);

      for (const secret of [anonymous.credential, anonymous.anonymousSessionId, hash, "token-1"]) {
        expect(everything).not.toContain(secret);
      }
      expect(texts[0]).not.toMatch(/owner|userId|user-1|anonymous|credential|hash|checkpoint/i);
      expect(everything).not.toMatch(/\.ts:\d+|node_modules|SELECT |service_role|stack/i);
      expect(logs).toHaveLength(requests.length);
      for (const entry of logs) {
        expect(Object.keys(entry).sort()).toEqual([
          "durationMs",
          "event",
          "requestId",
          "route",
          "status",
        ]);
        expect(entry.route).toBe(ROUTE);
      }
    });
  });
});
