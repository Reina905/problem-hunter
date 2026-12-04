import { describe, expect, it } from "vitest";
import { createAgentRuntime, type RuntimeSettings } from "./agent-runtime.ts";
import { executePlan, resolvePlan, truncatePlan, SEARCH_PLANS, withRegion } from "./search-plan.ts";
import type { SearchRequest, SearchResult } from "../../ports/search-provider.ts";

const settings: RuntimeSettings = {
  agentTimeMarginMs: 1000,
  workerBudgetMs: 100_000,
  stageMaxAttempts: 3,
  providerTimeoutsMs: { llm: 4000, search: 2000, extraction: 3000, economicData: 1000 },
};

function setup(allotment: { queries: number; sources: number }) {
  const runtime = createAgentRuntime({
    settings,
    clock: { now: () => new Date(0) },
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    allotment: {
      queries: allotment.queries,
      extractions: 0,
      analyses: 0,
      sources: allotment.sources,
    },
    checkpoint: null,
  });
  const calls: SearchRequest[] = [];
  const search = {
    search(request: SearchRequest): Promise<SearchResult[]> {
      calls.push(request);
      const hits = Array.from({ length: request.maxResults }, (_, i) => ({
        url: `https://example.com/${calls.length}/${i}`,
        host: "example.com",
        title: "t",
        snippet: "s",
        sourceType: request.sourceType,
        provider: "tavily" as const,
        retrievedAt: new Date(0).toISOString(),
      }));
      return Promise.resolve(hits);
    },
  };
  return { runtime, calls, search };
}

describe("truncatePlan", () => {
  it("keeps one entry per source type before repeats", () => {
    const kept = truncatePlan(SEARCH_PLANS.pain_discovery, 4).map((e) => e.sourceType);
    expect(new Set(kept)).toEqual(
      new Set(["community", "tech_community", "developer_issues", "web"]),
    );
  });

  it("drops a second targeted entry before a web entry", () => {
    const kept = truncatePlan(SEARCH_PLANS.pain_discovery, 5).map((e) => e.sourceType);
    expect(kept.filter((t) => t === "web")).toHaveLength(2);
    expect(kept.filter((t) => t === "community")).toHaveLength(1);
  });
});

describe("truncatePlan web retention", () => {
  it("keeps web before a second community entry and preserves plan order", () => {
    expect(truncatePlan(SEARCH_PLANS.audience_research, 3).map((e) => e.sourceType)).toEqual([
      "community",
      "web",
      "web",
    ]);
    expect(truncatePlan(SEARCH_PLANS.audience_research, 2).map((e) => e.sourceType)).toEqual([
      "community",
      "web",
    ]);
  });

  it("returns the whole plan when the limit covers it and nothing for zero", () => {
    expect(truncatePlan(SEARCH_PLANS.pain_validation, 9)).toHaveLength(4);
    expect(truncatePlan(SEARCH_PLANS.pain_validation, 0)).toEqual([]);
  });
});

describe("resolvePlan", () => {
  it("rotates languages and limits advanced depth to floor(queries / 3)", () => {
    const plan = resolvePlan("market_research", ["en", "es"], 6);
    expect(plan.map((e) => e.language)).toEqual(["en", "es", "en", "es", "en", "es"]);
    expect(plan.filter((e) => e.depth === "advanced")).toHaveLength(2);
    expect(resolvePlan("pain_validation", ["en"], 4).every((e) => e.depth === "basic")).toBe(true);
  });
  it("orders the validation plan with first-person Source_Types first", () => {
    expect(resolvePlan("pain_validation", ["en"], 4).map((e) => e.sourceType)).toEqual([
      "community",
      "tech_community",
      "web",
      "reviews",
    ]);
    // A small allotment keeps the first-person entries, one per type.
    expect(resolvePlan("pain_validation", ["en"], 2).map((e) => e.sourceType)).toEqual([
      "community",
      "tech_community",
    ]);
  });
  it("gives only the pain_discovery community entries `advanced` depth", () => {
    const plan = resolvePlan("pain_discovery", ["en"], 6);
    expect(plan.map((e) => [e.sourceType, e.depth])).toEqual([
      ["community", "advanced"],
      ["tech_community", "basic"],
      ["developer_issues", "basic"],
      ["web", "basic"],
      ["community", "advanced"],
      ["web", "basic"],
    ]);
  });
  it("keeps the pain_discovery depth deterministic when the plan is truncated", () => {
    const small = resolvePlan("pain_discovery", ["en"], 4);
    expect(small.map((e) => [e.sourceType, e.depth])).toEqual([
      ["community", "advanced"],
      ["tech_community", "basic"],
      ["developer_issues", "basic"],
      ["web", "basic"],
    ]);
    expect(resolvePlan("pain_discovery", ["en"], 4)).toEqual(small);
    expect(resolvePlan("pain_discovery", ["en"], 0)).toEqual([]);
  });
  it("leaves every other stage `basic` apart from market_research", () => {
    for (const stage of [
      "audience_research",
      "pain_validation",
      "market_gap_analysis",
      "evidence_audit",
    ] as const) {
      expect(resolvePlan(stage, ["en"], 24).every((e) => e.depth === "basic")).toBe(true);
    }
  });
});

describe("executePlan", () => {
  it("puts the region in the query, sets the country code, and counts every call", async () => {
    const { runtime, calls, search } = setup({ queries: 4, sources: 40 });
    const out = await executePlan({ search }, runtime, {
      stage: "audience_research",
      region: "Chile",
      languages: ["es"],
      topicFor: () => "freelancers",
    });
    expect(calls).toHaveLength(4);
    expect(calls[0]?.query).toBe("freelancers Chile");
    expect(calls[0]?.countryCode).toBe("CL");
    expect(runtime.used().queries).toBe(4);
    expect(out.results).toHaveLength(20);
  });

  it("caps maxResults by remaining sources and skips at zero", async () => {
    const { runtime, calls, search } = setup({ queries: 4, sources: 7 });
    await executePlan({ search }, runtime, {
      stage: "audience_research",
      region: "Chile",
      languages: ["es"],
      topicFor: () => "x",
    });
    expect(calls.map((c) => c.maxResults)).toEqual([5, 2]);
    expect(runtime.used().queries).toBe(2);
    expect(runtime.limitations.count("allotment_exhausted")).toBe(1);
  });

  it("stops when the query allotment is smaller than the plan", async () => {
    const { runtime, calls, search } = setup({ queries: 2, sources: 40 });
    const out = await executePlan({ search }, runtime, {
      stage: "pain_validation",
      region: "Chile",
      languages: ["es"],
      topicFor: () => "x",
    });
    expect(calls.map((c) => c.sourceType)).toEqual(["community", "tech_community"]);
    expect(out.stoppedBy).toBeNull();
  });
  it("sends `advanced` depth only for the pain_discovery community queries", async () => {
    const { runtime, calls, search } = setup({ queries: 6, sources: 60 });
    await executePlan({ search }, runtime, {
      stage: "pain_discovery",
      region: "Chile",
      languages: ["es"],
      topicFor: () => "x",
    });
    expect(calls.map((c) => [c.sourceType, c.searchDepth])).toEqual([
      ["community", "advanced"],
      ["tech_community", "basic"],
      ["developer_issues", "basic"],
      ["web", "basic"],
      ["community", "advanced"],
      ["web", "basic"],
    ]);
  });
});

describe("withRegion", () => {
  it("appends the region once and never twice", () => {
    expect(withRegion("freelance designers", "Latin America")).toBe(
      "freelance designers Latin America",
    );
    expect(withRegion("designer client frustration latin america", "Latin America")).toBe(
      "designer client frustration latin america",
    );
    expect(withRegion("  nurses  ", "")).toBe("nurses");
  });
});
