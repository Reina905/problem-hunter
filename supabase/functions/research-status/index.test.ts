import { RESEARCH_STAGE_NAMES, ProgressViewSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeResearchStatusHandler } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };
const MISSING_ID = "11111111-1111-4111-8111-111111111111";

function setup() {
  const harness = makeTestHarness();
  const logs: RouteLogEntry[] = [];
  const handler = makeResearchStatusHandler(
    {
      useCases: harness,
      readProgressView: async (sessionId) => {
        const session = await harness.repo.findById(sessionId);
        if (session === null) return null;
        return ProgressViewSchema.parse({
          status: session.status,
          currentStageIndex: null,
          activeAgentType: null,
          stages: RESEARCH_STAGE_NAMES.map((stage) => ({ stage, state: "pending" })),
          sourcesFound: 0,
          sourcesReusedFromCache: 0,
          updatedAt: session.updatedAt.toISOString(),
        });
      },
    },
    {
      allowedOrigins: [ORIGIN],
      projectKeys: [ANON_KEY],
      verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
      log: (entry) => logs.push(entry),
      newRequestId: () => "req-1",
      now: () => 0,
    },
  );
  return { harness, handler, logs };
}

function get(id: string | null, headers: Record<string, string> = {}, method = "GET"): Request {
  const url = new URL("https://example.test/functions/v1/research-status");
  if (id !== null) url.searchParams.set("id", id);
  return new Request(url, { method, headers });
}

describe("research-status", () => {
  describe("methods and input", () => {
    it.each(["POST", "PUT", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = setup();
      const response = await handler(get(MISSING_ID, {}, method));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, OPTIONS");
    });

    it("answers preflight for allowed origins only", async () => {
      const { handler } = setup();
      const ok = await handler(get(null, { origin: ORIGIN }, "OPTIONS"));
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await handler(get(null, { origin: "https://evil.example" }, "OPTIONS"));
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });

    it.each([null, "", "not-a-uuid", "1' OR '1'='1", "../../etc/passwd"])(
      "rejects the session id %j with 400",
      async (id) => {
        const { handler } = setup();
        const response = await handler(get(id));
        expect(response.status).toBe(400);
        expect(Object.keys(await response.json()).sort()).toEqual(["code", "message"]);
      },
    );
  });

  describe("authorization matrix", () => {
    it("returns status and progress to the registered owner with the progress topic", async () => {
      const { handler, harness } = setup();
      const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const response = await handler(get(session.id, { authorization: "Bearer token-1" }));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.session.id).toBe(session.id);
      expect(body.progress.stages).toHaveLength(RESEARCH_STAGE_NAMES.length);
      expect(body.progressTopic).toBe(`progress:${session.id}`);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it("returns status to the anonymous owner without a progress topic", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(
        get(created.sessionId, {
          "x-anonymous-credential": created.credential,
          authorization: `Bearer ${ANON_KEY}`,
        }),
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.progressTopic).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("progress:");
    });

    it("answers a foreign user, a foreign anonymous session, and a missing id with the same 404", async () => {
      const { handler, harness } = setup();
      const owned = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const mine = await harness.createAnonymousSession();
      const other = await harness.createAnonymousSession();
      const foreignUser = await handler(get(owned.id, { authorization: "Bearer token-2" }));
      const foreignAnonymous = await handler(
        get(mine.sessionId, { "x-anonymous-credential": other.credential }),
      );
      const userAgainstAnonymous = await handler(
        get(mine.sessionId, { authorization: "Bearer token-2" }),
      );
      const missing = await handler(get(MISSING_ID, { authorization: "Bearer token-2" }));
      const bodies = await Promise.all(
        [foreignUser, foreignAnonymous, userAgainstAnonymous, missing].map(async (r) => {
          expect(r.status).toBe(404);
          return r.text();
        }),
      );
      expect(new Set(bodies).size).toBe(1);
    });

    it("rejects a request with no credential with 401", async () => {
      const { handler, harness } = setup();
      const session = await harness.seedSession();
      expect((await handler(get(session.id))).status).toBe(401);
    });

    it("treats the project key alone as anonymous without a credential (401, not 404)", async () => {
      const { handler, harness } = setup();
      const session = await harness.seedSession();
      const response = await handler(get(session.id, { authorization: `Bearer ${ANON_KEY}` }));
      expect(response.status).toBe(401);
    });

    it("rejects an unknown anonymous credential with 401", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(get(created.sessionId, { "x-anonymous-credential": "guess" }));
      expect(response.status).toBe(401);
    });

    it("rejects an expired anonymous credential with 401", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      harness.clock.advanceSeconds(harness.settings.anonymousSessionTtlSeconds + 1);
      const response = await handler(
        get(created.sessionId, { "x-anonymous-credential": created.credential }),
      );
      expect(response.status).toBe(401);
    });

    it("rejects an invalid token with 401 even when a valid credential is also sent", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(
        get(created.sessionId, {
          authorization: "Bearer forged",
          "x-anonymous-credential": created.credential,
        }),
      );
      expect(response.status).toBe(401);
    });

    it("does not read a credential from the URL", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const url = new URL("https://example.test/functions/v1/research-status");
      url.searchParams.set("id", created.sessionId);
      url.searchParams.set("credential", created.credential);
      url.searchParams.set("x-anonymous-credential", created.credential);
      const response = await handler(new Request(url, { method: "GET" }));
      expect(response.status).toBe(401);
    });
  });

  describe("secrecy", () => {
    it("exposes no credential, hash, owner identifier, or stack trace in any response or log", async () => {
      const { handler, harness, logs } = setup();
      const created = await harness.createAnonymousSession();
      const hash = await harness.hasher.hash(created.credential);
      const owned = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const texts: string[] = [];
      for (const request of [
        get(created.sessionId, { "x-anonymous-credential": created.credential }),
        get(owned.id, { authorization: "Bearer token-1" }),
        get(owned.id, { authorization: "Bearer token-2" }),
        get("bad"),
      ]) {
        texts.push(await (await handler(request)).text());
      }
      const everything = texts.join("\n") + JSON.stringify(logs);
      for (const secret of [
        created.credential,
        hash,
        "token-1",
        "token-2",
        created.anonymousSessionId,
      ]) {
        expect(everything).not.toContain(secret);
      }
      expect(everything).not.toMatch(/stack|\.ts:|node_modules/i);
      expect(logs).toHaveLength(4);
    });

    it("returns a fixed 500 without detail when a collaborator throws", async () => {
      const harness = makeTestHarness();
      const session = await harness.seedSession();
      const handler = makeResearchStatusHandler(
        {
          useCases: harness,
          readProgressView: () => Promise.reject(new Error("pg password=hunter2")),
        },
        {
          allowedOrigins: [],
          verifyAccessToken: () => Promise.resolve("user-1"),
          log: () => {},
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await handler(get(session.id, { authorization: "Bearer t" }));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("hunter2");
    });
  });
});
