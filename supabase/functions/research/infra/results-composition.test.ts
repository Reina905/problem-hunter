import { describe, expect, it } from "vitest";
import { makeResultsComposition } from "./results-composition.ts";
import type { RpcClient } from "./supabase-client.ts";

const AGENT_ENV = {
  PAIN_POINTS_MAX: "10",
  COMPETITORS_PER_PAIN_POINT_MAX: "5",
  OPPORTUNITIES_PER_PAIN_POINT_MAX: "3",
  EVIDENCE_EXCERPT_MAX_CHARS: "500",
  AGENT_TIME_MARGIN_MS: "5000",
  RESULTS_PAGE_SIZE_MAX: "50",
};

describe("makeResultsComposition", () => {
  it("builds no database call before a use case runs", () => {
    const calls: string[] = [];
    const client: RpcClient = {
      rpc(name) {
        calls.push(name);
        return Promise.resolve({ data: null, error: null });
      },
    };

    const composition = makeResultsComposition(AGENT_ENV, { client });

    expect(calls).toEqual([]);
    expect(composition.settings).toMatchObject({ painPointsMax: 10, resultsPageSizeMax: 50 });
  });

  it("names the missing Supabase variables without values", () => {
    expect(() => makeResultsComposition({ ...AGENT_ENV, SUPABASE_URL: "http://x" })).toThrow(
      /SUPABASE_SERVICE_ROLE_KEY/,
    );
  });

  it("rejects an excerpt cap above the ceiling and a missing agent variable", () => {
    const client: RpcClient = { rpc: () => Promise.resolve({ data: null, error: null }) };
    expect(() =>
      makeResultsComposition({ ...AGENT_ENV, EVIDENCE_EXCERPT_MAX_CHARS: "5000" }, { client }),
    ).toThrow(/EVIDENCE_EXCERPT_MAX_CHARS/);
    expect(() =>
      makeResultsComposition({ ...AGENT_ENV, RESULTS_PAGE_SIZE_MAX: undefined }, { client }),
    ).toThrow(/RESULTS_PAGE_SIZE_MAX/);
  });
});
