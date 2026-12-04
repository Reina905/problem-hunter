import { SpecificationResponseSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  type ApplicationSettings,
  ExportLimitExceededError,
  makeExportOpportunity,
  makeExportOwnerResolver,
  type ExportLimiter,
  type ExportOpportunity,
} from "../research/mod.ts";
import {
  ABSENT_ID,
  OPPORTUNITY_ID,
  completedSessionView,
  opportunityDetailRows,
  traceBundle,
} from "../research/testing/fixtures/export-fixtures.ts";
import { InMemoryExportLimiter } from "../research/testing/in-memory-export-limiter.ts";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import type { TraceBundle } from "../research/application/ports/results-reader.ts";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import { makeGenerateSpecificationHandler } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };
const SESSION_ID = completedSessionView.id;
const OTHER_SESSION_ID = "12121212-1212-4212-8212-121212121212";
const SETTINGS: ApplicationSettings = {
  exportLimitAnonymous: 2,
  exportLimitUser: 5,
  exportPeriodSeconds: 3600,
  exportMaxBytes: 1_000_000,
  libraryPageSizeMax: 50,
};

class CountingLimiter implements ExportLimiter {
  readonly inner = new InMemoryExportLimiter();
  calls = 0;
  record(request: Parameters<ExportLimiter["record"]>[0]) {
    this.calls += 1;
    return this.inner.record(request);
  }
}

interface Options {
  readonly trace?: TraceBundle | null;
  readonly settings?: Partial<ApplicationSettings>;
  readonly limiter?: ExportLimiter;
}

/** Real use case over in-memory stores. Only SESSION_ID owns the Opportunity. */
async function setup(options: Options = {}) {
  const harness = makeTestHarness();
  const logs: RouteLogEntry[] = [];
  const limiter = options.limiter ?? new CountingLimiter();
  const settings = { ...SETTINGS, ...options.settings };
  const trace = options.trace === undefined ? traceBundle : options.trace;
  const exportOpportunity = makeExportOpportunity({
    async getResearchStatus(sessionId, principal) {
      const view = await harness.getResearchStatus(sessionId, principal);
      return {
        ...view,
        configuration: completedSessionView.configuration,
        updatedAt: completedSessionView.updatedAt,
      };
    },
    resolveOwner: makeExportOwnerResolver({
      anonymousRepo: harness.anonymousRepo,
      hasher: harness.hasher,
      clock: harness.clock,
    }),
    reader: {
      async opportunityDetail(sessionId, opportunityId) {
        return sessionId === SESSION_ID && opportunityId === OPPORTUNITY_ID
          ? opportunityDetailRows
          : null;
      },
      async traceBundle(sessionId, opportunityId) {
        return sessionId === SESSION_ID && opportunityId === OPPORTUNITY_ID ? trace : null;
      },
    },
    limiter,
    clock: harness.clock,
    settings,
  });
  const handler = buildHandler(exportOpportunity, settings, logs);
  const user1Session = await harness.seedSession({
    id: SESSION_ID,
    owner: { kind: "user", userId: "user-1" },
    status: "completed",
  });
  const user1Other = await harness.seedSession({
    id: OTHER_SESSION_ID,
    owner: { kind: "user", userId: "user-1" },
    status: "completed",
  });
  return { harness, handler, logs, limiter, user1Session, user1Other };
}

function buildHandler(
  exportOpportunity: ExportOpportunity,
  settings: ApplicationSettings,
  logs: RouteLogEntry[],
) {
  return makeGenerateSpecificationHandler(
    { exportOpportunity, settings },
    {
      allowedOrigins: [ORIGIN],
      projectKeys: [ANON_KEY],
      verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
      log: (entry) => logs.push(entry),
      newRequestId: () => "req-1",
      now: () => 0,
    },
  );
}

function post(
  body: unknown,
  headers: Record<string, string> = {},
  method = "POST",
  rawBody?: string,
): Request {
  return new Request("https://example.test/functions/v1/generate-specification", {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "GET" || method === "OPTIONS" ? undefined : (rawBody ?? JSON.stringify(body)),
  });
}
const ask = (
  format: "json" | "markdown",
  headers: Record<string, string>,
  sessionId = SESSION_ID,
  opportunityId = OPPORTUNITY_ID,
) => post({ sessionId, opportunityId, format }, headers);
const OWNER = { authorization: "Bearer token-1" };
const countOf = (limiter: ExportLimiter): number => (limiter as CountingLimiter).calls;

/** Property 7: the authorization matrix. Validates: Requirements 25.2, 25.3, 28.4, 28.5, 28.6 */
describe("generate-specification", () => {
  describe("methods and input", () => {
    it.each(["GET", "PUT", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { handler } = await setup();
      const response = await handler(post({}, {}, method));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
    });
    it("answers preflight for allowed origins only", async () => {
      const { handler } = await setup();
      const ok = await handler(post(null, { origin: ORIGIN }, "OPTIONS"));
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await handler(post(null, { origin: "https://evil.example" }, "OPTIONS"));
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });
    it.each([
      [
        "extra field",
        { sessionId: SESSION_ID, opportunityId: OPPORTUNITY_ID, format: "json", x: 1 },
      ],
      [
        "owner field",
        { sessionId: SESSION_ID, opportunityId: OPPORTUNITY_ID, format: "json", userId: "user-2" },
      ],
      ["bad format", { sessionId: SESSION_ID, opportunityId: OPPORTUNITY_ID, format: "zip" }],
      ["bad uuid", { sessionId: "1' OR '1'='1", opportunityId: OPPORTUNITY_ID, format: "json" }],
      ["missing field", { sessionId: SESSION_ID, format: "json" }],
    ])("rejects %s with 400 and echoes nothing", async (_name, body) => {
      const { handler, limiter } = await setup();
      const response = await handler(post(body, OWNER));
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        code: "VALIDATION_FAILED",
        message: "The request could not be validated.",
      });
      expect(countOf(limiter)).toBe(0);
    });
    it("rejects malformed JSON with 400, a wrong media type with 415, a large body with 413", async () => {
      const { handler } = await setup();
      expect((await handler(post(null, OWNER, "POST", "{nope"))).status).toBe(400);
      const wrong = new Request("https://example.test/x", {
        method: "POST",
        headers: { "content-type": "text/plain", ...OWNER },
        body: "{}",
      });
      expect((await handler(wrong)).status).toBe(415);
      const big = await handler(post({ pad: "x".repeat(2000) }, OWNER));
      expect(big.status).toBe(413);
      expect((await big.json()).code).toBe("PAYLOAD_TOO_LARGE");
    });
  });

  describe("authorization matrix", () => {
    it("serves the owner user the json specification with no usage", async () => {
      const { handler, limiter } = await setup();
      const response = await handler(ask("json", OWNER));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const body = await response.json();
      expect(SpecificationResponseSchema.safeParse(body).success).toBe(true);
      expect(countOf(limiter)).toBe(0);
    });
    it("answers an anonymous owner of a session without the Opportunity with 404", async () => {
      const { handler, harness } = await setup();
      const created = await harness.createAnonymousSession();
      await harness.seedSession({
        id: "34343434-3434-4434-8434-343434343434",
        owner: created.owner,
        status: "completed",
      });
      // The Opportunity belongs to SESSION_ID only, so an anonymous owner of another id gets 404.
      const own = await handler(
        ask(
          "json",
          { "x-anonymous-credential": created.credential },
          "34343434-3434-4434-8434-343434343434",
        ),
      );
      expect(own.status).toBe(404);
    });
    it("serves an anonymous owner of the session that holds the Opportunity", async () => {
      const harness = makeTestHarness();
      const created = await harness.createAnonymousSession();
      // Re-key the stores: the anonymous session owns SESSION_ID.
      await harness.seedSession({ id: SESSION_ID, owner: created.owner, status: "completed" });
      const logs: RouteLogEntry[] = [];
      const limiter = new CountingLimiter();
      const exporter = makeExportOpportunity({
        getResearchStatus: async (sessionId, principal) => ({
          ...(await harness.getResearchStatus(sessionId, principal)),
          configuration: completedSessionView.configuration,
          updatedAt: completedSessionView.updatedAt,
        }),
        resolveOwner: makeExportOwnerResolver({
          anonymousRepo: harness.anonymousRepo,
          hasher: harness.hasher,
          clock: harness.clock,
        }),
        reader: {
          opportunityDetail: async () => opportunityDetailRows,
          traceBundle: async () => traceBundle,
        },
        limiter,
        clock: harness.clock,
        settings: SETTINGS,
      });
      const handler = buildHandler(exporter, SETTINGS, logs);
      const headers = {
        "x-anonymous-credential": created.credential,
        authorization: `Bearer ${ANON_KEY}`,
      };
      expect((await handler(ask("json", headers))).status).toBe(200);
      const file = await handler(ask("markdown", headers));
      expect(file.status).toBe(200);
      expect(countOf(limiter)).toBe(1);
      // Another anonymous session and an expired credential.
      const other = await harness.createAnonymousSession();
      const foreign = await handler(ask("json", { "x-anonymous-credential": other.credential }));
      expect(foreign.status).toBe(404);
      harness.clock.advanceSeconds(harness.settings.anonymousSessionTtlSeconds + 1);
      expect((await handler(ask("json", headers))).status).toBe(401);
      expect((await handler(ask("markdown", headers))).status).toBe(401);
      expect(countOf(limiter)).toBe(1);
    });
    it("answers another user, a missing session, and an Opportunity of another session with one 404", async () => {
      const { handler, limiter } = await setup();
      const other = { authorization: "Bearer token-2" };
      const responses = [
        await handler(ask("json", other)),
        await handler(ask("markdown", other)),
        await handler(ask("json", OWNER, ABSENT_ID)),
        await handler(ask("markdown", OWNER, ABSENT_ID)),
        await handler(ask("json", OWNER, SESSION_ID, ABSENT_ID)),
        await handler(ask("markdown", OWNER, OTHER_SESSION_ID)),
      ];
      const bodies = await Promise.all(
        responses.map(async (response) => {
          expect(response.status).toBe(404);
          return response.text();
        }),
      );
      expect(new Set(bodies).size).toBe(1);
      expect(countOf(limiter)).toBe(0);
    });
    it("rejects no credential, an unknown credential, and a forged token with 401", async () => {
      const { handler, limiter } = await setup();
      for (const headers of [
        {},
        { authorization: `Bearer ${ANON_KEY}` },
        { "x-anonymous-credential": "guess" },
        { authorization: "Bearer forged" },
      ]) {
        for (const format of ["json", "markdown"] as const) {
          const response = await handler(ask(format, headers));
          expect(response.status).toBe(401);
          expect((await response.json()).code).toBe("AUTHENTICATION_REQUIRED");
        }
      }
      expect(countOf(limiter)).toBe(0);
    });
    it("reads no identity from the body or the URL", async () => {
      const { handler } = await setup();
      const url = new URL("https://example.test/functions/v1/generate-specification");
      url.searchParams.set("userId", "user-1");
      const response = await handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sessionId: SESSION_ID,
            opportunityId: OPPORTUNITY_ID,
            format: "json",
          }),
        }),
      );
      expect(response.status).toBe(401);
    });
    it("answers 409 RESEARCH_NOT_COMPLETE for a session that is not completed, recording no usage", async () => {
      const harness = makeTestHarness();
      const limiter = new CountingLimiter();
      await harness.seedSession({
        id: SESSION_ID,
        owner: { kind: "user", userId: "user-1" },
        status: "pain_discovery",
      });
      const exporter = makeExportOpportunity({
        getResearchStatus: harness.getResearchStatus,
        resolveOwner: async () => ({ kind: "user", userId: "user-1" }),
        reader: {
          opportunityDetail: async () => opportunityDetailRows,
          traceBundle: async () => traceBundle,
        },
        limiter,
        clock: harness.clock,
        settings: SETTINGS,
      });
      const handler = buildHandler(exporter, SETTINGS, []);
      for (const format of ["json", "markdown"] as const) {
        const response = await handler(ask(format, OWNER));
        expect(response.status).toBe(409);
        expect((await response.json()).code).toBe("RESEARCH_NOT_COMPLETE");
      }
      expect(countOf(limiter)).toBe(0);
    });
  });

  describe("markdown document", () => {
    it("returns the Opportunity_File with the document headers", async () => {
      const { handler } = await setup({ settings: { exportMaxBytes: 262144 } });
      const response = await handler(ask("markdown", { ...OWNER, origin: ORIGIN }));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(response.headers.get("content-disposition")).toMatch(
        /^attachment; filename="[a-z0-9-]{1,48}\.md"$/,
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("access-control-allow-origin")).not.toBe("*");
      expect(response.headers.get("access-control-expose-headers")).toContain(
        "Content-Disposition",
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThanOrEqual(262144);
      expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
    });
    it("is byte-identical on repeat and counts one usage", async () => {
      const { handler, limiter } = await setup({ settings: { exportLimitUser: 1 } });
      const first = new Uint8Array(await (await handler(ask("markdown", OWNER))).arrayBuffer());
      const second = await handler(ask("markdown", OWNER));
      expect(second.status).toBe(200);
      const bytes = new Uint8Array(await second.arrayBuffer());
      expect(Buffer.from(bytes).equals(Buffer.from(first))).toBe(true);
      expect(countOf(limiter)).toBe(2);
      // A json preview in between is not an operation, and a new combination is denied.
      expect((await handler(ask("json", OWNER))).status).toBe(200);
      expect(countOf(limiter)).toBe(2);
    });
    it("answers 429 LIMIT_EXCEEDED with Retry-After and the export message at the limit", async () => {
      // The use case signals a denial; the route maps it.
      const denied = makeGenerateSpecificationHandler(
        {
          settings: SETTINGS,
          exportOpportunity: {
            specification: () => Promise.reject(new Error("unused")),
            kiroArchive: () => Promise.reject(new Error("unused")),
            opportunityFile: () => Promise.reject(new ExportLimitExceededError(1234.2)),
          },
        },
        {
          allowedOrigins: [ORIGIN],
          verifyAccessToken: (t) => Promise.resolve(TOKENS[t] ?? null),
          log: () => {},
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await denied(ask("markdown", OWNER));
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("1235");
      const body = await response.json();
      expect(body.code).toBe("LIMIT_EXCEEDED");
      expect(body.message).toMatch(/export limit/i);
      expect(body.message).not.toMatch(/active research/i);
    });
    it("delivers no document when the real use case is denied by the limiter", async () => {
      const limiter: ExportLimiter = {
        record: async (request) => ({
          decision: "denied",
          count: request.limit,
          limit: request.limit,
        }),
      };
      const { handler } = await setup({ limiter });
      const response = await handler(ask("markdown", OWNER));
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toMatch(/^[1-9]\d*$/);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect((await response.json()).code).toBe("LIMIT_EXCEEDED");
    });
  });

  describe("failures deliver nothing", () => {
    it("fails with 500 and no usage for an inconsistent trace", async () => {
      const { handler, limiter } = await setup({
        trace: { ...traceBundle, claims: traceBundle.claims.slice(1) },
      });
      for (const format of ["json", "markdown"] as const) {
        const response = await handler(ask(format, OWNER));
        expect(response.status).toBe(500);
        expect(response.headers.get("content-disposition")).toBeNull();
        expect(await response.json()).toEqual({
          code: "INTERNAL_ERROR",
          message: "Something went wrong. Please try again.",
        });
      }
      expect(countOf(limiter)).toBe(0);
    });
    it("fails with 500 and no usage when the document exceeds the size bound", async () => {
      const { handler, limiter } = await setup({ settings: { exportMaxBytes: 100 } });
      const response = await handler(ask("markdown", OWNER));
      expect(response.status).toBe(500);
      expect(response.headers.get("content-disposition")).toBeNull();
      expect(countOf(limiter)).toBe(0);
    });
    it("fails with 500 and no document when the limiter database fails", async () => {
      const limiter: ExportLimiter = {
        record: () => Promise.reject(new Error("pg password=hunter2 select * from export_usage")),
      };
      const { handler, logs } = await setup({ limiter });
      const response = await handler(ask("markdown", OWNER));
      expect(response.status).toBe(500);
      expect(response.headers.get("content-disposition")).toBeNull();
      const text = await response.text();
      expect(text + JSON.stringify(logs)).not.toMatch(/hunter2|export_usage|select/i);
    });
    it("rejects a failed structural check, a bad filename, an oversize body, and an invalid json view", async () => {
      const make = (exportOpportunity: Partial<ExportOpportunity>) =>
        buildHandler(
          {
            specification: () => Promise.reject(new Error("unused")),
            opportunityFile: () => Promise.reject(new Error("unused")),
            kiroArchive: () => Promise.reject(new Error("unused")),
            ...exportOpportunity,
          },
          SETTINGS,
          [],
        );
      const bytes = new TextEncoder().encode("# ok");
      for (const document of [
        { bytes, filename: "../etc/passwd.md", contentType: "text/markdown" },
        { bytes, filename: "Bad Name.md", contentType: "text/markdown" },
        {
          bytes: new Uint8Array(SETTINGS.exportMaxBytes + 1),
          filename: "good.md",
          contentType: "text/markdown",
        },
      ]) {
        const handler = make({ opportunityFile: () => Promise.resolve(document) });
        const response = await handler(ask("markdown", OWNER));
        expect(response.status).toBe(500);
        expect(response.headers.get("content-disposition")).toBeNull();
      }
      const invalid = make({
        specification: () => Promise.resolve({ nope: true } as never),
      });
      const response = await invalid(ask("json", OWNER));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("nope");
    });
  });

  describe("secrecy", () => {
    it("exposes no credential, hash, owner identifier, or stack trace in any response or log", async () => {
      const { handler, harness, logs } = await setup();
      const created = await harness.createAnonymousSession();
      const hash = await harness.hasher.hash(created.credential);
      const texts: string[] = [];
      for (const request of [
        ask("json", OWNER),
        ask("markdown", OWNER),
        ask("json", { authorization: "Bearer token-2" }),
        ask("json", { "x-anonymous-credential": created.credential }),
        ask("markdown", { "x-anonymous-credential": "bad-credential-value" }),
        ask("json", OWNER, ABSENT_ID),
        post({ bad: 1 }, OWNER),
      ]) {
        const response = await handler(request);
        texts.push(
          response.headers.get("content-type")?.includes("json") ? await response.text() : "",
        );
        texts.push(JSON.stringify([...response.headers.entries()]));
      }
      const everything = texts.join("\n") + JSON.stringify(logs);
      for (const secret of [
        created.credential,
        "bad-credential-value",
        hash,
        "token-1",
        "token-2",
        "user-1",
        created.anonymousSessionId,
      ]) {
        expect(everything).not.toContain(secret);
      }
      expect(everything).not.toMatch(/stack|\.ts:|node_modules/i);
      expect(logs).toHaveLength(7);
      expect(Object.keys(logs[0] ?? {}).sort()).toEqual([
        "durationMs",
        "event",
        "requestId",
        "route",
        "status",
      ]);
    });
  });
});
