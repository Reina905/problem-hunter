import { describe, expect, it } from "vitest";
import { DatabaseError, type RpcClient } from "./supabase-client.ts";
import { SupabaseResultsReader } from "./supabase-results-reader.ts";

const SECRET = "postgres://user:hunter2@db.example.com/postgres SELECT * FROM t";
const SESSION = "00000000-0000-4000-8000-0000000000b1";
const OPP = "00000000-0000-4000-8000-0000000000c1";

interface Call {
  name: string;
  args: Record<string, unknown>;
}

function fakeClient(responses: Record<string, unknown>): { client: RpcClient; calls: Call[] } {
  const calls: Call[] = [];
  const client: RpcClient = {
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({ data: responses[name] ?? null, error: null });
    },
  };
  return { client, calls };
}

describe("SupabaseResultsReader", () => {
  it("parses an overview with an empty session", async () => {
    const { client, calls } = fakeClient({
      read_overview: {
        audienceProfile: null,
        painPoints: [],
        opportunities: [],
        limitations: [{ stage: "pain_discovery", code: "no_economic_context", count: 1 }],
        competitorCount: 0,
        claimCountsByAuditStatus: {
          verified: 0,
          partially_supported: 0,
          unsupported: 0,
          contradicted: 0,
          needs_review: 0,
        },
      },
    });
    const rows = await new SupabaseResultsReader(client).overview(SESSION);
    expect(rows.audienceProfile).toBeNull();
    expect(rows.limitations[0]?.count).toBe(1);
    expect(calls).toEqual([{ name: "read_overview", args: { p_session_id: SESSION } }]);
  });

  it("maps a null detail result to null and passes scope arguments", async () => {
    const { client, calls } = fakeClient({});
    const reader = new SupabaseResultsReader(client);
    expect(await reader.opportunityDetail(SESSION, OPP)).toBeNull();
    expect(await reader.traceBundle(SESSION, OPP)).toBeNull();
    expect(await reader.opportunityAudit(SESSION, OPP)).toBeNull();
    expect(await reader.painPointDetail(SESSION, OPP)).toBeNull();
    expect(calls[0]?.args).toEqual({ p_session_id: SESSION, p_opportunity_id: OPP });
  });

  it("sends the evidence filter kind, id, limit, and cursor", async () => {
    const { client, calls } = fakeClient({
      read_evidence_page: { items: [], nextCursor: null },
    });
    const page = await new SupabaseResultsReader(client).evidencePage(
      SESSION,
      { kind: "claim", claimId: OPP },
      10.7,
      "c",
    );
    expect(page).toEqual({ items: [], nextCursor: null });
    expect(calls[0]?.args).toEqual({
      p_session_id: SESSION,
      p_kind: "claim",
      p_filter_id: OPP,
      p_limit: 10,
      p_cursor: "c",
    });
  });

  it("rejects a malformed row without leaking its content", async () => {
    const { client } = fakeClient({ read_pain_points: { painPoints: [{ title: SECRET }] } });
    const error = await new SupabaseResultsReader(client)
      .painPoints(SESSION)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("normalizes driver errors and thrown failures", async () => {
    const failing: RpcClient = {
      rpc: () =>
        Promise.resolve({ data: null, error: { code: "57014", message: SECRET } as never }),
    };
    const throwing: RpcClient = { rpc: () => Promise.reject(new Error(SECRET)) };
    for (const client of [failing, throwing]) {
      const error = await new SupabaseResultsReader(client)
        .traceBundle(SESSION, OPP)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DatabaseError);
      expect((error as Error).message).not.toContain("hunter2");
      expect((error as Error).message).not.toContain("SELECT");
    }
  });
});
