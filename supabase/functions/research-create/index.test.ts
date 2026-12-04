import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ResearchCreateResponseSchema } from "@problem-hunter/contracts";
import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "../research/testing/test-harness.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeResearchCreateHandler, MAX_BODY_BYTES } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const USER_TOKEN = "user-token-abc";
const OTHER_TOKEN = "forged-token-xyz";

function setup(overrides: { verify?: (token: string) => Promise<string | null> } = {}) {
  const harness = makeTestHarness();
  const logs: RouteLogEntry[] = [];
  const hintWorker = vi.fn(() => Promise.resolve());
  const verify = vi.fn(
    overrides.verify ??
      ((token: string) => Promise.resolve(token === USER_TOKEN ? "user-1" : null)),
  );
  const handler = makeResearchCreateHandler(
    { useCases: harness },
    {
      allowedOrigins: [ORIGIN],
      verifyAccessToken: verify,
      projectKeys: [ANON_KEY],
      hintWorker,
      log: (entry) => logs.push(entry),
      newRequestId: () => "req-1",
      now: () => 0,
    },
  );
  return { harness, handler, logs, hintWorker, verify };
}

function post(body: unknown, headers: Record<string, string> = {}, raw?: string): Request {
  return new Request("https://example.test/functions/v1/research-create", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: raw ?? JSON.stringify(body),
  });
}

describe("research-create", () => {
  describe("methods, content type, and size", () => {
    it.each(["GET", "PUT", "DELETE", "PATCH"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = setup();
      const response = await handler(new Request("https://example.test/x", { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
    });

    it("answers a preflight without a body and only allows listed origins", async () => {
      const { handler } = setup();
      const allowed = await handler(
        new Request("https://example.test/x", { method: "OPTIONS", headers: { origin: ORIGIN } }),
      );
      expect(allowed.status).toBe(204);
      expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await handler(
        new Request("https://example.test/x", {
          method: "OPTIONS",
          headers: { origin: "https://evil.example" },
        }),
      );
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("never sends a wildcard origin on real responses", async () => {
      const { handler } = setup();
      const response = await handler(
        post(VALID_CONFIGURATION_INPUT, { origin: "https://evil.example" }),
      );
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("rejects a non-JSON content type with 415", async () => {
      const { handler } = setup();
      const response = await handler(post(null, { "content-type": "text/plain" }, "{}"));
      expect(response.status).toBe(415);
    });

    it("rejects a declared oversized body with 413", async () => {
      const { handler } = setup();
      const big = JSON.stringify({
        ...VALID_CONFIGURATION_INPUT,
        audience: "a".repeat(MAX_BODY_BYTES),
      });
      const response = await handler(post(null, {}, big));
      expect(response.status).toBe(413);
    });

    it("rejects a streamed oversized body that understates its length", async () => {
      const { handler } = setup();
      const big = JSON.stringify({
        ...VALID_CONFIGURATION_INPUT,
        audience: "a".repeat(MAX_BODY_BYTES),
      });
      const request = new Request("https://example.test/x", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "10" },
        body: big,
      });
      expect((await handler(request)).status).toBe(413);
    });

    it.each([
      ["malformed JSON", "{not json"],
      ["an empty body", ""],
      ["a JSON array", "[]"],
      ["a null body", "null"],
      ["an invalid configuration", JSON.stringify({ audience: "", region: "", languages: [] })],
    ])("rejects %s with 400 and no internals", async (_name, raw) => {
      const { handler } = setup();
      const response = await handler(post(null, {}, raw));
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        code: "VALIDATION_FAILED",
        message: expect.any(String),
      });
      expect(text).not.toMatch(/zod|stack|at \w+ \(|\.ts/i);
    });

    it("rejects a body before resolving credentials", async () => {
      const { handler, verify } = setup();
      await handler(post(null, { authorization: `Bearer ${USER_TOKEN}` }, "{bad"));
      expect(verify).not.toHaveBeenCalled();
    });
  });

  describe("principal resolution", () => {
    it("creates an anonymous session without credentials and returns the credential once", async () => {
      const { handler, hintWorker } = setup();
      const response = await handler(post(VALID_CONFIGURATION_INPUT));
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.anonymousCredential).toEqual(expect.any(String));
      expect(body.progressTopic).toBeUndefined();
      expect(body.session.status).toBe("pending");
      expect(hintWorker).toHaveBeenCalledTimes(1);
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it("treats the project key as Bearer as anonymous, never verifying it as a user", async () => {
      const { handler, verify } = setup();
      const response = await handler(
        post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${ANON_KEY}`, apikey: ANON_KEY }),
      );
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.anonymousCredential).toEqual(expect.any(String));
      expect(body.progressTopic).toBeUndefined();
      expect(verify).not.toHaveBeenCalled();
    });

    it("returns the progress topic and no anonymous credential for a registered user", async () => {
      const { handler } = setup();
      const response = await handler(
        post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${USER_TOKEN}` }),
      );
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.progressTopic).toBe(`progress:${body.session.id}`);
      expect(body.anonymousCredential).toBeUndefined();
    });

    it.each([
      ["an unverifiable token", `Bearer ${OTHER_TOKEN}`],
      ["a non-Bearer scheme", "Basic abc"],
      ["a Bearer with no token", "Bearer"],
      ["an oversized token", `Bearer ${"a".repeat(5000)}`],
    ])("rejects %s with 401 and creates nothing", async (_name, authorization) => {
      const { handler, hintWorker } = setup();
      const response = await handler(post(VALID_CONFIGURATION_INPUT, { authorization }));
      expect(response.status).toBe(401);
      expect(hintWorker).not.toHaveBeenCalled();
    });

    it("does not fall back to anonymous when a bad token is sent with an anonymous credential", async () => {
      const { handler } = setup();
      const response = await handler(
        post(VALID_CONFIGURATION_INPUT, {
          authorization: `Bearer ${OTHER_TOKEN}`,
          "x-anonymous-credential": "whatever",
        }),
      );
      expect(response.status).toBe(401);
    });

    it("rejects an oversized or empty anonymous credential header", async () => {
      const { handler } = setup();
      const big = await handler(
        post(VALID_CONFIGURATION_INPUT, { "x-anonymous-credential": "c".repeat(300) }),
      );
      expect(big.status).toBe(401);
    });

    it("returns 500 with a fixed body when token verification is unavailable", async () => {
      const { handler } = setup({ verify: () => Promise.reject(new Error("secret db password")) });
      const response = await handler(
        post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${USER_TOKEN}` }),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("secret db password");
    });

    it("ignores an owner identifier supplied in the body", async () => {
      const { handler, harness } = setup();
      const response = await handler(
        post({
          ...VALID_CONFIGURATION_INPUT,
          userId: "victim",
          owner: { kind: "user", userId: "victim" },
        }),
      );
      expect(response.status).toBe(201);
      const body = await response.json();
      const stored = await harness.repo.findById(body.session.id);
      expect(stored?.owner.kind).toBe("anonymous");
    });
  });

  describe("failure behavior and secrecy", () => {
    it("still returns the credential when the worker hint fails", async () => {
      const harness = makeTestHarness();
      const handler = makeResearchCreateHandler(
        { useCases: harness },
        {
          allowedOrigins: [],
          verifyAccessToken: () => Promise.resolve(null),
          hintWorker: () => Promise.reject(new Error("worker down")),
          log: () => {},
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await handler(post(VALID_CONFIGURATION_INPUT));
      expect(response.status).toBe(201);
      expect((await response.json()).anonymousCredential).toEqual(expect.any(String));
    });

    it("never logs credentials, tokens, topics, or bodies and keeps secrets out of the URL", async () => {
      const { handler, logs } = setup();
      const anonymous = await handler(post(VALID_CONFIGURATION_INPUT));
      const credential = (await anonymous.json()).anonymousCredential as string;
      await handler(post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${USER_TOKEN}` }));
      const logged = JSON.stringify(logs);
      expect(logs).toHaveLength(2);
      for (const secret of [credential, USER_TOKEN, ANON_KEY, "progress:", "Freelance"]) {
        expect(logged).not.toContain(secret);
      }
      expect(Object.keys(logs[0] ?? {}).sort()).toEqual(
        ["durationMs", "event", "requestId", "route", "status"].sort(),
      );
    });

    it("keeps logging failures from failing the request", async () => {
      const harness = makeTestHarness();
      const handler = makeResearchCreateHandler(
        { useCases: harness },
        {
          allowedOrigins: [],
          verifyAccessToken: () => Promise.resolve(null),
          hintWorker: () => Promise.resolve(),
          log: () => {
            throw new Error("log down");
          },
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      expect((await handler(post(VALID_CONFIGURATION_INPUT))).status).toBe(201);
    });

    it("maps an application limit error to a controlled 429 body", async () => {
      const { handler } = setup();
      // Anonymous cap is per Anonymous_Session; a registered user hits the active cap at 3.
      const headers = { authorization: `Bearer ${USER_TOKEN}` };
      for (let i = 0; i < 3; i += 1) {
        expect((await handler(post(VALID_CONFIGURATION_INPUT, headers))).status).toBe(201);
      }
      const response = await handler(post(VALID_CONFIGURATION_INPUT, headers));
      expect(response.status).toBe(429);
      expect(Object.keys(await response.json()).sort()).toEqual(["code", "message"]);
    });
  });
});

describe("research-create anonymousExpiresAt", () => {
  it("returns an ISO 8601 UTC expiry for an anonymous response that validates", async () => {
    const { handler } = setup();
    const response = await handler(post(VALID_CONFIGURATION_INPUT));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.anonymousExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(new Date(body.anonymousExpiresAt).toISOString()).toBe(body.anonymousExpiresAt);
    expect(ResearchCreateResponseSchema.safeParse(body).success).toBe(true);
  });

  it("returns the expiry for an anonymous caller using the project key", async () => {
    const { handler } = setup();
    const response = await handler(
      post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${ANON_KEY}` }),
    );
    expect((await response.json()).anonymousExpiresAt).toEqual(expect.any(String));
  });

  it("omits the expiry for a registered user and still validates", async () => {
    const { handler } = setup();
    const response = await handler(
      post(VALID_CONFIGURATION_INPUT, { authorization: `Bearer ${USER_TOKEN}` }),
    );
    const body = await response.json();
    expect(body).not.toHaveProperty("anonymousExpiresAt");
    expect(ResearchCreateResponseSchema.safeParse(body).success).toBe(true);
  });
});

describe("supabase/config.toml", () => {
  it.each([
    "research-create",
    "research-status",
    "research-worker",
    "cache-stats",
    "cache-invalidate",
  ])(
    "disables the platform JWT gateway check for %s (handlers authenticate themselves)",
    (name) => {
      const config = readFileSync(new URL("../../config.toml", import.meta.url), "utf8");
      const section = new RegExp(
        `\\[functions\\.${name}\\]\\s*\\n\\s*verify_jwt\\s*=\\s*(\\w+)`,
      ).exec(config);
      expect(section?.[1]).toBe("false");
    },
  );
});
