// Feature: application, Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically
import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeResearchSaveHandler } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };
const MISSING_ID = "11111111-1111-4111-8111-111111111111";

function setup() {
  const harness = makeTestHarness();
  const logs: RouteLogEntry[] = [];
  const handler = makeResearchSaveHandler(
    { saveResearchSession: harness.saveResearchSession },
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

function post(
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
  contentType: string | null = "application/json",
): Request {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return new Request("https://example.test/functions/v1/research-save", {
    method,
    headers: { ...(contentType === null ? {} : { "content-type": contentType }), ...headers },
    ...(method === "GET" || method === "HEAD" ? {} : { body: raw }),
  });
}

const asUser = (token: string, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${token}`,
  ...extra,
});

describe("research-save", () => {
  describe("methods and body", () => {
    it.each(["GET", "PUT", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = setup();
      const response = await handler(post({ sessionId: MISSING_ID }, asUser("token-1"), method));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
    });

    it("answers preflight for allowed origins only", async () => {
      const { handler } = setup();
      const ok = await handler(post("", { origin: ORIGIN }, "OPTIONS"));
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await handler(post("", { origin: "https://evil.example" }, "OPTIONS"));
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });

    it.each([
      ["no field", {}],
      ["a non-uuid id", { sessionId: "not-a-uuid" }],
      ["an extra field", { sessionId: MISSING_ID, ownerId: "user-2" }],
      ["a credential in the body", { sessionId: MISSING_ID, anonymousCredential: "x" }],
      ["a non-object", [MISSING_ID]],
      ["malformed json", "{nope"],
    ])("rejects %s with 400 and echoes nothing", async (_name, body) => {
      const { handler } = setup();
      const response = await handler(post(body, asUser("token-1")));
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(Object.keys(JSON.parse(text)).sort()).toEqual(["code", "message"]);
      expect(text).not.toContain("user-2");
    });

    it("rejects a body over 1024 bytes with 413", async () => {
      const { handler } = setup();
      const response = await handler(
        post({ sessionId: MISSING_ID, pad: "x".repeat(2000) }, asUser("token-1")),
      );
      expect(response.status).toBe(413);
      expect((await response.json()).code).toBe("PAYLOAD_TOO_LARGE");
    });

    it("rejects a non-JSON media type with 415", async () => {
      const { handler } = setup();
      const response = await handler(
        post({ sessionId: MISSING_ID }, asUser("token-1"), "POST", "text/plain"),
      );
      expect(response.status).toBe(415);
      expect((await response.json()).code).toBe("UNSUPPORTED_MEDIA_TYPE");
    });
  });

  describe("principal", () => {
    it("rejects an anonymous caller with 401 AUTHENTICATION_REQUIRED and changes nothing", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(
        post(
          { sessionId: created.sessionId },
          { authorization: `Bearer ${ANON_KEY}`, "x-anonymous-credential": created.credential },
        ),
      );
      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("AUTHENTICATION_REQUIRED");
      const stored = await harness.repo.findById(created.sessionId);
      expect(stored?.owner).toEqual(created.owner);
      expect(stored?.isSaved).toBe(false);
    });

    it("rejects a request without any credential and an invalid token with 401", async () => {
      const { handler } = setup();
      const none = await handler(post({ sessionId: MISSING_ID }));
      const forged = await handler(post({ sessionId: MISSING_ID }, asUser("forged")));
      expect(none.status).toBe(401);
      expect(forged.status).toBe(401);
      expect((await forged.json()).code).toBe("AUTHENTICATION_REQUIRED");
    });

    it("does not read a credential from the body or the URL", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const url = new URL("https://example.test/functions/v1/research-save");
      url.searchParams.set("credential", created.credential);
      const response = await handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...asUser("token-1") },
          body: JSON.stringify({ sessionId: created.sessionId }),
        }),
      );
      expect(response.status).toBe(404);
      expect((await harness.repo.findById(created.sessionId))?.owner).toEqual(created.owner);
    });
  });

  describe("saving", () => {
    it("saves a session the user owns and returns the Session_View", async () => {
      const { handler, harness } = setup();
      const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const response = await handler(post({ sessionId: session.id }, asUser("token-1")));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const body = await response.json();
      expect(Object.keys(body)).toEqual(["session"]);
      expect(body.session.id).toBe(session.id);
      expect(body.session.isSaved).toBe(true);
    });

    it("answers a repeated save with 409 ALREADY_SAVED and changes no stored value", async () => {
      const { handler, harness } = setup();
      const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const first = await handler(post({ sessionId: session.id }, asUser("token-1")));
      expect(first.status).toBe(200);
      const stored = await harness.repo.findById(session.id);
      harness.clock.advanceSeconds(60);
      const second = await handler(post({ sessionId: session.id }, asUser("token-1")));
      expect(second.status).toBe(409);
      expect(await second.json()).toEqual({
        code: "ALREADY_SAVED",
        message: "This project was already saved.",
      });
      expect(await harness.repo.findById(session.id)).toEqual(stored);
    });

    it("transfers an anonymous session to the user with the credential and saves it", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(
        post(
          { sessionId: created.sessionId },
          asUser("token-1", { "x-anonymous-credential": created.credential }),
        ),
      );
      expect(response.status).toBe(200);
      expect((await response.json()).session.isSaved).toBe(true);
      const stored = await harness.repo.findById(created.sessionId);
      expect(stored?.owner).toEqual({ kind: "user", userId: "user-1" });
      // Repeating the transfer is rejected: the project is already saved.
      const again = await handler(
        post(
          { sessionId: created.sessionId },
          asUser("token-1", { "x-anonymous-credential": created.credential }),
        ),
      );
      expect(again.status).toBe(409);
      expect((await again.json()).code).toBe("ALREADY_SAVED");
    });

    it("answers a user-owned session with a stale credential header with 200", async () => {
      const { handler, harness } = setup();
      const other = await harness.createAnonymousSession();
      const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const response = await handler(
        post(
          { sessionId: session.id },
          asUser("token-1", { "x-anonymous-credential": other.credential }),
        ),
      );
      expect(response.status).toBe(200);
    });
  });

  describe("authorization", () => {
    it("answers foreign, missing, and other-anonymous sessions with the same 404", async () => {
      const { handler, harness } = setup();
      const owned = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const mine = await harness.createAnonymousSession();
      const other = await harness.createAnonymousSession();
      const responses = await Promise.all([
        handler(post({ sessionId: owned.id }, asUser("token-2"))),
        handler(post({ sessionId: MISSING_ID }, asUser("token-2"))),
        handler(
          post(
            { sessionId: MISSING_ID },
            asUser("token-2", { "x-anonymous-credential": mine.credential }),
          ),
        ),
        handler(
          post(
            { sessionId: mine.sessionId },
            asUser("token-2", { "x-anonymous-credential": other.credential }),
          ),
        ),
        handler(
          post(
            { sessionId: owned.id },
            asUser("token-2", { "x-anonymous-credential": mine.credential }),
          ),
        ),
      ]);
      const bodies: string[] = [];
      for (const response of responses) {
        expect(response.status).toBe(404);
        bodies.push(await response.text());
      }
      expect(new Set(bodies).size).toBe(1);
      expect((await harness.repo.findById(owned.id))?.owner).toEqual({
        kind: "user",
        userId: "user-1",
      });
      expect((await harness.repo.findById(mine.sessionId))?.owner).toEqual(mine.owner);
      expect((await harness.repo.findById(owned.id))?.isSaved).toBe(false);
    });

    it("answers an expired credential with 401 ANONYMOUS_ACCESS_EXPIRED and keeps ownership", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      harness.clock.advanceSeconds(harness.settings.anonymousSessionTtlSeconds + 1);
      const response = await handler(
        post(
          { sessionId: created.sessionId },
          asUser("token-1", { "x-anonymous-credential": created.credential }),
        ),
      );
      expect(response.status).toBe(401);
      expect((await response.json()).code).toBe("ANONYMOUS_ACCESS_EXPIRED");
      const stored = await harness.repo.findById(created.sessionId);
      expect(stored?.owner).toEqual(created.owner);
      expect(stored?.isSaved).toBe(false);
    });

    it.each(["guess", "x".repeat(257)])(
      "answers an unknown or over-long credential with 401 ANONYMOUS_ACCESS_EXPIRED",
      async (credential) => {
        const { handler, harness } = setup();
        const created = await harness.createAnonymousSession();
        const response = await handler(
          post(
            { sessionId: created.sessionId },
            asUser("token-1", { "x-anonymous-credential": credential }),
          ),
        );
        expect(response.status).toBe(401);
        expect((await response.json()).code).toBe("ANONYMOUS_ACCESS_EXPIRED");
        expect((await harness.repo.findById(created.sessionId))?.owner).toEqual(created.owner);
      },
    );
  });

  describe("concurrency", () => {
    it("lets exactly one of two different users win a concurrent transfer", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const headers = { "x-anonymous-credential": created.credential };
      const [a, b] = await Promise.all([
        handler(post({ sessionId: created.sessionId }, asUser("token-1", headers))),
        handler(post({ sessionId: created.sessionId }, asUser("token-2", headers))),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 404]);
      const owner = (await harness.repo.findById(created.sessionId))?.owner;
      expect(owner).toEqual({ kind: "user", userId: a.status === 200 ? "user-1" : "user-2" });
    });

    it("answers two concurrent transfers by the same user with one owner and no failure", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const headers = { "x-anonymous-credential": created.credential };
      const results = await Promise.all([
        handler(post({ sessionId: created.sessionId }, asUser("token-1", headers))),
        handler(post({ sessionId: created.sessionId }, asUser("token-1", headers))),
      ]);
      // The first transfer wins; the second sees the project already saved (409) or, when it
      // runs before the first finishes saving, repeats the same final state (200).
      const statuses = results.map((r) => r.status);
      expect(statuses).toContain(200);
      expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);
      expect((await harness.repo.findById(created.sessionId))?.owner).toEqual({
        kind: "user",
        userId: "user-1",
      });
    });
  });

  describe("secrecy and failure", () => {
    it("exposes no credential, hash, owner identifier, token, or stack in any response or log", async () => {
      const { handler, harness, logs } = setup();
      const created = await harness.createAnonymousSession();
      const hash = await harness.hasher.hash(created.credential);
      const owned = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const texts: string[] = [];
      for (const request of [
        post(
          { sessionId: created.sessionId },
          asUser("token-1", { "x-anonymous-credential": created.credential }),
        ),
        post({ sessionId: owned.id }, asUser("token-1")),
        post({ sessionId: owned.id }, asUser("token-2")),
        post(
          { sessionId: owned.id },
          asUser("token-1", { "x-anonymous-credential": "stale-credential" }),
        ),
        post({ sessionId: "bad" }, asUser("token-1")),
        post({ sessionId: owned.id }),
      ]) {
        texts.push(await (await handler(request)).text());
      }
      const everything = texts.join("\n") + JSON.stringify(logs);
      for (const secret of [
        created.credential,
        "stale-credential",
        hash,
        "token-1",
        "token-2",
        created.anonymousSessionId,
        "user-2",
      ]) {
        expect(everything).not.toContain(secret);
      }
      expect(everything).not.toContain('"userId"');
      expect(everything).not.toMatch(/stack|\.ts:|node_modules/i);
      expect(logs).toHaveLength(6);
      for (const entry of logs) {
        expect(Object.keys(entry).sort()).toEqual([
          "durationMs",
          "event",
          "requestId",
          "route",
          "status",
        ]);
        expect(entry.route).toBe("research-save");
      }
    });

    it("returns a fixed 500 without detail when the use case throws unexpectedly", async () => {
      const handler = makeResearchSaveHandler(
        { saveResearchSession: () => Promise.reject(new Error("pg password=hunter2")) },
        {
          allowedOrigins: [],
          verifyAccessToken: () => Promise.resolve("user-1"),
          log: () => {},
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await handler(post({ sessionId: MISSING_ID }, asUser("t")));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("hunter2");
    });

    it("sends no data when the response fails schema validation", async () => {
      const harness = makeTestHarness();
      const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const handler = makeResearchSaveHandler(
        {
          saveResearchSession: async (id, principal) => ({
            ...(await harness.saveResearchSession(id, principal)),
            isSaved: false,
          }),
        },
        {
          allowedOrigins: [],
          verifyAccessToken: () => Promise.resolve("user-1"),
          log: () => {},
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await handler(post({ sessionId: session.id }, asUser("t")));
      expect(response.status).toBe(500);
      expect((await response.json()).code).toBe("INTERNAL_ERROR");
    });
  });
});
