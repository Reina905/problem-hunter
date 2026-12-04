import { describe, expect, it } from "vitest";
import { makeCachedAnalyze } from "../../../testing/cached-analyze.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import {
  adversarialSearchResult,
  analysisFixtures,
  searchResults,
} from "../../../testing/agent-fixtures.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import { InMemorySearchProvider } from "../../../testing/in-memory-search-provider.ts";
import type { StageContext, StageServices } from "../../ports/stage-handler.ts";
import { ProviderError } from "../../provider-error.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { makeAudienceResearchHandler } from "./audience-research.ts";
import { AUDIENCE_SYSTEM_INSTRUCTION } from "./prompts.ts";

// Feature: evidence-and-opportunities, Pain Hunter audience research handler
// **Validates: Requirements 3.4, 5.1, 5.4, 9.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 21.7**

const SESSION = "00000000-0000-4000-8000-0000000000aa";
const settings: AgentSettings = {
  painPointsMax: 10,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 500,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 120_000,
  providerTimeoutsMs: { llm: 20_000, search: 10_000, extraction: 10_000, economicData: 5_000 },
  llmMaxInputChars: 20_000,
};

function setup(attempt = 1) {
  const data = new InMemoryEvidenceData();
  data.createSession(SESSION);
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const runId = runs.start(SESSION, "audience_research");
  const llm = new InMemoryLLMProvider({ model: "test-model" });
  const search = new InMemorySearchProvider();
  const cached = makeCachedAnalyze(llm, SESSION);
  const handler = makeAudienceResearchHandler(
    { checkpoints, findings, runs, clock: new FixedClock() },
    settings,
  );
  const context: StageContext = {
    sessionId: SESSION,
    configuration: { audience: "Freelance designers", region: "Mexico", languages: ["en", "es"] },
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses: 16,
      maxConcurrency: 3,
    },
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt,
    services: {
      search,
      analyze: cached.analyze,
    } as unknown as StageServices,
  };
  return { data, handler, context, llm, search, runs, runId, checkpoints, cached };
}

function scriptSearches(search: InMemorySearchProvider): void {
  search
    .enqueue(searchResults.community)
    .enqueue(searchResults.web)
    .enqueue(searchResults.community)
    .enqueue(searchResults.web);
}

const validAudience = analysisFixtures.audience.valid as Record<string, unknown>;

describe("audience research handler", () => {
  it("runs the plan, analyzes untrusted parts, persists one profile, and records the run", async () => {
    const { data, handler, context, llm, search, runs, runId, checkpoints } = setup();
    scriptSearches(search);
    llm.script(validAudience);

    await expect(handler.execute(context)).resolves.toBe("completed");

    const requests = search.calls as { query: string; sourceType: string }[];
    expect(requests.map((r) => r.sourceType)).toEqual(["community", "web", "community", "web"]);
    for (const request of requests) {
      expect(request.query).toContain("Mexico");
      // Written in the entry's language, never with the language code as a word.
      expect(request.query).not.toMatch(/\b(en|es)\b/);
      expect(request.query).toMatch(/problems|challenges|problemas|desafíos/);
    }

    expect(llm.calls).toHaveLength(1);
    const sent = llm.calls[0]?.request;
    expect(sent?.systemInstruction).toBe(AUDIENCE_SYSTEM_INSTRUCTION);
    expect(sent?.systemInstruction).not.toContain("Freelance designers");
    expect(sent?.untrustedContent[0]).toBe("[CONFIG audience] Freelance designers");
    expect(sent?.untrustedContent.some((part) => part.startsWith("[S01 snippet]"))).toBe(true);

    const rows = [...data.tables.audiences.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.unit.builtWithoutEvidence).toBe(false);
    expect(rows[0]?.unit.queryPlan).toHaveLength(2);
    expect(rows[0]?.unit).not.toHaveProperty("quotes");

    expect(runs.details(runId)).toEqual({
      model: "test-model",
      promptVersion: "pain-hunter.audience@2",
    });
    const checkpoint = await checkpoints.load(SESSION, "audience_research");
    expect(checkpoint?.used).toMatchObject({ queries: 4, extractions: 0, analyses: 1 });
    expect(checkpoint?.used.sources).toBeLessThanOrEqual(6);
    expect(checkpoints.isComplete(SESSION, "audience_research")).toBe(true);
  });

  it("leaves one row and makes no new provider call when executed again", async () => {
    const { data, handler, context, llm, search } = setup();
    scriptSearches(search);
    llm.script(validAudience);
    await handler.execute(context);
    await expect(handler.execute({ ...context, attempt: 2 })).resolves.toBe("completed");
    expect(data.tables.audiences.size).toBe(1);
    expect(llm.calls).toHaveLength(1);
    expect(search.calls).toHaveLength(4);
  });

  it("builds the profile from the configuration alone when no source is accepted", async () => {
    const { data, handler, context, llm, search } = setup();
    search.setDefault([]);
    await expect(handler.execute(context)).resolves.toBe("completed");
    expect(llm.calls).toHaveLength(0);
    const unit = [...data.tables.audiences.values()][0]?.unit;
    expect(unit?.builtWithoutEvidence).toBe(true);
    expect(unit?.summary).toContain("Freelance designers");
    const codes = [...data.tables.limitations.values()].map((row) => row.code);
    expect(codes).toContain("no_sources_found");
  });

  it("drops queries with a foreign language, a control character, or blank text", async () => {
    const { data, handler, context, llm, search } = setup();
    scriptSearches(search);
    const entry = (text: string, language = "en") => ({
      stage: "pain_discovery",
      language,
      text,
      sourceType: "web",
    });
    llm.script({
      ...validAudience,
      queryPlan: [
        entry("  good query  "),
        entry("wrong language", "fr"),
        entry("bad\u0007control"),
        entry("   "),
      ],
    });
    await handler.execute(context);
    const unit = [...data.tables.audiences.values()][0]?.unit;
    expect(unit?.queryPlan.map((q) => q.text)).toEqual(["good query"]);
    const discarded = [...data.tables.limitations.values()].find(
      (r) => r.code === "items_discarded",
    );
    expect(discarded?.count).toBe(3);
  });

  it("keeps retrieved text in single-line parts so a forged label cannot start a part", async () => {
    const { handler, context, llm, search } = setup();
    search.setDefault([adversarialSearchResult]);
    llm.script(validAudience);
    await handler.execute(context);
    const parts = llm.calls[0]?.request.untrustedContent ?? [];
    expect(parts.every((part) => !part.includes("\n"))).toBe(true);
    expect(parts.filter((part) => part.startsWith("[CONFIG region]"))).toHaveLength(1);
  });

  it("falls back to a profile built from the configuration when the analysis is invalid", async () => {
    const { data, handler, context, llm, search, checkpoints } = setup();
    scriptSearches(search);
    llm.script(analysisFixtures.audience.invalid.missingField);
    await expect(handler.execute(context)).resolves.toBe("completed");
    const [profile] = [...data.tables.audiences.values()];
    expect(profile?.unit).toMatchObject({ builtWithoutEvidence: true });
    expect(await checkpoints.load(SESSION, "audience_research")).not.toBeNull();
  });

  it("propagates a search provider failure and persists nothing", async () => {
    const { data, handler, context, search } = setup();
    search.failWith("TIMEOUT");
    await expect(handler.execute(context)).rejects.toBeInstanceOf(ProviderError);
    expect(data.tables.audiences.size).toBe(0);
  });

  it("continues without persisting when the deadline stops the plan and attempts remain", async () => {
    const { data, handler, context, search } = setup();
    scriptSearches(search);
    const clock = new FixedClock();
    clock.advanceMs(0);
    const tight = makeAudienceResearchHandler(
      {
        checkpoints: new InMemoryCheckpointStore(data),
        findings: new InMemoryFindingsStore(data),
        runs: new InMemoryAgentRunRecorder(data),
        clock,
      },
      { ...settings, workerBudgetMs: 5_000 },
    );
    await expect(tight.execute(context)).resolves.toBe("continue");
    expect(data.tables.audiences.size).toBe(0);
    expect(handler.stage).toBe("audience_research");
  });

  describe("analysis matrix", () => {
    const fixture = analysisFixtures.audience;

    it.each(Object.keys(fixture.invalid))(
      "discards the %s response and continues with a configuration-only profile",
      async (key) => {
        const { data, handler, context, llm, search } = setup();
        scriptSearches(search);
        llm.script(fixture.invalid[key]);

        await expect(handler.execute(context)).resolves.toBe("completed");

        const [profile] = [...data.tables.audiences.values()];
        expect(profile?.unit).toMatchObject({ builtWithoutEvidence: true });
        expect(profile?.unit.queryPlan).toEqual([]);
      },
    );

    it("retries a provider failure of the analysis without persisting", async () => {
      const { data, handler, context, llm, search } = setup();
      scriptSearches(search);
      llm.failNext("RATE_LIMITED");
      await expect(handler.execute(context)).rejects.toMatchObject({ code: "RATE_LIMITED" });
      expect(data.tables.audiences.size).toBe(0);
    });

    it("finishes with a configuration-only profile when the provider is down on the last attempt", async () => {
      const { data, handler, context, llm, search } = setup(3);
      scriptSearches(search);
      llm.failNext("UNAVAILABLE");
      await expect(handler.execute(context)).resolves.toBe("completed");
      expect(data.tables.audiences.size).toBe(1);
      expect([...data.tables.limitations.values()].map((row) => row.code)).toContain(
        "stage_truncated",
      );
    });

    it("stores an empty profile when the model reports insufficient evidence", async () => {
      const { data, handler, context, llm, search } = setup();
      scriptSearches(search);
      llm.script({
        ...validAudience,
        insufficientEvidence: true,
        segments: [],
        communities: [],
        vocabulary: [],
        queryPlan: [],
        marketPhrases: [],
      });
      await expect(handler.execute(context)).resolves.toBe("completed");
      expect(data.tables.audiences.size).toBe(1);
      expect([...data.tables.audiences.values()][0]?.unit.queryPlan).toEqual([]);
    });

    it("combines two source types, keeps the profile an interpretation, and stays in budget", async () => {
      const { data, handler, context, llm, search, cached } = setup();
      scriptSearches(search);
      llm.script(validAudience);
      await handler.execute(context);
      const types = new Set((search.calls as { sourceType: string }[]).map((c) => c.sourceType));
      expect(types).toEqual(new Set(["community", "web"]));
      const unit = [...data.tables.audiences.values()][0]?.unit;
      expect(unit).not.toHaveProperty("quotes");
      expect(unit).not.toHaveProperty("testimonials");
      expect(cached.counters.counts(SESSION).analysesUsed).toBe(1);
    });

    it("misses the cached analysis when the Prompt_Version changes", async () => {
      const { handler, context, llm, search, cached } = setup();
      scriptSearches(search);
      llm.script(validAudience, validAudience);
      await handler.execute(context);
      const [sent] = cached.captured;
      if (sent === undefined) throw new Error("no analysis captured");
      expect(sent.descriptor.promptVersion).toBe(fixture.promptVersion);
      const before = llm.calls.length;

      await cached.analyze(sent.request, sent.descriptor);
      expect(llm.calls).toHaveLength(before);

      await cached.analyze(sent.request, {
        ...sent.descriptor,
        promptVersion: "pain-hunter.audience@99",
      });
      expect(llm.calls).toHaveLength(before + 1);
    });
  });
});
