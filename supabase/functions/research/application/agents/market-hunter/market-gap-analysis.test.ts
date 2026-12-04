import { describe, expect, it } from "vitest";
import type { ResearchConfiguration } from "../../../domain/configuration.ts";
import { analysisFixtures } from "../../../testing/agent-fixtures.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { makeMarketGapAnalysisHandler } from "./market-gap-analysis.ts";

const settings: AgentSettings = {
  painPointsMax: 7,
  competitorsPerPainPointMax: 4,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 600,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 600_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};
const scopeLimits = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
};
const usage = { queries: 0, extractions: 0, analyses: 0, sources: 0 };
const REVIEW_TEXT = "The reminders are fine but the reporting is very limited and exports fail.";
const PRICING_TEXT = "The Pro plan costs 15 USD per month for each seat.";

function gapsOutput(gaps: unknown[], claims: unknown[], insufficientEvidence = false) {
  return { schemaVersion: 1, insufficientEvidence, claims, gaps };
}

async function setup() {
  const data = new InMemoryEvidenceData();
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const sessionId = data.createSession();
  runs.start(sessionId, "market_gap_analysis");
  const llm = new InMemoryLLMProvider();
  const searchCalls: unknown[] = [];

  const pool = new Map<string, PoolSource>();
  const addPooled = (url: string, sourceType: "reviews" | "web", text: string) => {
    const id = data.seedSource(sessionId, { sourceType, url, canonicalUrl: url });
    pool.set(url, {
      id,
      canonicalUrl: url,
      originalUrl: url,
      sourceType,
      origin: "extraction",
      provider: "tavily",
      discoveredByStage: "market_research",
      discoveryQuery: null,
      reusedFromCache: false,
      extractedContent: text,
      contentHash: null,
      contentTruncated: false,
    });
    return id;
  };
  const reviewId = addPooled("https://reviews.example.com/invoice-tool", "reviews", REVIEW_TEXT);
  addPooled("https://pricing.example.com/invoice-tool", "web", PRICING_TEXT);

  const sourceId = data.seedSource(sessionId, {
    sourceType: "community",
    url: "https://forum.example.com/t/x",
  });
  const painPoint = async (title: string) => {
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      {
        title,
        description: `${title}.`,
        affectedAudience: "freelancers",
        category: "cash flow",
        consequences: [],
        currentSolutions: [],
        evidence: [
          {
            sourceId,
            excerpt: "I wait six weeks",
            excerptOrigin: "extracted_content",
            evidenceClass: "direct",
          },
        ],
        claims: [],
      },
      {
        version: 1,
        stage: "pain_discovery",
        sequence: 1,
        used: usage,
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { batchIndex: 1 },
      },
    );
    await findings.persistValidationUnit(
      sessionId,
      {
        painPointId,
        estimatedIntensity: "high",
        observedFrequency: "recurring",
        validationStatus: "validated",
        independentSourceCount: 2,
        evidence: [],
        claims: [],
      },
      {
        version: 1,
        stage: "pain_validation",
        sequence: 1,
        used: usage,
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { painPointIndex: 1 },
      },
    );
    return painPointId;
  };
  const competitor = (
    name: string,
    painPointId: string,
    coverage: "partial" | "full",
    limitations: string[],
  ) =>
    findings.persistCompetitorUnit(
      sessionId,
      {
        name,
        competitorType: "direct",
        websiteUrl: null,
        features: [],
        businessModel: null,
        limitations,
        pricingStatus: "unavailable",
        pricing: null,
        painPointLinks: [{ painPointId, coverage, limitationNote: null, analysisSummary: null }],
        evidence: [],
        claims: [],
      },
      {
        version: 1,
        stage: "market_research",
        sequence: 1,
        used: usage,
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { painPointIndex: 1, economicDone: true },
      },
    );

  const open = await painPoint("Invoices are paid late");
  const covered = await painPoint("Zzz expenses are hard to track");
  await competitor("InvoiceTool", open, "partial", ["limited reporting"]);
  await competitor("ExpenseTool", covered, "full", []);

  const configuration: ResearchConfiguration = {
    audience: "Freelance designers",
    region: "Mexico",
    languages: ["en"],
  };
  const context = (): StageContext => ({
    sessionId,
    configuration,
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    services: {
      search: {
        search: (request) => {
          searchCalls.push(request);
          return Promise.resolve([]);
        },
      },
      extraction: { extract: () => Promise.reject(new Error("no extraction in this stage")) },
      analyze: (request) => llm.generate(request),
      economicData: { getIndicator: () => Promise.resolve([]) },
      researchPool: {
        getByCanonicalUrl: (_session, url) => Promise.resolve(pool.get(url) ?? null),
        listSources: () => Promise.resolve([...pool.values()]),
      },
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    },
  });
  return {
    data,
    llm,
    searchCalls,
    painPoints: { open, covered },
    reviewId,
    run: () =>
      makeMarketGapAnalysisHandler(
        { checkpoints, findings, runs, clock: new FixedClock() },
        settings,
      ).execute(context()),
  };
}

const reviewEvidence = {
  // Handles follow ascending canonical URL: pricing.example.com is S01, reviews.example.com is S02.
  handle: "S02",
  excerpt: "the reporting is very limited",
  origin: "extracted_content",
  class: "direct",
};
const gap = {
  painPoint: "P01",
  title: "No reporting for freelancers",
  description: "Existing tools offer limited reporting to solo freelancers.",
  claimRefs: [0],
  competitors: ["C01"],
};

describe("market gap analysis handler", () => {
  it("persists one interpretation-backed gap, skips a fully covered pain point, and is idempotent", async () => {
    const s = await setup();
    s.llm.script(
      gapsOutput(
        [gap],
        [
          {
            statement: "Reporting for solo freelancers appears underserved.",
            type: "interpretation",
            evidence: [reviewEvidence],
          },
        ],
      ),
    );

    await expect(s.run()).resolves.toBe("completed");

    const t = s.data.tables;
    const gaps = [...t.marketGaps.values()];
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.title).toBe("No reporting for freelancers");
    const claims = [...t.claims.values()].filter((c) => c.claimType === "interpretation");
    expect(claims.map((c) => c.statement)).toEqual([
      "Reporting for solo freelancers appears underserved.",
    ]);
    expect(t.marketGapClaims.size).toBe(1);
    const codes = [...t.limitations.values()].map((l) => l.code);
    expect(codes).toContain("no_gap_found");
    expect(codes).toContain("commercial_viability_unproven");
    // The pool already held sources, so nothing was searched, and one analysis ran.
    expect(s.searchCalls).toHaveLength(0);
    expect(s.llm.calls).toHaveLength(1);

    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(1);
    expect(s.llm.calls).toHaveLength(1);
  });

  it("discards a gap whose excerpt is not verbatim and persists nothing", async () => {
    const s = await setup();
    s.llm.script(
      gapsOutput(
        [gap],
        [
          {
            statement: "Reporting appears underserved.",
            type: "interpretation",
            evidence: [{ ...reviewEvidence, excerpt: "customers adore the reporting" }],
          },
        ],
      ),
    );

    await expect(s.run()).resolves.toBe("completed");

    expect(s.data.tables.marketGaps.size).toBe(0);
    const codes = [...s.data.tables.limitations.values()].map((l) => l.code);
    expect(codes).toContain("items_discarded");
    expect(codes).not.toContain("commercial_viability_unproven");
  });

  it("discards an output that labels the gap claim as a fact", async () => {
    const s = await setup();
    s.llm.script(
      gapsOutput(
        [gap],
        [{ statement: "Reporting is missing.", type: "fact", evidence: [reviewEvidence] }],
      ),
    );

    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(0);
  });

  it("propagates an analysis provider failure", async () => {
    const s = await setup();
    s.llm.failAlways("UNAVAILABLE");

    await expect(s.run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(s.data.tables.marketGaps.size).toBe(0);
  });
});

const gapFixture = analysisFixtures.marketGap;
const schemaInvalidKeys = Object.keys(gapFixture.invalid).filter(
  (key) => !(gapFixture.schemaValidInvalid as readonly string[]).includes(key),
);
const interpretation = (excerpt = reviewEvidence.excerpt, handle = "S02") => ({
  statement: "Reporting for solo freelancers appears underserved.",
  type: "interpretation",
  evidence: [{ ...reviewEvidence, handle, excerpt }],
});
const limitationCodes = (s: Awaited<ReturnType<typeof setup>>) =>
  [...s.data.tables.limitations.values()].map((l) => l.code);

describe("market gap analysis handler: response matrix", () => {
  it.each(schemaInvalidKeys)(
    "discards the schema-invalid response %s, persists nothing from it, and completes",
    async (key) => {
      const s = await setup();
      s.llm.script((gapFixture.invalid as Record<string, unknown>)[key]);
      await expect(s.run()).resolves.toBe("completed");
      expect(limitationCodes(s)).toContain("items_discarded");
      expect(s.data.tables.marketGaps.size).toBe(0);
      expect([...s.data.tables.marketGapClaims.values()]).toHaveLength(0);
    },
  );

  it("discards a gap whose claim cites a fabricated handle", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([gap], [interpretation(undefined, "S99")]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(0);
    expect(limitationCodes(s)).toContain("items_discarded");
  });

  it("discards a gap that names an unknown competitor handle", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([{ ...gap, competitors: ["C99"] }], [interpretation()]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(0);
    expect(limitationCodes(s)).toContain("items_discarded");
  });

  it("discards a gap for a Pain_Point handle that was not offered", async () => {
    const s = await setup();
    // Only the open Pain_Point is pending, so P02 does not exist.
    s.llm.script(gapsOutput([{ ...gap, painPoint: "P02" }], [interpretation()]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(0);
  });

  it("persists a gap once when a claim repeats and links it to the open Pain_Point only", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([{ ...gap, claimRefs: [0, 1] }], [interpretation(), interpretation()]));
    await expect(s.run()).resolves.toBe("completed");
    const t = s.data.tables;
    expect(t.marketGaps.size).toBe(1);
    expect(t.marketGapClaims.size).toBe(1);
    const [persisted] = [...t.marketGaps.values()];
    expect(persisted?.painPointId).toBe(s.painPoints.open);
    expect(persisted?.painPointId).not.toBe(s.painPoints.covered);
  });

  it("records a limitation and persists nothing for an empty response", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([], [], true));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.marketGaps.size).toBe(0);
    const codes = limitationCodes(s);
    expect(codes).toContain("insufficient_evidence");
    expect(codes).not.toContain("commercial_viability_unproven");
  });

  it("never bypasses no_gap_found: a gap for the fully covered Pain_Point is not offered or stored", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([{ ...gap, painPoint: "P02" }], [interpretation()]));
    await s.run();
    const covered = [...s.data.tables.marketGaps.values()].filter(
      (g) => g.painPointId === s.painPoints.covered,
    );
    expect(covered).toHaveLength(0);
    expect(limitationCodes(s)).toContain("no_gap_found");
    const sent = s.llm.calls[0]?.request.untrustedContent.join("\n") ?? "";
    expect(sent).not.toContain("Zzz expenses");
  });

  it("stores every gap claim as an interpretation, never a fact, and keeps the source reference", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([gap], [interpretation()]));
    await s.run();
    const t = s.data.tables;
    expect([...t.claims.values()].some((c) => c.claimType === "fact")).toBe(false);
    const gapClaimIds = new Set([...t.marketGapClaims.values()].map((l) => l.right));
    expect(gapClaimIds.size).toBe(1);
    expect([...t.evidence.values()].map((e) => e.sourceId)).toContain(s.reviewId);
  });

  it("records the Prompt_Version of the gap analysis and never searches when the pool is sufficient", async () => {
    const s = await setup();
    s.llm.script(gapsOutput([gap], [interpretation()]));
    await s.run();
    expect(
      [...s.data.tables.runs.values()].some((r) => r.promptVersion === gapFixture.promptVersion),
    ).toBe(true);
    expect(s.searchCalls).toHaveLength(0);
  });
});
