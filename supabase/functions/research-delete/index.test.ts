import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeResearchDeleteHandler, MAX_BODY_BYTES } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };
const MISSING_ID = "11111111-1111-4111-8111-111111111111";
const USER_1 = { kind: "user", userId: "user-1" } as const;

function setup() {
  const harness = makeTestHarness();
  const logs: RouteLogEntry[] = [];
  const handler = makeResearchDeleteHandler(
    { deleteResearchSession: harness.deleteResearchSession },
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
  return new Request("https://example.test/functions/v1/research-delete", {
    method,
    headers: { ...(contentType === null ? {} : { "content-type": contentType }), ...headers },
    ...(method === "GET" || method === "HEAD" ? {} : { body: raw }),
  });
}

const asUser = (token: string) => ({ authorization: `Bearer ${token}` });

describe("research-delete", () => {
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
      ["an owner field", { sessionId: MISSING_ID, userId: "user-2" }],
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

    it("rejects a body over the limit with 413 and a non-JSON type with 415", async () => {
      const { handler } = setup();
      const big = await handler(
        post({ sessionId: MISSING_ID, pad: "x".repeat(MAX_BODY_BYTES) }, asUser("token-1")),
      );
      expect(big.status).toBe(413);
      const wrongType = await handler(
        post({ sessionId: MISSING_ID }, asUser("token-1"), "POST", "text/plain"),
      );
      expect(wrongType.status).toBe(415);
    });
  });

  describe("principal", () => {
    it("rejects an anonymous caller with 401 and deletes nothing", async () => {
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
      expect(await harness.repo.findById(created.sessionId)).not.toBeNull();
    });

    it("rejects a missing or forged token with 401", async () => {
      const { handler } = setup();
      expect((await handler(post({ sessionId: MISSING_ID }))).status).toBe(401);
      expect((await handler(post({ sessionId: MISSING_ID }, asUser("forged")))).status).toBe(401);
    });
  });

  describe("deleting", () => {
    it.each(["completed", "failed"] as const)(
      "deletes the user's %s session with 200",
      async (status) => {
        const { handler, harness } = setup();
        const seeded = await harness.seedSession({ owner: USER_1, status });
        const response = await handler(post({ sessionId: seeded.id }, asUser("token-1")));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ deleted: true, sessionId: seeded.id });
        expect(await harness.repo.findById(seeded.id)).toBeNull();
      },
    );

    it("answers a foreign and a missing session with the same 404 and keeps the foreign one", async () => {
      const { handler, harness } = setup();
      const seeded = await harness.seedSession({ owner: USER_1, status: "completed" });
      const foreign = await handler(post({ sessionId: seeded.id }, asUser("token-2")));
      const missing = await handler(post({ sessionId: MISSING_ID }, asUser("token-2")));
      expect(foreign.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await foreign.json()).toEqual(await missing.json());
      expect(await harness.repo.findById(seeded.id)).not.toBeNull();
    });

    it("answers a running session with 409 RESEARCH_NOT_COMPLETE and keeps it", async () => {
      const { handler, harness } = setup();
      const seeded = await harness.seedSession({ owner: USER_1, status: "market_research" });
      const response = await handler(post({ sessionId: seeded.id }, asUser("token-1")));
      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("RESEARCH_NOT_COMPLETE");
      expect(await harness.repo.findById(seeded.id)).not.toBeNull();
    });

    it("never deletes an anonymous-owned session for a user", async () => {
      const { handler, harness } = setup();
      const created = await harness.createAnonymousSession();
      const response = await handler(post({ sessionId: created.sessionId }, asUser("token-1")));
      expect(response.status).toBe(404);
      expect(await harness.repo.findById(created.sessionId)).not.toBeNull();
    });
  });

  describe("secrecy and failure", () => {
    it("exposes no credential, hash, owner identifier, token, or stack in any response or log", async () => {
      const { handler, harness, logs } = setup();
      const created = await harness.createAnonymousSession();
      const hash = await harness.hasher.hash(created.credential);
      const owned = await harness.seedSession({ owner: USER_1, status: "completed" });
      const texts: string[] = [];
      for (const request of [
        post({ sessionId: created.sessionId }, asUser("token-1")),
        post({ sessionId: owned.id }, asUser("token-2")),
        post({ sessionId: owned.id }, asUser("token-1")),
        post({ sessionId: "bad" }, asUser("token-1")),
        post({ sessionId: owned.id }),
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
        "user-1",
        "user-2",
      ]) {
        expect(everything).not.toContain(secret);
      }
      expect(everything).not.toMatch(/stack|\.ts:|node_modules/i);
      expect(logs).toHaveLength(5);
      for (const entry of logs) {
        expect(Object.keys(entry).sort()).toEqual([
          "durationMs",
          "event",
          "requestId",
          "route",
          "status",
        ]);
        expect(entry.route).toBe("research-delete");
      }
    });

    it("returns a fixed 500 without detail when the use case throws unexpectedly", async () => {
      const handler = makeResearchDeleteHandler(
        { deleteResearchSession: () => Promise.reject(new Error("pg password=hunter2")) },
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
      const handler = makeResearchDeleteHandler(
        {
          deleteResearchSession: () =>
            Promise.resolve({ deleted: true, sessionId: "not-a-uuid" } as const),
        },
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
      expect((await response.json()).code).toBe("INTERNAL_ERROR");
    });
  });
});
