import { describe, expect, it } from "vitest";
import { makeApplicationComposition } from "./application-composition.ts";
import { DatabaseError, type RpcClient } from "./supabase-client.ts";
import { makeSupabaseExportLimiter } from "./supabase-export-limiter.ts";
import { makeSupabaseResearchLibraryReader } from "./supabase-research-library-reader.ts";
const SECRET = "postgres://user:hunter2@db.example.com/postgres sb_secret_key";
const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const OPPORTUNITY = "33333333-3333-4333-8333-333333333333";
const APP_ENV = {
  EXPORT_LIMIT_ANONYMOUS_PER_PERIOD: "10",
  EXPORT_LIMIT_USER_PER_PERIOD: "50",
  EXPORT_LIMIT_PERIOD_SECONDS: "86400",
  EXPORT_MAX_BYTES: "262144",
  LIBRARY_PAGE_SIZE_MAX: "50",
};
interface Call {
  readonly name: string;
  readonly args: Record<string, unknown>;
}
function fakeClient(data: unknown, calls: Call[] = []): RpcClient {
  return {
    rpc(name, args) {
      calls.push({ name, args });
      return Promise.resolve({ data, error: null });
    },
  };
}
function sessionRow(id: string, createdAt = "2026-12-06T10:00:00.123456Z") {
  return {
    id,
    user_id: USER,
    anonymous_session_id: null,
    audience: "founders",
    region: "LATAM",
    industry: null,
    languages: ["en"],
    status: "completed",
    failure_code: null,
    failed_at_status: null,
    is_saved: true,
    created_at: createdAt,
    updated_at: createdAt,
    checkpoint: { ignored: true },
  };
}
const request = {
  owner: { kind: "user", userId: USER } as const,
  periodStart: new Date("2026-12-06T00:00:00.000Z"),
  sessionId: SESSION,
  opportunityId: OPPORTUNITY,
  kind: "kiro_spec" as const,
  limit: 50,
};
describe("makeSupabaseExportLimiter", () => {
  it("builds the record_export_usage request from the owner and parses an allowed decision", async () => {
    const calls: Call[] = [];
    const limiter = makeSupabaseExportLimiter(
      fakeClient({ decision: "allowed", repeat: false, count: 1, limit: 50 }, calls),
    );
    await expect(limiter.record(request)).resolves.toEqual({
      decision: "allowed",
      repeat: false,
      count: 1,
      limit: 50,
    });
    expect(calls).toEqual([
      {
        name: "record_export_usage",
        args: {
          p_owner_kind: "user",
          p_owner_id: USER,
          p_period_start: "2026-12-06T00:00:00.000Z",
          p_session_id: SESSION,
          p_opportunity_id: OPPORTUNITY,
          p_export_kind: "kiro_spec",
          p_limit: 50,
        },
      },
    ]);
  });
  it("sends the anonymous session id for an anonymous owner and parses a denial", async () => {
    const calls: Call[] = [];
    const limiter = makeSupabaseExportLimiter(
      fakeClient({ decision: "denied", repeat: false, count: 10, limit: 10 }, calls),
    );
    const result = await limiter.record({
      ...request,
      owner: { kind: "anonymous", anonymousSessionId: SESSION },
      limit: 10,
    });
    expect(result).toEqual({ decision: "denied", count: 10, limit: 10 });
    expect(calls[0]?.args).toMatchObject({ p_owner_kind: "anonymous", p_owner_id: SESSION });
  });
  it.each([
    null,
    "allowed",
    { decision: "maybe", repeat: false, count: 1, limit: 1 },
    { decision: "allowed", repeat: "no", count: 1, limit: 1 },
    { decision: "allowed", repeat: false, count: -1, limit: 1 },
    { decision: "allowed", repeat: false, count: 1, limit: 1, extra: SECRET },
    { decision: "denied", repeat: true, count: 1, limit: 1 },
  ])("rejects a malformed result without echoing it: %j", async (data) => {
    const error = await makeSupabaseExportLimiter(fakeClient(data))
      .record(request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).toBe("Database operation failed: record_export_usage");
  });
  it("normalizes an RPC failure and never serializes driver detail", async () => {
    const client: RpcClient = {
      rpc: () =>
        Promise.resolve({ data: null, error: { code: "P0001", message: SECRET } as never }),
    };
    const error = await makeSupabaseExportLimiter(client)
      .record(request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect(JSON.stringify(error)).not.toContain("hunter2");
    expect((error as Error).message).not.toContain("hunter2");
  });
  it("rejects an invalid limit before any call", async () => {
    const calls: Call[] = [];
    const limiter = makeSupabaseExportLimiter(fakeClient(null, calls));
    await expect(limiter.record({ ...request, limit: 0 })).rejects.toBeInstanceOf(DatabaseError);
    expect(calls).toEqual([]);
  });
});
describe("makeSupabaseResearchLibraryReader", () => {
  const query = { userId: USER, limit: 2, savedOnly: true, after: null };
  it("builds the request and parses rows and the last position", async () => {
    const calls: Call[] = [];
    const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const reader = makeSupabaseResearchLibraryReader(
      fakeClient(
        {
          items: [sessionRow(a), sessionRow(b, "2026-12-05T10:00:00.000001Z")],
          has_more: true,
          last_created_at: "2026-12-05T10:00:00.000001Z",
          last_id: b,
        },
        calls,
      ),
    );
    const rows = await reader.listUserSessions({
      ...query,
      after: { createdAt: "2026-12-07T00:00:00.000000Z", id: SESSION },
    });
    expect(calls[0]).toEqual({
      name: "list_user_research_sessions",
      args: {
        p_user_id: USER,
        p_limit: 2,
        p_saved_only: true,
        p_after_created_at: "2026-12-07T00:00:00.000000Z",
        p_after_id: SESSION,
      },
    });
    expect(rows.sessions.map((s) => s.id)).toEqual([a, b]);
    expect(rows.hasMore).toBe(true);
    expect(rows.last).toEqual({ createdAt: "2026-12-05T10:00:00.000001Z", id: b });
  });
  it("sends null cursor parameters on the first page and parses an empty page", async () => {
    const calls: Call[] = [];
    const reader = makeSupabaseResearchLibraryReader(
      fakeClient({ items: [], has_more: false, last_created_at: null, last_id: null }, calls),
    );
    await expect(reader.listUserSessions(query)).resolves.toEqual({
      sessions: [],
      last: null,
      hasMore: false,
    });
    expect(calls[0]?.args).toMatchObject({ p_after_created_at: null, p_after_id: null });
  });
  const good = {
    items: [sessionRow(SESSION)],
    has_more: false,
    last_created_at: "2026-12-06T10:00:00.123456Z",
    last_id: SESSION,
  };
  it.each([
    ["not an object", "x"],
    ["unknown field", { ...good, extra: 1 }],
    ["items missing", { ...good, items: undefined }],
    ["malformed row", { ...good, items: [{ id: SECRET }] }],
    [
      "more items than the limit",
      { ...good, items: [sessionRow(SESSION), sessionRow(SESSION), sessionRow(SESSION)] },
    ],
    ["another user's row", { ...good, items: [{ ...sessionRow(SESSION), user_id: SESSION }] }],
    [
      "anonymous row",
      {
        ...good,
        items: [{ ...sessionRow(SESSION), user_id: null, anonymous_session_id: SESSION }],
      },
    ],
    ["last position missing", { ...good, last_created_at: null, last_id: null }],
    ["last id mismatch", { ...good, last_id: USER }],
    ["timestamp without microseconds", { ...good, last_created_at: "2026-12-06T10:00:00Z" }],
    [
      "has_more on an empty page",
      { items: [], has_more: true, last_created_at: null, last_id: null },
    ],
  ])("rejects %s as a DatabaseError without detail", async (_label, data) => {
    const error = await makeSupabaseResearchLibraryReader(fakeClient(data))
      .listUserSessions(query)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });
  it("normalizes an RPC failure", async () => {
    const client: RpcClient = { rpc: () => Promise.reject(new Error(SECRET)) };
    const error = await makeSupabaseResearchLibraryReader(client)
      .listUserSessions(query)
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("Database operation failed: list_user_research_sessions");
  });
});
describe("makeApplicationComposition", () => {
  it("makes no database call and requires no provider variable at construction", () => {
    const calls: Call[] = [];
    const composition = makeApplicationComposition(APP_ENV, { client: fakeClient(null, calls) });
    expect(calls).toEqual([]);
    expect(composition.settings).toEqual({
      exportLimitAnonymous: 10,
      exportLimitUser: 50,
      exportPeriodSeconds: 86400,
      exportMaxBytes: 262144,
      libraryPageSizeMax: 50,
    });
  });
  it("names missing variables without values", () => {
    expect(() => makeApplicationComposition({ ...APP_ENV, EXPORT_MAX_BYTES: undefined })).toThrow(
      /EXPORT_MAX_BYTES/,
    );
    expect(() => makeApplicationComposition(APP_ENV)).toThrow(/SUPABASE_URL/);
    expect(() => makeApplicationComposition({ ...APP_ENV, SUPABASE_URL: "http://x" })).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
  });
  it("rejects an oversize export bound and an oversize library page bound", () => {
    const client = fakeClient(null);
    expect(() =>
      makeApplicationComposition({ ...APP_ENV, EXPORT_MAX_BYTES: "2000000" }, { client }),
    ).toThrow(/EXPORT_MAX_BYTES/);
    expect(() =>
      makeApplicationComposition({ ...APP_ENV, LIBRARY_PAGE_SIZE_MAX: "101" }, { client }),
    ).toThrow(/LIBRARY_PAGE_SIZE_MAX/);
  });
  it("authorizes before it reads: an export of a missing session touches no data function", async () => {
    const calls: Call[] = [];
    const composition = makeApplicationComposition(APP_ENV, { client: fakeClient(null, calls) });
    await expect(
      composition.exportOpportunity.specification(SESSION, OPPORTUNITY, {
        kind: "user",
        userId: USER,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls.map((c) => c.name)).toEqual(["find_session_by_id"]);
  });
  it("refuses an anonymous library request before any call", async () => {
    const calls: Call[] = [];
    const composition = makeApplicationComposition(APP_ENV, { client: fakeClient(null, calls) });
    await expect(
      composition.listResearchLibrary({ kind: "anonymous" }, { limit: 10 }),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_REQUIRED" });
    expect(calls).toEqual([]);
  });
  it("lists the library through the keyset function only", async () => {
    const calls: Call[] = [];
    const composition = makeApplicationComposition(APP_ENV, {
      client: fakeClient(
        { items: [], has_more: false, last_created_at: null, last_id: null },
        calls,
      ),
    });
    const page = await composition.listResearchLibrary(
      { kind: "user", userId: USER },
      { limit: 10 },
    );
    expect(page).toEqual({ items: [], nextCursor: null });
    expect(calls.map((c) => c.name)).toEqual(["list_user_research_sessions"]);
  });
});
