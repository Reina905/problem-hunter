import { describe, expect, it, vi } from "vitest";
import { makeApiClient, type ApiClientDeps, type Identity } from "./api-client.ts";
import { CLIENT_ERROR_MESSAGES } from "./client-error.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OPPORTUNITY_ID = "22222222-2222-4222-8222-222222222222";
const PAIN_POINT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-01-01T00:00:00.000Z";

const OK_ENV: ApiClientDeps["env"] = {
  ok: true,
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "k",
  },
};

const STAGES = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
].map((stage) => ({ stage, state: "pending" }));

const statusBody = {
  session: {
    id: SESSION_ID,
    status: "pending",
    configuration: { audience: "Nurses", region: "Chile", languages: ["es"] },
    scope: "standard",
    isSaved: false,
    createdAt: NOW,
    updatedAt: NOW,
  },
  progress: {
    status: "pending",
    currentStageIndex: null,
    activeAgentType: null,
    stages: STAGES,
    sourcesFound: 0,
    sourcesReusedFromCache: 0,
    updatedAt: NOW,
  },
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function makeClient(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  overrides: Partial<ApiClientDeps> = {},
) {
  const fetchMock = vi.fn(fetchImpl);
  const client = makeApiClient({
    fetch: fetchMock as unknown as typeof fetch,
    getAccessToken: () => Promise.resolve("token-123"),
    env: OK_ENV,
    ...overrides,
  });
  return { client, fetchMock };
}

function headersOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): Record<string, string> {
  return (fetchMock.mock.calls[call]?.[1] as RequestInit).headers as Record<string, string>;
}

describe("Api_Client URLs and headers", () => {
  it("builds only same-origin /api/ph/<route> URLs for every route", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse({}, 500)));
    await client.createResearch({ audience: "a", region: "b", languages: ["es"] }, "anonymous");
    await client.getStatus(SESSION_ID, "anonymous");
    await client.getResults("research-results", { sessionId: SESSION_ID }, "anonymous");
    await client.getResults("pain-points", { sessionId: SESSION_ID }, "anonymous");
    await client.getResults(
      "pain-point-detail",
      { sessionId: SESSION_ID, painPointId: PAIN_POINT_ID },
      "anonymous",
    );
    await client.getResults("market-analysis", { sessionId: SESSION_ID }, "anonymous");
    await client.getResults("opportunities", { sessionId: SESSION_ID }, "anonymous");
    await client.getResults(
      "opportunity-detail",
      { sessionId: SESSION_ID, opportunityId: OPPORTUNITY_ID },
      "anonymous",
    );
    await client.getResults("evidence", { sessionId: SESSION_ID, limit: 20 }, "anonymous");
    await client.getResults(
      "opportunity-audit",
      { sessionId: SESSION_ID, opportunityId: OPPORTUNITY_ID },
      "anonymous",
    );
    await client.saveResearch(SESSION_ID);
    await client.listLibrary({ limit: 20, saved: true });
    await client.deleteResearch(SESSION_ID);
    await client.getSpecification(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    await client.downloadOpportunityFile(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    await client.downloadKiroArchive(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    await client.clearCredential();

    const urls = fetchMock.mock.calls.map((call) => call[0] as string);
    expect(urls).toHaveLength(17);
    for (const url of urls) {
      expect(url).toMatch(/^\/api\/ph\/[a-z-]+(\?[A-Za-z0-9=&%_-]*)?$/);
    }
    expect(urls[1]).toBe(`/api/ph/research-status?id=${SESSION_ID}`);
    expect(urls[8]).toBe(`/api/ph/evidence?sessionId=${SESSION_ID}&limit=20`);
    expect(urls[11]).toBe("/api/ph/research-library?limit=20&saved=true");
  });

  it("sends the identity header, the bearer token only for user or research-save, and no apikey", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse({}, 500)));
    await client.getStatus(SESSION_ID, "anonymous");
    await client.getStatus(SESSION_ID, "user");
    await client.saveResearch(SESSION_ID);
    await client.getSpecification(SESSION_ID, OPPORTUNITY_ID, "anonymous");

    expect(headersOf(fetchMock, 0)["x-ph-identity"]).toBe("anonymous");
    expect(headersOf(fetchMock, 0).Authorization).toBeUndefined();
    expect(headersOf(fetchMock, 1)["x-ph-identity"]).toBe("user");
    expect(headersOf(fetchMock, 1).Authorization).toBe("Bearer token-123");
    expect(headersOf(fetchMock, 2).Authorization).toBe("Bearer token-123");
    expect(headersOf(fetchMock, 3).Authorization).toBeUndefined();
    for (let call = 0; call < 4; call += 1) {
      const names = Object.keys(headersOf(fetchMock, call)).map((name) => name.toLowerCase());
      expect(names).not.toContain("apikey");
      expect(names).not.toContain("x-anonymous-credential");
    }
  });

  it("sends research-delete as a POST with the token, the id only, and never retries", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse({}, 503)));
    const result = await client.deleteResearch(SESSION_ID);
    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/ph/research-delete");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ sessionId: SESSION_ID });
    expect(headersOf(fetchMock).Authorization).toBe("Bearer token-123");
    expect(headersOf(fetchMock)["x-ph-identity"]).toBe("user");
  });
  it("parses the research-delete response and rejects an unexpected shape", async () => {
    const good = makeClient(() =>
      Promise.resolve(jsonResponse({ deleted: true, sessionId: SESSION_ID })),
    );
    expect(await good.client.deleteResearch(SESSION_ID)).toEqual({
      ok: true,
      value: { deleted: true, sessionId: SESSION_ID },
    });
    const bad = makeClient(() => Promise.resolve(jsonResponse({ deleted: false })));
    expect((await bad.client.deleteResearch(SESSION_ID)).ok).toBe(false);
  });
  it("sends the markdown format for the opportunity file and no query credential", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse({}, 500)));
    await client.downloadOpportunityFile(SESSION_ID, OPPORTUNITY_ID, "user");
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      sessionId: SESSION_ID,
      opportunityId: OPPORTUNITY_ID,
      format: "markdown",
    });
  });
});

describe("Api_Client request guards", () => {
  it("skips the request and answers not_found for a non-UUID identifier", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse(statusBody)));
    const results = await Promise.all([
      client.getStatus("not-a-uuid", "anonymous"),
      client.getResults("research-results", { sessionId: "../x" }, "user"),
      client.getResults(
        "pain-point-detail",
        { sessionId: SESSION_ID, painPointId: "nope" },
        "user",
      ),
      client.getResults("evidence", { sessionId: SESSION_ID, claimId: "x" }, "user"),
      client.saveResearch("x"),
      client.deleteResearch("x"),
      client.getSpecification(SESSION_ID, "x", "user"),
      client.downloadOpportunityFile("x", OPPORTUNITY_ID, "user"),
      client.downloadKiroArchive(SESSION_ID, "x", "user"),
    ]);
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("not_found");
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips the request for an invalid limit or cursor", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse(statusBody)));
    const badLimit = await client.listLibrary({ limit: 0 });
    const badCursor = await client.listLibrary({ limit: 10, cursor: "" });
    expect(badLimit.ok === false && badLimit.error.kind).toBe("validation");
    expect(badCursor.ok === false && badCursor.error.kind).toBe("validation");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns server without a request when the public configuration is invalid", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse(statusBody)), {
      env: { ok: false, invalidNames: ["NEXT_PUBLIC_SUPABASE_URL"] },
    });
    const result = await client.getStatus(SESSION_ID, "anonymous");
    expect(result.ok === false && result.error.kind).toBe("server");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Api_Client response handling", () => {
  it("returns the validated value for a valid body", async () => {
    const { client } = makeClient(() => Promise.resolve(jsonResponse(statusBody)));
    const result = await client.getStatus(SESSION_ID, "anonymous");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.session.id).toBe(SESSION_ID);
    }
  });

  it.each([
    ["a body that fails the schema", jsonResponse({ ...statusBody, extra: 1 })],
    [
      "a body that still carries a credential",
      jsonResponse({ ...statusBody, anonymousCredential: "secret" }),
    ],
    ["a body that is not JSON", new Response("<html>", { status: 200 })],
  ])("gives unexpected_response for %s", async (_name, response) => {
    const { client } = makeClient(() => Promise.resolve(response));
    const result = await client.getStatus(SESSION_ID, "anonymous");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        kind: "unexpected_response",
        message: CLIENT_ERROR_MESSAGES.unexpected_response,
      });
    }
  });

  it("gives unexpected_response for a results envelope that fails its schema", async () => {
    const { client } = makeClient(() =>
      Promise.resolve(
        jsonResponse({
          sessionId: SESSION_ID,
          sessionStatus: "completed",
          resultsComplete: true,
          data: {},
        }),
      ),
    );
    const result = await client.getResults("pain-points", { sessionId: SESSION_ID }, "anonymous");
    expect(result.ok === false && result.error.kind).toBe("unexpected_response");
  });

  it("maps errors without carrying server text and exposes Retry-After", async () => {
    const serverMessage = "stack trace at /srv/secret.ts <script>alert(1)</script>";
    const { client } = makeClient(() =>
      Promise.resolve(
        jsonResponse({ code: "LIMIT_EXCEEDED", message: serverMessage }, 429, {
          "Retry-After": "120",
        }),
      ),
    );
    const result = await client.createResearch(
      { audience: "a", region: "b", languages: ["es"] },
      "anonymous",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("limit_exceeded");
      expect(result.error.activeResearchLimit).toBe(true);
      expect(result.error.retryAfterSeconds).toBe(120);
      expect(JSON.stringify(result.error)).not.toContain("secret");
      expect(JSON.stringify(result.error)).not.toContain("script");
    }
  });

  it("keeps the ANONYMOUS_ACCESS_EXPIRED flag and maps non-JSON error bodies by status", async () => {
    const expired = makeClient(() =>
      Promise.resolve(jsonResponse({ code: "ANONYMOUS_ACCESS_EXPIRED", message: "x" }, 401)),
    );
    const first = await expired.client.saveResearch(SESSION_ID);
    expect(first.ok === false && first.error.anonymousAccessExpired).toBe(true);

    const plain = makeClient(() => Promise.resolve(new Response("oops", { status: 502 })));
    const second = await plain.client.getStatus(SESSION_ID, "anonymous");
    expect(second.ok === false && second.error.kind).toBe("server");
  });

  it("maps a transport failure to network", async () => {
    const { client } = makeClient(() => Promise.reject(new TypeError("Failed to fetch")));
    const result = await client.getStatus(SESSION_ID, "anonymous");
    expect(result.ok === false && result.error.kind).toBe("network");
  });

  it("treats clearCredential success as null", async () => {
    const { client } = makeClient(() => Promise.resolve(new Response(null, { status: 204 })));
    expect(await client.clearCredential()).toEqual({ ok: true, value: null });
  });
});

describe("Api_Client timeout and abort", () => {
  function neverResolving(): (url: string, init: RequestInit) => Promise<Response> {
    return (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
  }

  it("uses 15 s for JSON requests and 30 s for downloads, and reports timeout", async () => {
    const delays: number[] = [];
    const fireNow = ((callback: () => void, delay?: number) => {
      delays.push(delay ?? 0);
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout;
    const { client } = makeClient(neverResolving(), { setTimer: fireNow });

    const json = await client.getStatus(SESSION_ID, "anonymous");
    const download = await client.downloadKiroArchive(SESSION_ID, OPPORTUNITY_ID, "anonymous");

    expect(delays).toEqual([15_000, 30_000]);
    expect(json.ok === false && json.error.kind).toBe("timeout");
    expect(download.ok === false && download.error.kind).toBe("timeout");
  });

  it("aborts the request when the caller aborts, and reports network not timeout", async () => {
    const { client, fetchMock } = makeClient(neverResolving());
    const controller = new AbortController();
    const pending = client.getStatus(SESSION_ID, "anonymous", controller.signal);
    await Promise.resolve();
    controller.abort();
    const result = await pending;
    expect(result.ok === false && result.error.kind).toBe("network");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends no request when the signal is already aborted", async () => {
    const { client, fetchMock } = makeClient(() => Promise.resolve(jsonResponse(statusBody)));
    const controller = new AbortController();
    controller.abort();
    await client.getStatus(SESSION_ID, "anonymous", controller.signal);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Api_Client downloads", () => {
  function fileResponse(contentType: string, disposition: string | null): Response {
    const headers: Record<string, string> = { "Content-Type": contentType };
    if (disposition !== null) {
      headers["Content-Disposition"] = disposition;
    }
    return new Response("content", { status: 200, headers });
  }

  it("returns the blob with a validated filename", async () => {
    const { client } = makeClient(() =>
      Promise.resolve(
        fileResponse("text/markdown; charset=utf-8", 'attachment; filename="my-idea.md"'),
      ),
    );
    const result = await client.downloadOpportunityFile(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.filename).toBe("my-idea.md");
      expect(await result.value.blob.text()).toBe("content");
    }
  });

  it.each([
    ['attachment; filename="../etc/passwd.md"', "opportunity.md"],
    ['attachment; filename="My Idea.md"', "opportunity.md"],
    ['attachment; filename="idea.zip"', "opportunity.md"],
    ["attachment", "opportunity.md"],
    [null, "opportunity.md"],
  ])("falls back to a fixed markdown filename for %s", async (disposition, expected) => {
    const { client } = makeClient(() =>
      Promise.resolve(fileResponse("text/markdown", disposition)),
    );
    const result = await client.downloadOpportunityFile(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    expect(result.ok && result.value.filename).toBe(expected);
  });

  it("falls back to kiro-spec.zip for an unsafe archive filename", async () => {
    const { client } = makeClient(() =>
      Promise.resolve(fileResponse("application/zip", 'attachment; filename="a/b.zip"')),
    );
    const result = await client.downloadKiroArchive(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    expect(result.ok && result.value.filename).toBe("kiro-spec.zip");
  });

  it.each([
    ["text/html", "downloadOpportunityFile"],
    ["application/zip", "downloadOpportunityFile"],
    ["text/markdown", "downloadKiroArchive"],
    ["application/json", "downloadKiroArchive"],
  ] as const)("rejects content type %s for %s", async (contentType, method) => {
    const { client } = makeClient(() => Promise.resolve(fileResponse(contentType, null)));
    const result = await client[method](SESSION_ID, OPPORTUNITY_ID, "anonymous");
    expect(result.ok === false && result.error.kind).toBe("unexpected_response");
  });
});

describe("Api_Client never retries exports", () => {
  const identities: Identity[] = ["user", "anonymous"];
  const failures: ReadonlyArray<[string, () => Promise<Response>]> = [
    [
      "a 401",
      () => Promise.resolve(jsonResponse({ code: "AUTHENTICATION_REQUIRED", message: "x" }, 401)),
    ],
    ["a 429", () => Promise.resolve(jsonResponse({ code: "LIMIT_EXCEEDED", message: "x" }, 429))],
    ["a 500", () => Promise.resolve(new Response("boom", { status: 500 }))],
    [
      "a 503",
      () => Promise.resolve(new Response("busy", { status: 503, headers: { "Retry-After": "1" } })),
    ],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
    [
      "a wrong content type",
      () => Promise.resolve(new Response("x", { headers: { "Content-Type": "text/html" } })),
    ],
  ];

  it.each(failures)("sends exactly one request after %s", async (_name, respond) => {
    for (const identity of identities) {
      const { client, fetchMock } = makeClient(respond);
      await client.downloadOpportunityFile(SESSION_ID, OPPORTUNITY_ID, identity);
      await client.downloadKiroArchive(SESSION_ID, OPPORTUNITY_ID, identity);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });

  it("sends exactly one request after a timeout", async () => {
    const fireNow = ((callback: () => void) => {
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout;
    const { client, fetchMock } = makeClient(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("a", "AbortError")));
        }),
      { setTimer: fireNow },
    );
    await client.downloadKiroArchive(SESSION_ID, OPPORTUNITY_ID, "anonymous");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
