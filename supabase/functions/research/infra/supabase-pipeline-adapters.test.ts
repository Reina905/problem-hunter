import { describe, expect, it } from "vitest";
import { makeBudgetEnforcer } from "../application/budget-enforcer.ts";
import { makeProgressReporter } from "../application/progress-reporter.ts";
import { DatabaseError, type RpcClient } from "./supabase-client.ts";
import { makeSupabaseAgentRunRepository } from "./supabase-agent-run-repository.ts";
import { makeSupabaseProgressCounter } from "./supabase-budget-counter.ts";
import {
  makeSupabaseProgressPublisher,
  makeSupabaseProgressStateReader,
} from "./supabase-progress-adapters.ts";
import { makeSupabaseResearchPool } from "./supabase-research-pool.ts";
import { makeSupabaseResearchSessionRepository } from "./supabase-research-session-repository.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";
const SECRET = "postgres://user:hunter2@db.example.com/postgres";

interface Call {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

function fakeClient(respond: (call: Call) => { data?: unknown; error?: { code?: string } }): {
  readonly client: RpcClient;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  const client: RpcClient = {
    rpc: (name, args) => {
      const call = { name, args };
      calls.push(call);
      const result = respond(call);
      return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
    },
  };
  return { client, calls };
}

const poolRow = {
  id: "s1",
  canonical_url: "https://example.com/a",
  url: "https://example.com/a?utm=1",
  source_type: "community",
  origin: "search",
  provider: "tavily",
  discovered_by_stage: "pain_discovery",
  discovery_query: "q",
  reused_from_cache: false,
  extracted_content: null,
  content_hash: null,
  content_truncated: false,
};

const newSource = {
  canonicalUrl: "https://example.com/a",
  originalUrl: "https://example.com/a?utm=1",
  sourceType: "community",
  origin: "search",
  provider: "tavily",
  discoveredByStage: "pain_discovery",
  discoveryQuery: "q",
  reusedFromCache: false,
  extractedContent: null,
  contentHash: null,
  contentTruncated: false,
} as const;

describe("SupabaseResearchPool", () => {
  it("adds a new source and reads it back", async () => {
    const { client, calls } = fakeClient((call) =>
      call.name === "add_pool_source"
        ? { data: [{ added: true, refused: false, source_id: "s1" }] }
        : { data: poolRow },
    );
    const result = await makeSupabaseResearchPool(client).addSource(SESSION, newSource, 5);
    expect(result).toMatchObject({ isNew: true, source: { id: "s1", originalUrl: poolRow.url } });
    expect(calls[0]?.args).toMatchObject({ p_session_id: SESSION, p_max_sources: 5 });
  });

  it("reports an existing URL as not new and a capped new URL as refused", async () => {
    const existing = fakeClient((call) =>
      call.name === "add_pool_source"
        ? { data: [{ added: false, refused: false, source_id: "s1" }] }
        : { data: poolRow },
    );
    expect(
      await makeSupabaseResearchPool(existing.client).addSource(SESSION, newSource, 1),
    ).toMatchObject({ isNew: false });
    const refused = fakeClient(() => ({
      data: [{ added: false, refused: true, source_id: null }],
    }));
    expect(await makeSupabaseResearchPool(refused.client).addSource(SESSION, newSource, 1)).toEqual(
      {
        refused: true,
      },
    );
    expect(refused.calls).toHaveLength(1);
  });

  it("lists, gets, and attaches content", async () => {
    const { client, calls } = fakeClient((call) => {
      if (call.name === "list_pool_sources") return { data: [poolRow] };
      if (call.name === "get_pool_source") return { data: null };
      return {};
    });
    const pool = makeSupabaseResearchPool(client);
    expect(await pool.listSources(SESSION)).toHaveLength(1);
    expect(await pool.getByCanonicalUrl(SESSION, "x")).toBeNull();
    await pool.attachContent(SESSION, "x", { text: "t", contentHash: "h", truncated: true });
    expect(calls[2]).toEqual({
      name: "attach_pool_content",
      args: {
        p_session_id: SESSION,
        p_canonical_url: "x",
        p_text: "t",
        p_content_hash: "h",
        p_truncated: true,
      },
    });
  });

  it("normalizes a malformed row and a database error without leaking text", async () => {
    const bad = fakeClient(() => ({ data: [{ ...poolRow, id: undefined, extra: SECRET }] }));
    const malformed = await makeSupabaseResearchPool(bad.client)
      .listSources(SESSION)
      .catch((e: unknown) => e);
    expect(malformed).toBeInstanceOf(DatabaseError);
    expect((malformed as Error).message).not.toContain("hunter2");
    const failing = fakeClient(() => ({ error: { code: "42501" } }));
    const error = await makeSupabaseResearchPool(failing.client)
      .listSources(SESSION)
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("Database operation failed: list_pool_sources (42501)");
  });
});

describe("SupabaseProgressCounter", () => {
  it("maps the boolean result and drives the enforcer", async () => {
    const answers = [true, false];
    const { client, calls } = fakeClient(() => ({ data: answers.shift() }));
    const enforcer = makeBudgetEnforcer(makeSupabaseProgressCounter(client));
    await enforcer.reserve(SESSION, "query", 3);
    await expect(enforcer.reserve(SESSION, "query", 3)).rejects.toMatchObject({
      limitName: "maxQueries",
    });
    expect(calls[0]).toEqual({
      name: "reserve_budget",
      args: { p_session_id: SESSION, p_counter: "query", p_limit: 3 },
    });
  });

  it("rejects a non-boolean result and normalizes failures", async () => {
    const odd = fakeClient(() => ({ data: "yes" }));
    await expect(
      makeSupabaseProgressCounter(odd.client).tryReserve(SESSION, "analysis", 1),
    ).rejects.toBeInstanceOf(DatabaseError);
    const failing = fakeClient(() => ({ error: { code: "XX000" } }));
    await expect(
      makeSupabaseProgressCounter(failing.client).tryReserve(SESSION, "analysis", 1),
    ).rejects.toThrow("Database operation failed: reserve_budget (XX000)");
  });
});

describe("SupabaseAgentRunRepository", () => {
  it("starts and finishes a run with fixed codes only", async () => {
    const { client, calls } = fakeClient((call) =>
      call.name === "start_agent_run" ? { data: "run-1" } : {},
    );
    const repository = makeSupabaseAgentRunRepository(client);
    const now = new Date("2026-01-01T00:00:00.000Z");
    const id = await repository.start({
      sessionId: SESSION,
      stage: "pain_discovery",
      agentType: "pain_hunter",
      now,
    });
    await repository.finish({ runId: id, status: "failed", errorCode: "STAGE_TIMEOUT", now });
    expect(id).toBe("run-1");
    expect(calls[1]).toEqual({
      name: "finish_agent_run",
      args: {
        p_run_id: "run-1",
        p_status: "failed",
        p_error_code: "STAGE_TIMEOUT",
        p_now: now.toISOString(),
      },
    });
  });

  it("rejects a start that returns no identifier", async () => {
    const { client } = fakeClient(() => ({ data: null }));
    await expect(
      makeSupabaseAgentRunRepository(client).start({
        sessionId: SESSION,
        stage: "pain_discovery",
        agentType: "pain_hunter",
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(DatabaseError);
  });
});

const sessionRow = {
  id: SESSION,
  user_id: "00000000-0000-4000-8000-0000000000aa",
  anonymous_session_id: null,
  audience: "freelancers",
  region: "CL",
  industry: null,
  languages: ["es"],
  status: "pain_discovery",
  failure_code: null,
  failed_at_status: null,
  is_saved: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

describe("progress adapters", () => {
  const stateData = {
    jobs: [
      {
        id: "j1",
        research_session_id: SESSION,
        stage: "pain_discovery",
        state: "running",
        attempts: 1,
        max_attempts: 3,
        lease_owner: "w",
        lease_expires_at: "2026-01-01T00:05:00.000Z",
        finished_at: null,
        failure_code: null,
        message_id: 7,
      },
    ],
    sources_found: 4,
    sources_reused_from_cache: 1,
  };

  it("reads session, jobs, and counts and publishes through the reporter", async () => {
    const { client, calls } = fakeClient((call) => {
      if (call.name === "find_session_by_id") return { data: sessionRow };
      if (call.name === "read_progress_state") return { data: stateData };
      return {};
    });
    const reporter = makeProgressReporter({
      reader: makeSupabaseProgressStateReader({
        client,
        sessions: makeSupabaseResearchSessionRepository(client),
        agentByStage: { pain_discovery: "pain_hunter" },
      }),
      publisher: makeSupabaseProgressPublisher(client),
      clock: { now: () => new Date(0) },
      minIntervalMs: 0,
      log: () => {},
    });
    await reporter.reportStatusChanged(SESSION);
    const published = calls.find((call) => call.name === "publish_progress_event");
    expect(published?.args).toMatchObject({
      p_session_id: SESSION,
      p_payload: { sourcesFound: 4, sourcesReusedFromCache: 1, activeAgentType: "pain_hunter" },
    });
  });

  it("returns null for an unknown session and rejects malformed state", async () => {
    const reader = makeSupabaseProgressStateReader({
      client: fakeClient(() => ({ data: null })).client,
      sessions: { findById: () => Promise.resolve(null) } as never,
      agentByStage: {},
    });
    expect(await reader.read(SESSION)).toBeNull();
    const bad = makeSupabaseProgressStateReader({
      client: fakeClient(() => ({ data: { jobs: "x", leak: SECRET } })).client,
      sessions: {
        findById: () => Promise.resolve({ id: SESSION }),
      } as never,
      agentByStage: {},
    });
    const error = await bad.read(SESSION).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("publisher failure is normalized", async () => {
    const failing = fakeClient(() => ({ error: { code: "P0001" } }));
    await expect(
      makeSupabaseProgressPublisher(failing.client).publish(SESSION, {} as never),
    ).rejects.toThrow("Database operation failed: publish_progress_event (P0001)");
  });
});
