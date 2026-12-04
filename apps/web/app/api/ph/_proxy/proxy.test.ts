import { describe, expect, it, vi } from "vitest";

import { PROXY_ALLOW_LIST, PROXY_ROUTE_NAMES } from "./allow-list.ts";
import { handleProxyRequest, type ProxyDeps } from "./proxy.ts";
import type { ProxyLogEntry } from "./proxy-log.ts";

const BASE = "https://project.supabase.example";
const KEY = "sb_publishable_testkey";
const APP = "https://app.example";
const U1 = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const NOW_MS = Date.parse("2025-01-01T00:00:00.000Z");
const ISO = "2025-01-01T00:00:00.000Z";
const FUTURE = "2025-01-02T00:00:00.000Z";
const TOKEN = "Bearer user.jwt-token_1";
const COOKIE_VALUE = "cred_abc-123";

const stages = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
].map((stage) => ({ stage, state: "pending" }));
const createBody = {
  session: {
    id: U1,
    status: "pending",
    configuration: { audience: "freelance designers", region: "Chile", languages: ["es"] },
    scope: "standard",
    isSaved: false,
    createdAt: ISO,
    updatedAt: ISO,
  },
  progress: {
    status: "pending",
    currentStageIndex: null,
    activeAgentType: null,
    stages,
    sourcesFound: 0,
    sourcesReusedFromCache: 0,
    updatedAt: ISO,
  },
};

type FetchCall = { url: string; init: RequestInit };

function setup(
  respond: (call: FetchCall) => Response | Promise<Response> = () =>
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  envOk = true,
) {
  const calls: FetchCall[] = [];
  const logs: ProxyLogEntry[] = [];
  const fakeFetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  const deps: ProxyDeps = {
    fetch: fakeFetch as unknown as typeof fetch,
    env: envOk
      ? {
          ok: true,
          env: { NEXT_PUBLIC_SUPABASE_URL: BASE, NEXT_PUBLIC_SUPABASE_ANON_KEY: KEY },
        }
      : { ok: false, invalidNames: ["NEXT_PUBLIC_SUPABASE_URL"] },
    now: () => NOW_MS,
    newRequestId: () => "req-1",
    log: (entry) => logs.push(entry),
  };
  return { deps, calls, logs };
}

function req(
  route: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    query?: string;
    site?: string | null;
  } = {},
): Request {
  const headers: Record<string, string> = { ...init.headers };
  if (init.site !== null) headers["sec-fetch-site"] = init.site ?? "same-origin";
  return new Request(`${APP}/api/ph/${route}${init.query ?? ""}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

const post = (route: string, headers: Record<string, string> = {}, body = "{}") =>
  req(route, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  return (await response.json()) as { code: string; message: string };
}

describe("allow-list and routing", () => {
  it("answers 404 with no upstream call for any route outside the allow-list", async () => {
    for (const name of [
      "admin",
      "cache-stats",
      "cache-invalidate",
      "",
      "..",
      "__proto__",
      "constructor",
    ]) {
      const { deps, calls } = setup();
      const response = await handleProxyRequest(req(name), name, deps);
      expect(response.status).toBe(404);
      expect((await errorOf(response)).code).toBe("NOT_FOUND");
      expect(calls).toHaveLength(0);
    }
  });

  it("forwards each allow-listed route to the fixed Edge_Route path", async () => {
    for (const name of PROXY_ROUTE_NAMES) {
      if (name === "credential-clear") continue;
      const spec = PROXY_ALLOW_LIST[name];
      const { deps, calls } = setup();
      const request =
        spec.method === "GET"
          ? req(name, { headers: { "x-ph-identity": "anonymous" } })
          : post(name, { "x-ph-identity": "anonymous" });
      const response = await handleProxyRequest(request, name, deps);
      expect(response.status).toBe(200);
      expect(calls[0]?.url.startsWith(`${BASE}/functions/v1/${name}`)).toBe(true);
    }
  });

  it("answers credential-clear locally with 204 and a clearing cookie, with no upstream call", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(post("credential-clear"), "credential-clear", deps);
    expect(response.status).toBe(204);
    expect(calls).toHaveLength(0);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ph_anon=;");
    expect(cookie).toContain("Max-Age=0");
  });
});

describe("query parameter filtering", () => {
  it("forwards only the allowed names and drops all others", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-status", {
        headers: { "x-ph-identity": "anonymous" },
        query: `?id=${U1}&apikey=evil&select=*&id=second`,
      }),
      "research-status",
      deps,
    );
    const url = new URL(calls[0]?.url ?? "");
    expect(url.searchParams.getAll("id")).toEqual([U1, "second"]);
    expect(url.searchParams.has("apikey")).toBe(false);
    expect(url.searchParams.has("select")).toBe(false);
  });

  it("forwards no query string for a POST route", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-save", {
        method: "POST",
        body: "{}",
        query: "?id=1",
        headers: {
          "content-type": "application/json",
          "x-ph-identity": "user",
          authorization: TOKEN,
        },
      }),
      "research-save",
      deps,
    );
    expect(calls[0]?.url).toBe(`${BASE}/functions/v1/research-save`);
  });
});

describe("request header filtering", () => {
  it("forwards only identity headers, Content-Type, and Accept", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-status", {
        headers: {
          "x-ph-identity": "anonymous",
          accept: "application/json",
          "x-forwarded-for": "1.2.3.4",
          "x-custom": "v",
          referer: "https://x",
        },
      }),
      "research-status",
      deps,
    );
    const headers = new Headers(calls[0]?.init.headers as Record<string, string>);
    expect([...headers.keys()].sort()).toEqual(["accept", "apikey", "authorization"]);
  });
});

describe("method, media type, and body limits", () => {
  it("rejects a wrong method with 405 and an Allow header", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      req("research-status", { method: "POST", body: "{}" }),
      "research-status",
      deps,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    expect(calls).toHaveLength(0);
  });

  it("answers OPTIONS with 405 and no CORS header", async () => {
    const { deps, calls } = setup();
    for (const route of ["research-status", "research-create"]) {
      const response = await handleProxyRequest(
        req(route, { method: "OPTIONS", headers: { origin: APP } }),
        route,
        deps,
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects a POST that is not application/json with 415", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      req("research-create", {
        method: "POST",
        body: "x",
        headers: { "content-type": "text/plain", "x-ph-identity": "anonymous" },
      }),
      "research-create",
      deps,
    );
    expect(response.status).toBe(415);
    expect(calls).toHaveLength(0);
  });

  it("accepts application/json with a charset parameter", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      post("research-save", {
        "content-type": "application/json; charset=utf-8",
        "x-ph-identity": "user",
        authorization: TOKEN,
      }),
      "research-save",
      deps,
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("rejects a body over the route limit with 413, by actual size and by declared length", async () => {
    const big = "a".repeat(8 * 1024 + 1);
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      post("research-create", { "x-ph-identity": "anonymous" }, big),
      "research-create",
      deps,
    );
    expect(response.status).toBe(413);
    const small = await handleProxyRequest(
      post("research-save", { "x-ph-identity": "user", authorization: TOKEN }, "a".repeat(1025)),
      "research-save",
      deps,
    );
    expect(small.status).toBe(413);
    const declared = await handleProxyRequest(
      post("research-save", {
        "x-ph-identity": "user",
        authorization: TOKEN,
        "content-length": "999999",
      }),
      "research-save",
      deps,
    );
    expect(declared.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("accepts a research-create body at exactly 8 KiB", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      post("research-create", { "x-ph-identity": "anonymous" }, "a".repeat(8 * 1024)),
      "research-create",
      deps,
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("answers 502 when the upstream body exceeds 2 MiB", async () => {
    const { deps } = setup(
      () => new Response(new Uint8Array(2 * 1024 * 1024 + 1), { status: 200 }),
    );
    const response = await handleProxyRequest(
      req("research-results", { headers: { "x-ph-identity": "anonymous" } }),
      "research-results",
      deps,
    );
    expect(response.status).toBe(502);
    expect((await errorOf(response)).code).toBe("UPSTREAM_UNAVAILABLE");
  });
});

describe("x-ph-identity validation", () => {
  it.each([[null], ["admin"], ["USER"], [""]])("rejects %s with 400", async (value) => {
    const { deps, calls } = setup();
    const headers: Record<string, string> = value === null ? {} : { "x-ph-identity": value };
    const response = await handleProxyRequest(
      req("research-status", { headers }),
      "research-status",
      deps,
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe("VALIDATION_FAILED");
    expect(calls).toHaveLength(0);
  });

  it("does not require the header for credential-clear", async () => {
    const { deps } = setup();
    expect(
      (await handleProxyRequest(post("credential-clear"), "credential-clear", deps)).status,
    ).toBe(204);
  });
});

describe("identity matrix", () => {
  const sent = (call: FetchCall | undefined) =>
    Object.fromEntries(new Headers(call?.init.headers as Record<string, string>).entries());

  it("user selector forwards the well-formed token and apikey, and no cookie credential", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-library", {
        headers: {
          "x-ph-identity": "user",
          authorization: TOKEN,
          cookie: `ph_anon=${COOKIE_VALUE}`,
        },
      }),
      "research-library",
      deps,
    );
    const headers = sent(calls[0]);
    expect(headers["authorization"]).toBe(TOKEN);
    expect(headers["apikey"]).toBe(KEY);
    expect(headers["x-anonymous-credential"]).toBeUndefined();
  });

  it("user selector without a token answers 401 and makes no upstream call", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      req("research-library", { headers: { "x-ph-identity": "user" } }),
      "research-library",
      deps,
    );
    expect(response.status).toBe(401);
    expect((await errorOf(response)).code).toBe("AUTHENTICATION_REQUIRED");
    expect(calls).toHaveLength(0);
  });

  it("user selector with a malformed token answers 401", async () => {
    const { deps, calls } = setup();
    for (const authorization of [
      "Basic abc",
      "Bearer ",
      "Bearer a b",
      `Bearer ${"a".repeat(4097)}`,
    ]) {
      const response = await handleProxyRequest(
        req("research-library", { headers: { "x-ph-identity": "user", authorization } }),
        "research-library",
        deps,
      );
      expect(response.status).toBe(401);
    }
    expect(calls).toHaveLength(0);
  });

  it("anonymous selector sends the publishable key as Authorization and the cookie credential", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-results", {
        headers: {
          "x-ph-identity": "anonymous",
          authorization: TOKEN,
          cookie: `other=1; ph_anon=${COOKIE_VALUE}`,
        },
      }),
      "research-results",
      deps,
    );
    const headers = sent(calls[0]);
    expect(headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(headers["apikey"]).toBe(KEY);
    expect(headers["x-anonymous-credential"]).toBe(COOKIE_VALUE);
  });

  it("anonymous selector without a cookie sends no credential header", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-results", { headers: { "x-ph-identity": "anonymous" } }),
      "research-results",
      deps,
    );
    expect(sent(calls[0])["x-anonymous-credential"]).toBeUndefined();
    expect(sent(calls[0])["authorization"]).toBe(`Bearer ${KEY}`);
  });

  it("drops a client-supplied x-anonymous-credential header", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-results", {
        headers: { "x-ph-identity": "anonymous", "x-anonymous-credential": "forged" },
      }),
      "research-results",
      deps,
    );
    expect(sent(calls[0])["x-anonymous-credential"]).toBeUndefined();
    const { deps: deps2, calls: calls2 } = setup();
    await handleProxyRequest(
      req("research-results", {
        headers: {
          "x-ph-identity": "anonymous",
          "x-anonymous-credential": "forged",
          cookie: `ph_anon=${COOKIE_VALUE}`,
        },
      }),
      "research-results",
      deps2,
    );
    expect(sent(calls2[0])["x-anonymous-credential"]).toBe(COOKIE_VALUE);
  });

  it.each([["user"], ["anonymous"]])(
    "research-save with the %s selector forwards both token and cookie",
    async (selector) => {
      const { deps, calls } = setup();
      await handleProxyRequest(
        post("research-save", {
          "x-ph-identity": selector,
          authorization: TOKEN,
          cookie: `ph_anon=${COOKIE_VALUE}`,
        }),
        "research-save",
        deps,
      );
      const headers = sent(calls[0]);
      expect(headers["authorization"]).toBe(TOKEN);
      expect(headers["x-anonymous-credential"]).toBe(COOKIE_VALUE);
    },
  );

  it("research-save without a token still forwards, with no Authorization header", async () => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(
      post("research-save", { "x-ph-identity": "anonymous", cookie: `ph_anon=${COOKIE_VALUE}` }),
      "research-save",
      deps,
    );
    expect(response.status).toBe(200);
    expect(sent(calls[0])["authorization"]).toBeUndefined();
    expect(sent(calls[0])["x-anonymous-credential"]).toBe(COOKIE_VALUE);
  });

  it("ignores a malformed cookie value", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(
      req("research-results", {
        headers: { "x-ph-identity": "anonymous", cookie: "ph_anon=bad value!" },
      }),
      "research-results",
      deps,
    );
    expect(sent(calls[0])["x-anonymous-credential"]).toBeUndefined();
  });
});

describe("same-origin matrix", () => {
  const origin = (value: string, site: string | null = null) =>
    req("research-status", {
      site,
      headers: { "x-ph-identity": "anonymous", origin: value },
    });

  it.each([["cross-site"], ["same-site"], ["none"]])(
    "rejects Sec-Fetch-Site %s with 403",
    async (site) => {
      const { deps, calls } = setup();
      const response = await handleProxyRequest(
        req("research-status", { site, headers: { "x-ph-identity": "anonymous" } }),
        "research-status",
        deps,
      );
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe("FORBIDDEN");
      expect(calls).toHaveLength(0);
    },
  );

  it("prefers Sec-Fetch-Site over a matching Origin", async () => {
    const { deps } = setup();
    const response = await handleProxyRequest(origin(APP, "cross-site"), "research-status", deps);
    expect(response.status).toBe(403);
  });

  it("accepts an exact Origin when Sec-Fetch-Site is absent", async () => {
    const { deps } = setup();
    expect((await handleProxyRequest(origin(APP), "research-status", deps)).status).toBe(200);
  });

  it.each([
    ["http://app.example"],
    ["https://app.example:8443"],
    ["https://other.example"],
    ["https://app.example.evil.test"],
    ["null"],
  ])("rejects Origin %s when Sec-Fetch-Site is absent", async (value) => {
    const { deps, calls } = setup();
    const response = await handleProxyRequest(origin(value), "research-status", deps);
    expect(response.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("rejects a request with neither header", async () => {
    const { deps } = setup();
    const response = await handleProxyRequest(
      req("research-status", { site: null, headers: { "x-ph-identity": "anonymous" } }),
      "research-status",
      deps,
    );
    expect(response.status).toBe(403);
  });
});

describe("research-create post-processing and cookie attributes", () => {
  const credentialBody = {
    ...createBody,
    anonymousCredential: COOKIE_VALUE,
    anonymousExpiresAt: FUTURE,
  };
  const createReq = () => post("research-create", { "x-ph-identity": "anonymous" });
  const created = (body: unknown) => () =>
    new Response(JSON.stringify(body), {
      status: 201,
      headers: { "content-type": "application/json" },
    });

  it("removes anonymousCredential from the body and sets the cookie with the required attributes", async () => {
    const { deps } = setup(created(credentialBody));
    const response = await handleProxyRequest(createReq(), "research-create", deps);
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(text).not.toContain(COOKIE_VALUE);
    expect(JSON.parse(text)).toEqual({ ...createBody, anonymousExpiresAt: FUTURE });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie.startsWith(`ph_anon=${COOKIE_VALUE};`)).toBe(true);
    for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/api/ph"]) {
      expect(cookie).toContain(attribute);
    }
    expect(cookie).toContain("Max-Age=86400");
    expect(cookie).toContain("Expires=Thu, 02 Jan 2025 00:00:00 GMT");
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("sets no cookie for a signed-in creation without a credential", async () => {
    const { deps } = setup(created(createBody));
    const response = await handleProxyRequest(createReq(), "research-create", deps);
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual(createBody);
  });

  it("answers 502 without a cookie for an invalid body, a bad credential, or an expired credential", async () => {
    const cases = [
      { ...createBody, extra: 1 },
      { ...credentialBody, anonymousCredential: "bad value!" },
      { ...credentialBody, anonymousExpiresAt: "2024-12-31T00:00:00.000Z" },
    ];
    for (const body of cases) {
      const { deps } = setup(created(body));
      const response = await handleProxyRequest(createReq(), "research-create", deps);
      expect(response.status).toBe(502);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(JSON.stringify(await response.json())).not.toContain(COOKIE_VALUE);
    }
  });

  it("answers 502 for a non-JSON 201 body", async () => {
    const { deps } = setup(() => new Response("<html>", { status: 201 }));
    expect((await handleProxyRequest(createReq(), "research-create", deps)).status).toBe(502);
  });
});

describe("cookie clearing", () => {
  const unauthorized = (code: string) => () =>
    new Response(JSON.stringify({ code, message: "x" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  const withCookie = { cookie: `ph_anon=${COOKIE_VALUE}` };

  it("clears the cookie on AUTHENTICATION_REQUIRED for an anonymous request that sent it", async () => {
    const { deps } = setup(unauthorized("AUTHENTICATION_REQUIRED"));
    const response = await handleProxyRequest(
      req("research-results", { headers: { "x-ph-identity": "anonymous", ...withCookie } }),
      "research-results",
      deps,
    );
    expect(response.status).toBe(401);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ph_anon=;");
    expect(cookie).toContain("Max-Age=0");
    for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/api/ph"]) {
      expect(cookie).toContain(attribute);
    }
  });

  it("clears the cookie on ANONYMOUS_ACCESS_EXPIRED from research-save", async () => {
    const { deps } = setup(unauthorized("ANONYMOUS_ACCESS_EXPIRED"));
    const response = await handleProxyRequest(
      post("research-save", { "x-ph-identity": "user", authorization: TOKEN, ...withCookie }),
      "research-save",
      deps,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("does not clear in the other cases", async () => {
    const cases: Array<{ route: string; code: string; selector: string; cookie: boolean }> = [
      {
        route: "research-results",
        code: "AUTHENTICATION_REQUIRED",
        selector: "anonymous",
        cookie: false,
      },
      {
        route: "research-library",
        code: "AUTHENTICATION_REQUIRED",
        selector: "user",
        cookie: true,
      },
      {
        route: "research-results",
        code: "ANONYMOUS_ACCESS_EXPIRED",
        selector: "anonymous",
        cookie: true,
      },
      { route: "research-results", code: "NOT_FOUND", selector: "anonymous", cookie: true },
    ];
    for (const item of cases) {
      const { deps } = setup(unauthorized(item.code));
      const headers: Record<string, string> = { "x-ph-identity": item.selector };
      if (item.selector === "user") headers["authorization"] = TOKEN;
      if (item.cookie) headers["cookie"] = `ph_anon=${COOKIE_VALUE}`;
      const response = await handleProxyRequest(req(item.route, { headers }), item.route, deps);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("does not clear on a non-401 status carrying a clearing code", async () => {
    const { deps } = setup(
      () =>
        new Response(JSON.stringify({ code: "AUTHENTICATION_REQUIRED", message: "x" }), {
          status: 403,
        }),
    );
    const response = await handleProxyRequest(
      req("research-results", { headers: { "x-ph-identity": "anonymous", ...withCookie } }),
      "research-results",
      deps,
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("upstream failures", () => {
  const status = (route = "research-status") =>
    req(route, { headers: { "x-ph-identity": "anonymous" } });

  it("maps a timeout to 504 with a fixed body", async () => {
    const { deps } = setup(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    const response = await handleProxyRequest(status(), "research-status", deps);
    expect(response.status).toBe(504);
    expect((await errorOf(response)).code).toBe("UPSTREAM_TIMEOUT");
  });

  it("maps a transport failure to 502 without echoing the cause", async () => {
    const { deps } = setup(() => {
      throw new TypeError("connect ECONNREFUSED 10.0.0.1:443");
    });
    const response = await handleProxyRequest(status(), "research-status", deps);
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).not.toContain("ECONNREFUSED");
    expect(JSON.parse(text).code).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("answers 500 when the public environment is invalid, with no upstream call", async () => {
    const { deps, calls } = setup(undefined, false);
    const response = await handleProxyRequest(status(), "research-status", deps);
    expect(response.status).toBe(500);
    expect(calls).toHaveLength(0);
  });

  it("answers 500 and still logs when a dependency throws", async () => {
    const { deps, logs } = setup();
    const response = await handleProxyRequest(status(), "research-status", {
      ...deps,
      env: undefined as never,
    });
    expect(response.status).toBe(500);
    expect(logs).toHaveLength(1);
  });

  it("does not change the response when the log sink throws", async () => {
    const { deps } = setup();
    const response = await handleProxyRequest(status(), "research-status", {
      ...deps,
      log: () => {
        throw new Error("sink down");
      },
    });
    expect(response.status).toBe(200);
  });

  it("requests upstream without following redirects", async () => {
    const { deps, calls } = setup();
    await handleProxyRequest(status(), "research-status", deps);
    expect(calls[0]?.init.redirect).toBe("manual");
  });
});

describe("response relay", () => {
  it("passes through the allowed headers and status, adds no-store and nosniff, and drops others", async () => {
    const { deps } = setup(
      () =>
        new Response("# spec", {
          status: 200,
          headers: {
            "content-type": "text/markdown",
            "content-disposition": 'attachment; filename="spec.md"',
            "retry-after": "5",
            "cache-control": "public, max-age=999",
            "x-powered-by": "supabase",
            server: "cloudflare",
            "access-control-allow-origin": "*",
          },
        }),
    );
    const response = await handleProxyRequest(
      post("generate-specification", { "x-ph-identity": "anonymous" }),
      "generate-specification",
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="spec.md"');
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-powered-by")).toBeNull();
    expect(response.headers.get("server")).toBeNull();
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(await response.text()).toBe("# spec");
  });

  it("never copies an upstream Set-Cookie", async () => {
    const { deps } = setup(() => {
      const headers = new Headers({ "content-type": "application/json" });
      headers.append("set-cookie", "ph_anon=attacker; Path=/");
      headers.append("set-cookie", "sb=1");
      return new Response("{}", { status: 200, headers });
    });
    const response = await handleProxyRequest(
      req("research-status", { headers: { "x-ph-identity": "anonymous" } }),
      "research-status",
      deps,
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("relays upstream error statuses and bodies unchanged", async () => {
    const body = JSON.stringify({ code: "RATE_LIMITED", message: "slow down" });
    const { deps } = setup(
      () =>
        new Response(body, {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "30" },
        }),
    );
    const response = await handleProxyRequest(
      req("research-status", { headers: { "x-ph-identity": "anonymous" } }),
      "research-status",
      deps,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.text()).toBe(body);
  });

  it("relays a 204 without a body", async () => {
    const { deps } = setup(() => new Response(null, { status: 204 }));
    const response = await handleProxyRequest(
      req("research-status", { headers: { "x-ph-identity": "anonymous" } }),
      "research-status",
      deps,
    );
    expect(response.status).toBe(204);
  });
});

describe("request log", () => {
  it("logs one entry per request without credentials, and the unknown route label for unknown names", async () => {
    const { deps, logs } = setup();
    await handleProxyRequest(
      req("research-status", {
        headers: {
          "x-ph-identity": "user",
          authorization: TOKEN,
          cookie: `ph_anon=${COOKIE_VALUE}`,
        },
      }),
      "research-status",
      deps,
    );
    await handleProxyRequest(req("nope"), "nope", deps);
    expect(logs).toHaveLength(2);
    expect(logs[0]?.route).toBe("research-status");
    expect(logs[1]?.route).toBe("unknown");
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(COOKIE_VALUE);
    expect(serialized).not.toContain("user.jwt");
    expect(serialized).not.toContain(KEY);
  });
});
