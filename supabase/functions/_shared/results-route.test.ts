import { describe, expect, it } from "vitest";
import { z } from "zod";
import { makePainPointDetailHandler } from "../pain-point-detail/index.ts";
import { ApplicationError } from "../research/application/errors.ts";
import { makeResultsRouteHandler, parseStrictQuery, UuidParam } from "./results-route.ts";
import { asUser, makeWorld, MISSING_ID, ORIGIN, requestFor } from "./results-route.test-support.ts";

const QUERY = z.object({ sessionId: UuidParam, painPointId: UuidParam.optional() });
const ID = "00000000-0000-4000-8000-0000000000aa";

describe("parseStrictQuery", () => {
  const parse = (search: string) =>
    parseStrictQuery(new URL(`https://example.test/x${search}`), QUERY);

  it("accepts known parameters and rejects unknown, repeated, and malformed ones", () => {
    expect(parse(`?sessionId=${ID}`)).toEqual({ sessionId: ID });
    expect(parse(`?sessionId=${ID}&painPointId=${ID}`)).toEqual({
      sessionId: ID,
      painPointId: ID,
    });
    expect(parse("")).toBeNull();
    expect(parse(`?sessionId=${ID}&other=1`)).toBeNull();
    expect(parse(`?sessionId=${ID}&sessionId=${ID}`)).toBeNull();
    expect(parse(`?sessionId=${ID}&__proto__=1`)).toBeNull();
    expect(parse("?sessionId=nope")).toBeNull();
  });

  it("rejects a UUID that is not RFC 4122 valid", () => {
    expect(parse("?sessionId=11111111-1111-1111-1111-111111111111")).toBeNull();
  });
});

describe("makeResultsRouteHandler", () => {
  function build(read: () => Promise<unknown>) {
    const world = makeWorld();
    const handler = makeResultsRouteHandler({ route: "probe", query: QUERY, read }, world.options);
    return { world, handler };
  }
  const get = (query: string, headers: Record<string, string> = asUser()) =>
    requestFor("probe", query, headers);

  it("passes the parsed query and the verified principal to read", async () => {
    let seen: unknown;
    const { handler } = build(() => Promise.resolve({ ok: true }));
    const world = makeWorld();
    const echo = makeResultsRouteHandler(
      {
        route: "probe",
        query: QUERY,
        read: (query, principal) => {
          seen = { query, principal };
          return Promise.resolve({ ok: true });
        },
      },
      world.options,
    );
    expect((await echo(get(`sessionId=${ID}`))).status).toBe(200);
    expect(seen).toEqual({
      query: { sessionId: ID },
      principal: { kind: "user", userId: "user-1" },
    });
    expect((await handler(get(`sessionId=${ID}`))).status).toBe(200);
  });

  it("does not call read for a rejected method, query, or credential", async () => {
    let calls = 0;
    const { handler } = build(() => {
      calls += 1;
      return Promise.resolve({});
    });
    await handler(requestFor("probe", `sessionId=${ID}`, asUser(), "POST"));
    await handler(get("sessionId=bad"));
    await handler(get(`sessionId=${ID}`, { authorization: "Bearer forged" }));
    await handler(get(`sessionId=${ID}`, { "x-anonymous-credential": "" }));
    expect(calls).toBe(0);
  });

  it("rejects an oversized URL with 400 before parsing", async () => {
    const { handler } = build(() => Promise.resolve({}));
    const response = await handler(get(`sessionId=${ID}&pad=${"a".repeat(2100)}`));
    expect(response.status).toBe(400);
  });

  it("maps an ApplicationError to its status and message", async () => {
    const { handler } = build(() => Promise.reject(new ApplicationError("NOT_FOUND")));
    const response = await handler(get(`sessionId=${MISSING_ID}`));
    expect(response.status).toBe(404);
    expect(Object.keys((await response.json()) as object).sort()).toEqual(["code", "message"]);
  });

  it("answers an unexpected failure with a fixed 500 and no detail, even in the log", async () => {
    const { world, handler } = build(() =>
      Promise.reject(new Error("pg password=hunter2 at /srv/app/db.ts:10")),
    );
    const response = await handler(get(`sessionId=${ID}`));
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(text + JSON.stringify(world.logs)).not.toMatch(/hunter2|db\.ts|password/);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers a failing token verifier with 500, never as anonymous", async () => {
    const world = makeWorld();
    const handler = makeResultsRouteHandler(
      { route: "probe", query: QUERY, read: () => Promise.resolve({}) },
      {
        ...world.options,
        verifyAccessToken: () => Promise.reject(new Error("auth down")),
      },
    );
    const response = await handler(get(`sessionId=${ID}`, asUser("token-1")));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("auth down");
  });

  it("keeps logging failures from failing the request", async () => {
    const world = makeWorld();
    const handler = makeResultsRouteHandler(
      { route: "probe", query: QUERY, read: () => Promise.resolve({ ok: true }) },
      {
        ...world.options,
        log: () => {
          throw new Error("sink down");
        },
      },
    );
    expect((await handler(get(`sessionId=${ID}`))).status).toBe(200);
  });

  it("logs the request id, route, status, and duration only", async () => {
    let tick = 0;
    const world = makeWorld();
    const handler = makeResultsRouteHandler(
      { route: "probe", query: QUERY, read: () => Promise.resolve({}) },
      { ...world.options, now: () => (tick += 5) },
    );
    await handler(get(`sessionId=${ID}&secret=1`, { ...asUser(), origin: ORIGIN }));
    expect(world.logs).toEqual([
      { event: "route_request", requestId: "req-1", route: "probe", status: 400, durationMs: 5 },
    ]);
  });
});

describe("response schema failures", () => {
  it("returns INTERNAL_ERROR with no data when a source URL is not http(s)", async () => {
    const world = makeWorld();
    const seeded = await world.seedWorld();
    for (const source of world.data.tables.sources.values()) {
      if (source.sessionId === seeded.owned.sessionId) {
        source.url = "javascript:alert(1)";
        source.canonicalUrl = "javascript:alert(1)";
      }
    }
    const handler = makePainPointDetailHandler(world.composition, world.options);
    const response = await handler(
      requestFor(
        "pain-point-detail",
        `sessionId=${seeded.owned.sessionId}&painPointId=${seeded.owned.painPointId}`,
        asUser(),
      ),
    );
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("javascript:");
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(["code", "message"]);
  });
});
