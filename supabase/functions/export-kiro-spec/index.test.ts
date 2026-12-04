import { describe, expect, it } from "vitest";
import type { RouteLogEntry } from "../_shared/route-http.ts";
import {
  type ApplicationSettings,
  ApplicationError,
  makeExportOpportunity,
  makeExportOwnerResolver,
} from "../research/mod.ts";
import type {
  ExportLimiter,
  ExportUsageDecision,
  ExportUsageRequest,
} from "../research/application/ports/export-limiter.ts";
import type { TraceBundle } from "../research/application/ports/results-reader.ts";
import {
  OPPORTUNITY_ID,
  SESSION_ID,
  CLAIM_FACT_ID,
  opportunityDetailRows,
  traceBundle,
} from "../research/testing/fixtures/export-fixtures.ts";
import { InMemoryExportLimiter } from "../research/testing/in-memory-export-limiter.ts";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import { makeExportKiroSpecHandler } from "./index.ts";

const ORIGIN = "https://app.example.com";
const ANON_KEY = "sb_publishable_test_key_0123456789";
const TOKENS: Record<string, string> = { "token-1": "user-1", "token-2": "user-2" };
const ANON_SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const PENDING_SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const ANON_OPPORTUNITY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const MISSING_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "postgres://secret-host/db";
const SETTINGS: ApplicationSettings = {
  exportLimitAnonymous: 2,
  exportLimitUser: 5,
  exportPeriodSeconds: 3600,
  exportMaxBytes: 1_000_000,
  libraryPageSizeMax: 50,
};

/** Counts calls and can hold each call at a gate. */
class SpyLimiter implements ExportLimiter {
  readonly inner = new InMemoryExportLimiter();
  readonly events: string[] = [];
  gate: Promise<void> | null = null;
  fail = false;
  calls = 0;
  async record(request: ExportUsageRequest): Promise<ExportUsageDecision> {
    this.calls += 1;
    this.events.push("record");
    if (this.gate !== null) await this.gate;
    if (this.fail) throw new Error(SECRET);
    return this.inner.record(request);
  }
}

interface SetupOptions {
  readonly limiter?: SpyLimiter;
  readonly settings?: Partial<ApplicationSettings>;
  readonly trace?: TraceBundle;
  /** Number of extra opportunities of the main session, for concurrency tests. */
  readonly extraOpportunities?: number;
}

const extraId = (index: number): string =>
  `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`;

async function setup(options: SetupOptions = {}) {
  const harness = makeTestHarness();
  await harness.seedSession({
    id: SESSION_ID,
    status: "completed",
    owner: { kind: "user", userId: "user-1" },
  });
  await harness.seedSession({
    id: PENDING_SESSION_ID,
    status: "pain_discovery",
    owner: { kind: "user", userId: "user-1" },
  });
  const anonymous = await harness.createAnonymousSession();
  await harness.seedSession({ id: ANON_SESSION_ID, status: "completed", owner: anonymous.owner });
  const otherAnonymous = await harness.createAnonymousSession();

  const owners = new Map<string, string>([
    [OPPORTUNITY_ID, SESSION_ID],
    [ANON_OPPORTUNITY_ID, ANON_SESSION_ID],
  ]);
  for (let index = 1; index <= (options.extraOpportunities ?? 0); index += 1) {
    owners.set(extraId(index), SESSION_ID);
  }
  const baseTrace = options.trace ?? traceBundle;
  const limiter = options.limiter ?? new SpyLimiter();
  const exportOpportunity = makeExportOpportunity({
    getResearchStatus: harness.getResearchStatus,
    resolveOwner: makeExportOwnerResolver({
      anonymousRepo: harness.anonymousRepo,
      hasher: harness.hasher,
      clock: harness.clock,
    }),
    reader: {
      async opportunityDetail(sessionId, opportunityId) {
        if (owners.get(opportunityId) !== sessionId) return null;
        return { ...opportunityDetailRows, opportunityId };
      },
      async traceBundle(sessionId, opportunityId) {
        if (owners.get(opportunityId) !== sessionId) return null;
        return { ...baseTrace, opportunityId };
      },
    },
    limiter,
    clock: harness.clock,
    settings: { ...SETTINGS, ...options.settings },
  });
  const logs: RouteLogEntry[] = [];
  const handler = makeExportKiroSpecHandler(
    { exportOpportunity },
    {
      allowedOrigins: [ORIGIN],
      projectKeys: [ANON_KEY],
      verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
      log: (entry) => logs.push(entry),
      newRequestId: () => "req-1",
      now: () => 0,
    },
  );
  return { harness, handler, limiter, logs, anonymous, otherAnonymous };
}

function post(
  body: unknown,
  headers: Record<string, string> = {},
  options: { method?: string; raw?: string } = {},
): Request {
  return new Request("https://example.test/functions/v1/export-kiro-spec", {
    method: options.method ?? "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: options.method === "GET" ? undefined : (options.raw ?? JSON.stringify(body)),
  });
}

const exportBody = (sessionId = SESSION_ID, opportunityId = OPPORTUNITY_ID) => ({
  sessionId,
  opportunityId,
});
const asUser = (token = "token-1") => ({ authorization: `Bearer ${token}` });
const asAnonymous = (credential?: string): Record<string, string> => ({
  authorization: `Bearer ${ANON_KEY}`,
  ...(credential === undefined ? {} : { "x-anonymous-credential": credential }),
});

const decoder = new TextDecoder();

/** Independent minimal reader: central directory first, then each local entry. */
function readZip(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  let position = view.getUint32(eocd + 16, true);
  const entries = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(position, true)).toBe(0x02014b50);
    expect(view.getUint16(position + 10, true)).toBe(0);
    const size = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const local = view.getUint32(position + 42, true);
    const name = decoder.decode(zip.subarray(position + 46, position + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    entries.set(name, decoder.decode(zip.subarray(start, start + size)));
    position += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function expectNoArchive(response: Response): Promise<{ code: string; message: string }> {
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("content-disposition")).toBeNull();
  const text = await response.text();
  expect(text).not.toContain("PK");
  expect(text).not.toContain(SECRET);
  const body = JSON.parse(text) as { code: string; message: string };
  expect(Object.keys(body).sort()).toEqual(["code", "message"]);
  return body;
}

// Feature: application, Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically
describe("export-kiro-spec (Property 7: Validates Requirements 26.1, 26.9, 26.14, 26.15, 27.7, 27.8, 27.9, 28.1, 28.4, 28.5, 28.6, 28.9, 28.13, 35.4, 35.5)", () => {
  describe("methods and body", () => {
    it.each(["GET", "PUT", "DELETE"])("rejects %s with 405 and Allow", async (method) => {
      const { handler, limiter } = await setup();
      const response = await handler(post(null, asUser(), { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
      await expectNoArchive(response);
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("answers preflight for allowed origins only", async () => {
      const { handler } = await setup();
      const ok = await handler(post(null, {}, { method: "OPTIONS", raw: "" }));
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      const denied = await handler(
        post(null, { origin: "https://evil.example" }, { method: "OPTIONS", raw: "" }),
      );
      expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    });

    it.each([
      ["a missing opportunityId", { sessionId: SESSION_ID }, 400],
      ["an extra field", { ...exportBody(), prompt: "x" }, 400],
      ["an owner field", { ...exportBody(), userId: "user-2" }, 400],
      ["a non-uuid session", { sessionId: "../etc/passwd", opportunityId: OPPORTUNITY_ID }, 400],
      ["an injection string", { sessionId: SESSION_ID, opportunityId: "1' OR '1'='1" }, 400],
      ["an array body", [exportBody()], 400],
      ["a null body", null, 400],
    ])("rejects %s with %i and records nothing", async (_name, body, status) => {
      const { handler, limiter } = await setup();
      const response = await handler(post(body, asUser()));
      expect(response.status).toBe(status);
      expect((await expectNoArchive(response)).code).toBe("VALIDATION_FAILED");
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("rejects malformed JSON, a wrong content type, and an oversized body", async () => {
      const { handler, limiter } = await setup();
      const malformed = await handler(post(null, asUser(), { raw: "{not json" }));
      expect(malformed.status).toBe(400);
      await expectNoArchive(malformed);
      const wrongType = await handler(
        post(exportBody(), { ...asUser(), "content-type": "text/plain" }),
      );
      expect(wrongType.status).toBe(415);
      await expectNoArchive(wrongType);
      const oversized = await handler(post({ ...exportBody(), pad: "x".repeat(2000) }, asUser()));
      expect(oversized.status).toBe(413);
      await expectNoArchive(oversized);
      expect((limiter as SpyLimiter).calls).toBe(0);
    });
  });

  describe("authorization matrix", () => {
    it("delivers the archive to the registered owner with the download headers", async () => {
      const { handler, limiter } = await setup();
      const response = await handler(post(exportBody(), asUser()));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/zip");
      const disposition = response.headers.get("content-disposition") ?? "";
      const match = /^attachment; filename="([a-z0-9-]{1,48})\.zip"$/.exec(disposition);
      expect(match).not.toBeNull();
      const slug = match?.[1] as string;
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(response.headers.get("access-control-expose-headers")).toContain(
        "Content-Disposition",
      );
      expect(response.headers.get("access-control-expose-headers")).toContain("Retry-After");

      const entries = readZip(bytes);
      expect([...entries.keys()]).toEqual([
        `${slug}/.kiro/specs/${slug}/requirements.md`,
        `${slug}/.kiro/specs/${slug}/design.md`,
        `${slug}/.kiro/specs/${slug}/tasks.md`,
      ]);
      expect(entries.get(`${slug}/.kiro/specs/${slug}/requirements.md`)).toContain(CLAIM_FACT_ID);
      expect((limiter as SpyLimiter).calls).toBe(1);
    });

    it("delivers the archive to the owning anonymous session", async () => {
      const { handler, anonymous } = await setup();
      const response = await handler(
        post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asAnonymous(anonymous.credential)),
      );
      expect(response.status).toBe(200);
      expect(readZip(new Uint8Array(await response.arrayBuffer())).size).toBe(3);
    });

    it("answers other users, other anonymous sessions, missing sessions, and foreign Opportunities with one 404", async () => {
      const { handler, anonymous, otherAnonymous, limiter } = await setup();
      const responses = await Promise.all([
        handler(post(exportBody(), asUser("token-2"))),
        handler(post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asUser())),
        handler(
          post(
            exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID),
            asAnonymous(otherAnonymous.credential),
          ),
        ),
        handler(post(exportBody(SESSION_ID, OPPORTUNITY_ID), asAnonymous(anonymous.credential))),
        handler(post(exportBody(MISSING_ID, OPPORTUNITY_ID), asUser())),
        // An Opportunity of another session, requested through an owned session.
        handler(post(exportBody(SESSION_ID, ANON_OPPORTUNITY_ID), asUser())),
        handler(post(exportBody(SESSION_ID, MISSING_ID), asUser())),
      ]);
      const bodies: string[] = [];
      for (const response of responses) {
        expect(response.status).toBe(404);
        bodies.push(JSON.stringify(await expectNoArchive(response)));
      }
      expect(new Set(bodies).size).toBe(1);
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("rejects an expired, unknown, or missing credential and an invalid token with 401", async () => {
      const { handler, harness, anonymous, limiter } = await setup();
      const noCredential = await handler(
        post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asAnonymous()),
      );
      const unknown = await handler(
        post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asAnonymous("unknown")),
      );
      const badToken = await handler(post(exportBody(), asUser("token-x")));
      harness.clock.advanceSeconds(86400 + 1);
      const expired = await handler(
        post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asAnonymous(anonymous.credential)),
      );
      for (const response of [noCredential, unknown, badToken, expired]) {
        expect(response.status).toBe(401);
        expect((await expectNoArchive(response)).code).toBe("AUTHENTICATION_REQUIRED");
      }
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("refuses a session that is not completed with 409 and records nothing", async () => {
      const { handler, limiter } = await setup();
      const response = await handler(
        post(exportBody(PENDING_SESSION_ID, OPPORTUNITY_ID), asUser()),
      );
      expect(response.status).toBe(409);
      expect((await expectNoArchive(response)).code).toBe("RESEARCH_NOT_COMPLETE");
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("never reads an identity from the body", async () => {
      const { handler } = await setup();
      const response = await handler(post({ ...exportBody(), userId: "user-1" }, {}));
      expect(response.status).toBe(400);
    });
  });

  describe("usage and limits", () => {
    it("records usage after validation and before the archive is delivered", async () => {
      const limiter = new SpyLimiter();
      let release: () => void = () => undefined;
      limiter.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { handler } = await setup({ limiter });
      const pending = handler(post(exportBody(), asUser()));
      const state = await Promise.race([
        pending.then(() => "delivered"),
        new Promise((r) => setTimeout(() => r("held"), 20)),
      ]);
      expect(state).toBe("held");
      expect(limiter.events).toEqual(["record"]);
      release();
      expect((await pending).status).toBe(200);
    });

    it("counts a repeat of the same Opportunity once and returns identical bytes", async () => {
      const { handler } = await setup({ settings: { exportLimitUser: 1 } });
      const first = await handler(post(exportBody(), asUser()));
      const second = await handler(post(exportBody(), asUser()));
      expect(second.status).toBe(200);
      expect(new Uint8Array(await second.arrayBuffer())).toEqual(
        new Uint8Array(await first.arrayBuffer()),
      );
    });

    it("answers 429 LIMIT_EXCEEDED with Retry-After and no archive when the limit is reached", async () => {
      const { handler, harness } = await setup({
        settings: { exportLimitUser: 1 },
        extraOpportunities: 1,
      });
      expect((await handler(post(exportBody(), asUser()))).status).toBe(200);
      const denied = await handler(post(exportBody(SESSION_ID, extraId(1)), asUser()));
      expect(denied.status).toBe(429);
      expect(denied.headers.get("retry-after")).toBe("3600");
      expect(denied.headers.get("access-control-expose-headers")).toContain("Retry-After");
      expect((await expectNoArchive(denied)).code).toBe("LIMIT_EXCEEDED");
      // A new period allows the export again.
      harness.clock.advanceSeconds(3600);
      expect((await handler(post(exportBody(SESSION_ID, extraId(1)), asUser()))).status).toBe(200);
    });

    it("lets exactly L of N concurrent distinct exports through", async () => {
      const limit = 3;
      const total = 8;
      const { handler } = await setup({
        settings: { exportLimitUser: limit },
        extraOpportunities: total,
      });
      const responses = await Promise.all(
        Array.from({ length: total }, (_, index) =>
          handler(post(exportBody(SESSION_ID, extraId(index + 1)), asUser())),
        ),
      );
      const allowed = responses.filter((response) => response.status === 200);
      const denied = responses.filter((response) => response.status === 429);
      expect(allowed).toHaveLength(limit);
      expect(denied).toHaveLength(total - limit);
      for (const response of denied) {
        expect(response.headers.get("retry-after")).not.toBeNull();
        await expectNoArchive(response);
      }
    });
  });

  describe("failures deliver no archive", () => {
    it("fails with a fixed 500 when the limiter throws", async () => {
      const limiter = new SpyLimiter();
      limiter.fail = true;
      const { handler } = await setup({ limiter });
      const response = await handler(post(exportBody(), asUser()));
      expect(response.status).toBe(500);
      expect((await expectNoArchive(response)).code).toBe("INTERNAL_ERROR");
    });

    it("fails with 500 when the stored trace is inconsistent", async () => {
      const { handler, limiter } = await setup({
        trace: { ...traceBundle, claims: traceBundle.claims.slice(1) },
      });
      const response = await handler(post(exportBody(), asUser()));
      expect(response.status).toBe(500);
      await expectNoArchive(response);
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("fails with 500 when the archive exceeds the size limit", async () => {
      const { handler, limiter } = await setup({ settings: { exportMaxBytes: 100 } });
      const response = await handler(post(exportBody(), asUser()));
      expect(response.status).toBe(500);
      await expectNoArchive(response);
      expect((limiter as SpyLimiter).calls).toBe(0);
    });

    it("maps an unexpected exception from the use case to a fixed 500", async () => {
      const handler = makeExportKiroSpecHandler(
        {
          exportOpportunity: {
            specification: () => Promise.reject(new Error(SECRET)),
            opportunityFile: () => Promise.reject(new Error(SECRET)),
            kiroArchive: () =>
              Promise.reject(new ApplicationError("INTERNAL_ERROR", new Error(SECRET))),
          },
        },
        {
          allowedOrigins: [ORIGIN],
          verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
          log: () => undefined,
          newRequestId: () => "r",
          now: () => 0,
        },
      );
      const response = await handler(post(exportBody(), asUser()));
      expect(response.status).toBe(500);
      await expectNoArchive(response);
    });
  });

  it("logs one entry per request without credentials or identifiers", async () => {
    const { handler, logs, anonymous } = await setup();
    await handler(
      post(exportBody(ANON_SESSION_ID, ANON_OPPORTUNITY_ID), asAnonymous(anonymous.credential)),
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]?.route).toBe("export-kiro-spec");
    const text = JSON.stringify(logs);
    for (const secret of [anonymous.credential, ANON_SESSION_ID, ANON_OPPORTUNITY_ID, "token-1"]) {
      expect(text).not.toContain(secret);
    }
  });
});
