/**
 * Property 8, proxy half: no credential or token appears in any browser-visible output
 * (Requirements 38.15, 32.9, 35.11, 9.3).
 *
 * Every scenario runs the Credential_Proxy with a fake upstream `fetch` and sentinel secrets,
 * then scans the response body, every response header, and every log entry.
 * The only place the credential may appear is the cookie's own `Set-Cookie`.
 */
import { describe, expect, it, vi } from "vitest";

import { handleProxyRequest, type ProxyDeps } from "./proxy.ts";
import type { ProxyLogEntry } from "./proxy-log.ts";

const BASE = "https://project.supabase.example";
const APP = "https://app.example";
const U1 = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const NOW_MS = Date.parse("2025-01-01T00:00:00.000Z");
const ISO = "2025-01-01T00:00:00.000Z";
const FUTURE = "2025-01-02T00:00:00.000Z";

const CREDENTIAL = "cred_SENTINEL-9f3a7b2c";
const COOKIE_VALUE = "cookie_SENTINEL-4d81e0aa";
const ACCESS_TOKEN = "tok.SENTINEL_jwt-7c1d5e";
const SECRETS = [CREDENTIAL, COOKIE_VALUE, ACCESS_TOKEN] as const;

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

const json = (body: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extra },
  });

interface Scenario {
  readonly name: string;
  readonly route: string;
  readonly request: () => Request;
  readonly upstream: () => Response;
  /** Value the cookie's own Set-Cookie may carry, when the scenario sets it. */
  readonly ownCookieValue?: string;
}

function request(
  route: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; site?: string | null },
): Request {
  const headers: Record<string, string> = { ...init.headers };
  if (init.site !== null) headers["sec-fetch-site"] = init.site ?? "same-origin";
  return new Request(`${APP}/api/ph/${route}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

const authed = {
  "x-ph-identity": "user",
  authorization: `Bearer ${ACCESS_TOKEN}`,
  cookie: `ph_anon=${COOKIE_VALUE}`,
};
const anonymous = { "x-ph-identity": "anonymous", cookie: `ph_anon=${COOKIE_VALUE}` };
const postHeaders = { "content-type": "application/json" };

/** Upstream response headers that the proxy must never forward. */
const hostileHeaders = {
  "set-cookie": `ph_anon=${COOKIE_VALUE}; Path=/`,
  "x-anonymous-credential": COOKIE_VALUE,
  "x-debug-token": ACCESS_TOKEN,
};

const SCENARIOS: readonly Scenario[] = [
  {
    name: "research-create sets the cookie and strips the credential from the body",
    route: "research-create",
    request: () =>
      request("research-create", {
        method: "POST",
        headers: { ...postHeaders, "x-ph-identity": "anonymous" },
        body: "{}",
      }),
    upstream: () =>
      json(
        { ...createBody, anonymousCredential: CREDENTIAL, anonymousExpiresAt: FUTURE },
        201,
        hostileHeaders,
      ),
    ownCookieValue: CREDENTIAL,
  },
  {
    name: "research-create for a registered user",
    route: "research-create",
    request: () =>
      request("research-create", {
        method: "POST",
        headers: { ...postHeaders, ...authed },
        body: "{}",
      }),
    upstream: () => json(createBody, 201, hostileHeaders),
  },
  {
    name: "research-create with an unusable credential",
    route: "research-create",
    request: () =>
      request("research-create", {
        method: "POST",
        headers: { ...postHeaders, "x-ph-identity": "anonymous" },
        body: "{}",
      }),
    upstream: () =>
      json({ ...createBody, anonymousCredential: "bad value!", anonymousExpiresAt: FUTURE }, 201),
  },
  {
    name: "research-create with an already expired credential",
    route: "research-create",
    request: () =>
      request("research-create", {
        method: "POST",
        headers: { ...postHeaders, "x-ph-identity": "anonymous" },
        body: "{}",
      }),
    upstream: () =>
      json(
        {
          ...createBody,
          anonymousCredential: CREDENTIAL,
          anonymousExpiresAt: "2024-12-31T00:00:00.000Z",
        },
        201,
      ),
  },
  {
    name: "research-status for an anonymous caller with the cookie",
    route: "research-status",
    request: () => request("research-status", { headers: anonymous }),
    upstream: () => json({ status: "pending" }, 200, hostileHeaders),
  },
  {
    name: "research-results for a registered user",
    route: "research-results",
    request: () => request("research-results", { headers: authed }),
    upstream: () => json({ ok: true }, 200, hostileHeaders),
  },
  {
    name: "research-save with both token and cookie",
    route: "research-save",
    request: () =>
      request("research-save", {
        method: "POST",
        headers: { ...postHeaders, ...authed },
        body: "{}",
      }),
    upstream: () => json({ saved: true }, 200, hostileHeaders),
  },
  {
    name: "research-save answered ANONYMOUS_ACCESS_EXPIRED clears the cookie",
    route: "research-save",
    request: () =>
      request("research-save", {
        method: "POST",
        headers: { ...postHeaders, ...authed },
        body: "{}",
      }),
    upstream: () =>
      json({ code: "ANONYMOUS_ACCESS_EXPIRED", message: "Expired." }, 401, hostileHeaders),
  },
  {
    name: "AUTHENTICATION_REQUIRED for an anonymous caller clears the cookie",
    route: "research-results",
    request: () => request("research-results", { headers: anonymous }),
    upstream: () =>
      json({ code: "AUTHENTICATION_REQUIRED", message: "Sign in." }, 401, hostileHeaders),
  },
  {
    name: "upstream 500",
    route: "research-status",
    request: () => request("research-status", { headers: authed }),
    upstream: () => json({ code: "INTERNAL_ERROR", message: "Failed." }, 500, hostileHeaders),
  },
  {
    name: "upstream timeout or transport failure",
    route: "research-status",
    request: () => request("research-status", { headers: authed }),
    upstream: () => {
      throw new TypeError("network down");
    },
  },
  {
    name: "credential-clear",
    route: "credential-clear",
    request: () =>
      request("credential-clear", { method: "POST", headers: { ...postHeaders, ...anonymous } }),
    upstream: () => json({}),
  },
  {
    name: "unknown route",
    route: "admin",
    request: () => request("admin", { headers: authed }),
    upstream: () => json({}),
  },
  {
    name: "cross-site request",
    route: "research-status",
    request: () => request("research-status", { headers: authed, site: "cross-site" }),
    upstream: () => json({}),
  },
  {
    name: "wrong method",
    route: "research-status",
    request: () => request("research-status", { method: "OPTIONS", headers: { ...authed } }),
    upstream: () => json({}),
  },
  {
    name: "missing identity selector",
    route: "research-status",
    request: () =>
      request("research-status", {
        headers: { authorization: `Bearer ${ACCESS_TOKEN}`, cookie: `ph_anon=${COOKIE_VALUE}` },
      }),
    upstream: () => json({}),
  },
  {
    name: "wrong media type",
    route: "research-save",
    request: () =>
      request("research-save", {
        method: "POST",
        headers: { ...authed, "content-type": "text/plain" },
        body: "x",
      }),
    upstream: () => json({}),
  },
  {
    name: "oversize request body",
    route: "research-save",
    request: () =>
      request("research-save", {
        method: "POST",
        headers: { ...postHeaders, ...authed },
        body: JSON.stringify({ pad: "x".repeat(200_000) }),
      }),
    upstream: () => json({}),
  },
  {
    name: "user identity without a bearer token",
    route: "research-results",
    request: () =>
      request("research-results", {
        headers: { "x-ph-identity": "user", cookie: `ph_anon=${COOKIE_VALUE}` },
      }),
    upstream: () => json({}),
  },
  {
    name: "client-forged x-anonymous-credential header",
    route: "research-status",
    request: () =>
      request("research-status", {
        headers: { "x-ph-identity": "anonymous", "x-anonymous-credential": CREDENTIAL },
      }),
    upstream: () => json({ status: "pending" }, 200, hostileHeaders),
  },
];

function runScenario(scenario: Scenario, envOk = true) {
  const logs: ProxyLogEntry[] = [];
  const consoleLines: string[] = [];
  const fakeFetch = vi.fn(async () => scenario.upstream());
  const deps: ProxyDeps = {
    fetch: fakeFetch as unknown as typeof fetch,
    env: envOk
      ? {
          ok: true,
          env: {
            NEXT_PUBLIC_SUPABASE_URL: BASE,
            NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_testkey",
          },
        }
      : { ok: false, invalidNames: ["NEXT_PUBLIC_SUPABASE_URL"] },
    now: () => NOW_MS,
    newRequestId: () => "req-1",
    log: (entry) => {
      logs.push(entry);
      consoleLines.push(JSON.stringify(entry));
    },
  };
  return { deps, logs, consoleLines };
}

async function expectNoLeak(scenario: Scenario, envOk = true): Promise<void> {
  const { deps, logs, consoleLines } = runScenario(scenario, envOk);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const response = await handleProxyRequest(scenario.request(), scenario.route, deps);
    const body = await response.text();

    for (const secret of SECRETS) {
      // Only a research-create body could carry the credential; it must not.
      expect(body, `${scenario.name}: body`).not.toContain(secret);

      for (const [name, value] of response.headers) {
        if (name.toLowerCase() === "set-cookie") continue;
        expect(`${name}: ${value}`, `${scenario.name}: header ${name}`).not.toContain(secret);
      }

      for (const setCookie of response.headers.getSetCookie()) {
        if (secret === scenario.ownCookieValue) continue;
        expect(setCookie, `${scenario.name}: set-cookie`).not.toContain(secret);
      }

      for (const line of [...consoleLines, JSON.stringify(logs)]) {
        expect(line, `${scenario.name}: log`).not.toContain(secret);
      }
      const consoleOutput = JSON.stringify([
        errorSpy.mock.calls,
        logSpy.mock.calls,
        warnSpy.mock.calls,
      ]);
      expect(consoleOutput, `${scenario.name}: console`).not.toContain(secret);
    }

    // The access token never appears in any Set-Cookie, including the cookie's own.
    for (const setCookie of response.headers.getSetCookie()) {
      expect(setCookie).not.toContain(ACCESS_TOKEN);
    }
    // Any Set-Cookie on a response is the proxy's own ph_anon cookie, never an upstream one.
    for (const setCookie of response.headers.getSetCookie()) {
      expect(setCookie.startsWith("ph_anon=")).toBe(true);
      expect(setCookie).not.toContain("attacker");
    }
    expect(logs).toHaveLength(1);
  } finally {
    errorSpy.mockRestore();
    logSpy.mockRestore();
    warnSpy.mockRestore();
  }
}

describe("proxy no-secret-leakage (Property 8, proxy half)", () => {
  for (const scenario of SCENARIOS) {
    it(`leaks no credential, cookie value, or token: ${scenario.name}`, async () => {
      await expectNoLeak(scenario);
    });
  }

  it("leaks nothing when the public configuration is invalid", async () => {
    await expectNoLeak(
      {
        name: "invalid configuration",
        route: "research-status",
        request: () => request("research-status", { headers: authed }),
        upstream: () => json({}),
      },
      false,
    );
  });

  it("puts the credential only in the cookie's own Set-Cookie on research-create", async () => {
    const scenario = SCENARIOS[0] as Scenario;
    const { deps } = runScenario(scenario);
    const response = await handleProxyRequest(scenario.request(), scenario.route, deps);
    expect(response.status).toBe(201);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]?.startsWith(`ph_anon=${CREDENTIAL};`)).toBe(true);
    expect(await response.text()).not.toContain("anonymousCredential");
  });

  it("forwards the credential and token only upstream, never back to the browser", async () => {
    const scenario = SCENARIOS.find((item) => item.name.startsWith("research-save with both"));
    const { deps } = runScenario(scenario as Scenario);
    const upstreamHeaders: Headers[] = [];
    (deps as { fetch: typeof fetch }).fetch = (async (_url: unknown, init?: RequestInit) => {
      upstreamHeaders.push(new Headers(init?.headers));
      return json({ saved: true }, 200, hostileHeaders);
    }) as typeof fetch;
    const response = await handleProxyRequest(
      (scenario as Scenario).request(),
      "research-save",
      deps,
    );
    expect(upstreamHeaders[0]?.get("x-anonymous-credential")).toBe(COOKIE_VALUE);
    expect(upstreamHeaders[0]?.get("authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(response.headers.get("x-anonymous-credential")).toBeNull();
    expect(response.headers.get("x-debug-token")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});
