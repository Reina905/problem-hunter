import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import { makeResearchCancelHandler } from "./index.ts";

const ORIGIN = "https://app.example.com";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };

function setup() {
  const harness = makeTestHarness();
  const handler = makeResearchCancelHandler(
    { useCases: harness },
    {
      allowedOrigins: [ORIGIN],
      verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
      log: () => undefined,
      newRequestId: () => "req-1",
      now: () => 0,
    },
  );
  return { harness, handler };
}

function post(id: string | null, headers: Record<string, string> = {}, method = "POST"): Request {
  const url = new URL("https://example.test/functions/v1/research-cancel");
  if (method === "GET") return new Request(url, { method, headers });
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(id === null ? {} : { sessionId: id }),
  });
}

describe("research-cancel", () => {
  it("rejects GET with 405", async () => {
    const { handler } = setup();
    const response = await handler(post("11111111-1111-4111-8111-111111111111", {}, "GET"));
    expect(response.status).toBe(405);
  });

  it("rejects an invalid id with 400", async () => {
    const { handler } = setup();
    expect((await handler(post("not-a-uuid"))).status).toBe(400);
  });

  it("stops the owner's running research as failed with the cancelled code", async () => {
    const { handler, harness } = setup();
    const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
    const response = await handler(post(session.id, { authorization: "Bearer token-1" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.outcome).toBe("cancelled");
    const stored = await harness.repo.findById(session.id);
    expect(stored?.status).toBe("failed");
    expect(stored?.failure?.code).toBe("cancelled");
  });

  it("stops an anonymous owner's research with its credential", async () => {
    const { handler, harness } = setup();
    const created = await harness.createAnonymousSession();
    const response = await handler(
      post(created.sessionId, { "x-anonymous-credential": created.credential }),
    );
    expect(response.status).toBe(200);
    expect((await harness.repo.findById(created.sessionId))?.status).toBe("failed");
  });

  it("answers 404 to a foreign user and leaves the research running", async () => {
    const { handler, harness } = setup();
    const session = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
    const response = await handler(post(session.id, { authorization: "Bearer token-2" }));
    expect(response.status).toBe(404);
    expect((await harness.repo.findById(session.id))?.status).not.toBe("failed");
  });

  it("rejects a request with no credential with 401", async () => {
    const { handler, harness } = setup();
    const session = await harness.seedSession();
    expect((await handler(post(session.id))).status).toBe(401);
  });
});
