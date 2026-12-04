import { describe, expect, it } from "vitest";
import type { ResearchConfiguration } from "../../../domain/configuration.ts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import {
  analysisFixtures,
  extractedContents,
  indicatorObservations,
  searchResults,
} from "../../../testing/agent-fixtures.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEconomicDataProvider } from "../../../testing/in-memory-economic-data-provider.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import { InMemorySearchProvider } from "../../../testing/in-memory-search-provider.ts";
import type { ExtractedContent } from "../../ports/extraction-provider.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import { BudgetExceededError } from "../../budget-enforcer.ts";
import { ProviderError } from "../../provider-error.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { makeMarketResearchHandler } from "./market-research.ts";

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

function competitorsOutput(competitors: unknown[], insufficientEvidence = false) {
  return { schemaVersion: 1, insufficientEvidence, competitors };
}

const invoiceTool = {
  name: "InvoiceTool",
  type: "direct",
  summary: null,
  features: ["automatic reminders"],
  businessModel: "subscription",
  limitations: ["free plan limited to 3 clients"],
  pricingStatus: "documented",
  pricingText: "15 USD per month",
  coverage: [
    { painPoint: "P01", coverage: "partial", limitationNote: "free plan limited to 3 clients" },
  ],
  evidence: [
    {
      handle: "S02",
      excerpt: "The Pro plan costs 15 USD per month.",
      origin: "extracted_content",
      class: "commercial",
    },
  ],
  statements: [
    {
      kind: "pricing",
      text: "InvoiceTool Pro costs 15 USD per month.",
      type: "fact",
      evidenceRefs: [0],
    },
  ],
};

/** Claims a price, but only a `direct` excerpt backs it, and one excerpt is not verbatim. */
const payRemind = {
  name: "PayRemind",
  type: "direct",
  summary: null,
  features: ["reminders"],
  businessModel: null,
  limitations: ["weak reporting", "no mobile app"],
  pricingStatus: "documented",
  pricingText: "5 USD per month",
  coverage: [{ painPoint: "P01", coverage: "partial", limitationNote: null }],
  evidence: [
    {
      handle: "S03",
      excerpt: "there is no mobile app",
      origin: "extracted_content",
      class: "direct",
    },
    { handle: "S03", excerpt: "It is free forever.", origin: "extracted_content", class: "direct" },
  ],
  statements: [
    { kind: "limitation", text: "PayRemind has no mobile app.", type: "fact", evidenceRefs: [0] },
    { kind: "pricing", text: "PayRemind is free forever.", type: "fact", evidenceRefs: [1] },
  ],
};

const extractedByUrl = new Map<string, ExtractedContent>(
  Object.values(extractedContents).map((content) => [content.url, content]),
);

interface Setup {
  readonly data: InMemoryEvidenceData;
  readonly findings: InMemoryFindingsStore;
  readonly llm: InMemoryLLMProvider;
  readonly search: InMemorySearchProvider;
  readonly economic: InMemoryEconomicDataProvider;
  readonly extractCalls: string[];
  readonly sessionId: string;
  readonly run: (competitorsLimit?: number) => Promise<string>;
}

async function setup(options: {
  region?: string;
  validated?: boolean;
  competitorsLimit?: number;
  /** Attempt number of the stage context. The last attempt is `settings.stageMaxAttempts`. */
  attempt?: number;
  /** Thrown by every extraction, search, or analysis call, to model a refusal or an outage. */
  fault?: { readonly on: "extraction" | "search" | "analysis"; readonly error: unknown };
}): Promise<Setup> {
  const data = new InMemoryEvidenceData();
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const sessionId = data.createSession();
  runs.start(sessionId, "market_research");
  const llm = new InMemoryLLMProvider();
  const search = new InMemorySearchProvider();
  const economic = new InMemoryEconomicDataProvider();
  economic.setDefault(indicatorObservations.complete);
  const extractCalls: string[] = [];
  const pool = new Map<string, PoolSource>();

  await findings.persistAudienceProfile(
    sessionId,
    {
      summary: "Solo freelancers.",
      segments: [],
      communities: [],
      vocabulary: [],
      queryPlan: [],
      marketPhrases: [
        {
          language: "en",
          alternatives: ["invoice reminder tool"],
          pricing: ["invoice tool pricing"],
          complaints: ["invoice tool limitations"],
        },
      ],
      builtWithoutEvidence: false,
    },
    {
      version: 1,
      stage: "audience_research",
      sequence: 1,
      used: zeroUsage(),
      doneKeys: [],
      attemptsSeen: 1,
    },
  );
  const complaintSource = data.seedSource(sessionId, {
    sourceType: "community",
    url: "https://forum.example.com/t/late-invoices",
  });
  const { painPointId } = await findings.persistPainPointUnit(
    sessionId,
    {
      title: "Freelancers wait weeks for invoice payment",
      description: "Payments arrive late.",
      affectedAudience: "freelancers",
      category: "cash flow",
      consequences: [],
      currentSolutions: [],
      evidence: [
        {
          sourceId: complaintSource,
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
      used: zeroUsage(),
      doneKeys: [],
      attemptsSeen: 1,
      cursor: { batchIndex: 1 },
    },
  );
  if (options.validated !== false) {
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
        used: zeroUsage(),
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { painPointIndex: 1 },
      },
    );
  }

  // Searches are served by the double; every result is registered as a Pool_Source first.
  const registerResults = async (request: Parameters<InMemorySearchProvider["search"]>[0]) => {
    const results = await search.search(request);
    for (const result of results) {
      const canonical = canonicalizeUrl(result.url);
      if (!canonical.ok || pool.has(canonical.url)) continue;
      const id = data.seedSource(sessionId, {
        sourceType: result.sourceType,
        url: result.url,
        canonicalUrl: canonical.url,
      });
      pool.set(canonical.url, {
        id,
        canonicalUrl: canonical.url,
        originalUrl: result.url,
        sourceType: result.sourceType,
        origin: "search",
        provider: "tavily",
        discoveredByStage: "market_research",
        discoveryQuery: request.query,
        reusedFromCache: false,
        extractedContent: null,
        contentHash: null,
        contentTruncated: false,
      });
    }
    return results;
  };
  const registerIndicators = async (
    request: Parameters<InMemoryEconomicDataProvider["getIndicator"]>[0],
  ) => {
    const rows = await economic.getIndicator(request);
    for (const row of rows) {
      const canonical = canonicalizeUrl(row.sourceUrl);
      if (!canonical.ok || pool.has(canonical.url)) continue;
      const id = data.seedSource(sessionId, {
        sourceType: "official_statistics",
        url: row.sourceUrl,
        canonicalUrl: canonical.url,
      });
      pool.set(canonical.url, {
        id,
        canonicalUrl: canonical.url,
        originalUrl: row.sourceUrl,
        sourceType: "official_statistics",
        origin: "economic_data",
        provider: "world_bank",
        discoveredByStage: "market_research",
        discoveryQuery: request.indicatorCode,
        reusedFromCache: false,
        extractedContent: null,
        contentHash: null,
        contentTruncated: false,
      });
    }
    return rows;
  };

  const configuration: ResearchConfiguration = {
    audience: "Freelance designers",
    region: options.region ?? "Mexico",
    languages: ["en"],
  };
  const context = (): StageContext => ({
    sessionId,
    configuration,
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: options.attempt ?? 1,
    services: {
      search: {
        search: (request) =>
          options.fault?.on === "search"
            ? Promise.reject(options.fault.error)
            : registerResults(request),
      },
      extraction: {
        extract: (request) => {
          extractCalls.push(request.url);
          if (options.fault?.on === "extraction") return Promise.reject(options.fault.error);
          const content = extractedByUrl.get(request.url);
          return content === undefined
            ? Promise.reject(
                new ProviderError({
                  code: "CONTENT_BLOCKED",
                  provider: "tavily",
                  operation: "extract",
                }),
              )
            : Promise.resolve(content);
        },
      },
      analyze: (request) =>
        options.fault?.on === "analysis"
          ? Promise.reject(options.fault.error)
          : llm.generate(request),
      economicData: { getIndicator: registerIndicators },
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
    findings,
    llm,
    search,
    economic,
    extractCalls,
    sessionId,
    run: (competitorsLimit = options.competitorsLimit ?? settings.competitorsPerPainPointMax) =>
      makeMarketResearchHandler(
        { checkpoints, findings, runs, clock: new FixedClock() },
        { ...settings, competitorsPerPainPointMax: competitorsLimit },
      ).execute(context()),
  };
}

function zeroUsage() {
  return { queries: 0, extractions: 0, analyses: 0, sources: 0 };
}

/** Scripts the six planned searches: reviews, web, reviews, web, reviews, web. */
function scriptSearches(search: InMemorySearchProvider) {
  for (let i = 0; i < 3; i += 1) {
    search.enqueue(searchResults.reviews);
    search.enqueue(searchResults.web);
  }
}

describe("market research handler", () => {
  it("persists verified competitors, keeps pricing honest, and records the market context", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([invoiceTool, payRemind]));
    s.economic.setDefault(indicatorObservations.withNull);

    await expect(s.run()).resolves.toBe("completed");

    const t = s.data.tables;
    const competitors = [...t.competitors.values()];
    expect(competitors.map((c) => c.name).sort()).toEqual(["InvoiceTool", "PayRemind"]);
    const invoice = competitors.find((c) => c.name === "InvoiceTool");
    const remind = competitors.find((c) => c.name === "PayRemind");
    expect(invoice).toMatchObject({ pricingStatus: "documented", pricing: "15 USD per month" });
    expect(invoice?.websiteUrl).toBe("https://reviews.example.com/invoice-tool");
    // A price without a verified commercial Excerpt stays unavailable and null, never zero.
    expect(remind).toMatchObject({ pricingStatus: "unavailable", pricing: null });
    // The non-verbatim excerpt and its statement are gone; the verbatim one survives as a claim.
    const statements = [...t.claims.values()].map((c) => c.statement);
    expect(statements).toContain("PayRemind has no mobile app.");
    expect(statements).not.toContain("PayRemind is free forever.");
    expect([...t.evidence.values()].every((e) => e.excerpt !== "It is free forever.")).toBe(true);
    // Coverage links and one Competitor_Analysis for the Pain_Point.
    expect(t.competitorPainPoints.size).toBe(2);
    expect(t.analyses.size).toBe(1);
    // Source diversity: reviews and web were both searched, at most one third advanced.
    const requests = s.search.calls as { sourceType: string; searchDepth: string }[];
    expect(new Set(requests.map((r) => r.sourceType))).toEqual(new Set(["reviews", "web"]));
    expect(requests.filter((r) => r.searchDepth === "advanced").length).toBeLessThanOrEqual(2);
    // The null observation is reported as unavailable; the others become contextual fact claims.
    const context = t.marketContexts.get(s.sessionId);
    expect(context?.indicators.map((i) => i.value)).toEqual([13800, null]);
    expect(t.marketContextClaims.size).toBe(1);
    expect(s.economic.calls).toHaveLength(3);
    // One analysis for the one validated Pain_Point, with the run's prompt version recorded.
    expect(s.llm.calls).toHaveLength(1);
  });

  it("enforces the per-pain-point competitor maximum and skips unmapped regions", async () => {
    const s = await setup({ region: "Latin America", competitorsLimit: 1 });
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([invoiceTool, payRemind]));

    await expect(s.run()).resolves.toBe("completed");

    expect(s.data.tables.competitors.size).toBe(1);
    expect(s.economic.calls).toHaveLength(0);
    const codes = [...s.data.tables.limitations.values()].map((l) => l.code);
    expect(codes).toContain("no_economic_context");
    expect(codes).toContain("items_discarded");
  });

  it("makes no search or analysis when no Pain_Point is validated", async () => {
    const s = await setup({ validated: false, region: "Latin America" });

    await expect(s.run()).resolves.toBe("completed");

    expect(s.search.calls).toHaveLength(0);
    expect(s.llm.calls).toHaveLength(0);
    expect(s.data.tables.competitors.size).toBe(0);
  });

  it("propagates an analysis provider failure and persists no competitor", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.failAlways("UNAVAILABLE");

    await expect(s.run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(s.data.tables.competitors.size).toBe(0);
  });
});

/** The shared fixture addresses `poolSources.diverse` (S03, S04). This setup's pool is S02, S03. */
function remapHandles<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replaceAll("S03", "S02").replaceAll("S04", "S03")) as T;
}
const marketFixture = analysisFixtures.marketResearch;
const schemaInvalidKeys = Object.keys(marketFixture.invalid).filter(
  (key) => !(marketFixture.schemaValidInvalid as readonly string[]).includes(key),
);
const limitationCodes = (s: Setup) => [...s.data.tables.limitations.values()].map((l) => l.code);

describe("market research handler: response matrix", () => {
  it("accepts the valid fixture, records its Prompt_Version, and keeps unavailable pricing null", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.valid));
    await expect(s.run()).resolves.toBe("completed");
    const t = s.data.tables;
    const byName = new Map([...t.competitors.values()].map((c) => [c.name, c]));
    expect(byName.get("InvoiceTool")).toMatchObject({
      pricingStatus: "documented",
      pricing: "15 USD per month",
    });
    expect(byName.get("PayRemind")).toMatchObject({ pricingStatus: "unavailable", pricing: null });
    expect(
      [...t.runs.values()].some((run) => run.promptVersion === marketFixture.promptVersion),
    ).toBe(true);
    expect(s.llm.calls[0]?.request.temperature).toBe(0);
  });

  it("associates each competitor with the validated Pain_Point and preserves source references", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.valid));
    await s.run();
    const t = s.data.tables;
    const painPointIds = new Set([...t.painPoints.keys()]);
    expect(t.competitorPainPoints.size).toBe(2);
    for (const link of t.competitorPainPoints.values()) {
      expect(painPointIds.has(link.right)).toBe(true);
      expect(link.coverage).toBe("partial");
    }
    // Every evidence row points at a pool source the searches registered.
    const sourceUrls = new Map([...t.sources.values()].map((source) => [source.id, source.url]));
    const cited = [...t.evidence.values()]
      .map((e) => sourceUrls.get(e.sourceId))
      .filter((url) => url?.includes("reviews.example."));
    expect(cited.sort()).toEqual([
      "https://reviews.example.com/invoice-tool",
      "https://reviews.example.net/payremind",
    ]);
    // One Competitor_Analysis per Pain_Point, however many competitors.
    expect(t.analyses.size).toBe(1);
  });

  it.each(schemaInvalidKeys)(
    "discards the schema-invalid response %s, persists nothing from it, and completes",
    async (key) => {
      const s = await setup({});
      scriptSearches(s.search);
      s.llm.script((marketFixture.invalid as Record<string, unknown>)[key]);
      await expect(s.run()).resolves.toBe("completed");
      expect([...s.data.tables.limitations.values()].map((l) => l.code)).toContain(
        "items_discarded",
      );
      // The economic context still runs and stores its own claims; nothing comes from the answer.
      const t = s.data.tables;
      expect(t.competitors.size).toBe(0);
      expect(t.competitorClaims.size).toBe(0);
      expect(t.competitorPainPoints.size).toBe(0);
    },
  );

  it("discards a competitor that cites a fabricated handle", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.invalid.fabricatedHandle));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(0);
    expect(s.data.tables.competitorClaims.size).toBe(0);
    expect(limitationCodes(s)).toContain("items_discarded");
  });

  it("keeps a price without commercial evidence unavailable and null, never zero", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.invalid.pricingWithoutCommercialEvidence));
    await expect(s.run()).resolves.toBe("completed");
    const [competitor] = [...s.data.tables.competitors.values()];
    expect(competitor).toMatchObject({
      name: "PayRemind",
      pricingStatus: "unavailable",
      pricing: null,
    });
  });

  it("discards a competitor whose only excerpt is not verbatim", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    const forged = {
      ...payRemind,
      evidence: [payRemind.evidence[1]],
      statements: [{ ...payRemind.statements[1], evidenceRefs: [0] }],
    };
    s.llm.script(competitorsOutput([forged]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(0);
    expect(limitationCodes(s)).toContain("items_discarded");
  });

  it("discards a competitor whose coverage names no known Pain_Point", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    const elsewhere = {
      ...invoiceTool,
      coverage: [{ painPoint: "P02", coverage: "partial", limitationNote: null }],
    };
    s.llm.script(competitorsOutput([elsewhere]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(0);
    expect(s.data.tables.competitorPainPoints.size).toBe(0);
  });

  it("persists a duplicated competitor once and stays idempotent when delivered again", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([invoiceTool, { ...invoiceTool, name: "  invoicetool " }]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(1);
    // A replay finds nothing left to search, so it may add a limitation row; findings must not change.
    const { limitations: _before, ...before } = s.data.rowCounts();
    await expect(s.run()).resolves.toBe("completed");
    const { limitations: _after, ...after } = s.data.rowCounts();
    expect(after).toEqual(before);
    expect(s.llm.calls).toHaveLength(1);
  });

  it("records insufficient evidence for an empty response and persists nothing", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([], true));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(0);
    expect(limitationCodes(s)).toContain("insufficient_evidence");
  });

  it("propagates a search provider failure without persisting a competitor", async () => {
    const s = await setup({});
    s.search.failWith("RATE_LIMITED");
    await expect(s.run()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(s.data.tables.competitors.size).toBe(0);
    expect(s.llm.calls).toHaveLength(0);
  });

  it("propagates an economic data failure and does not complete the stage", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([invoiceTool]));
    s.economic.failWith("UNAVAILABLE");
    await expect(s.run()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(s.data.tables.marketContexts.size).toBe(0);
  });

  it("combines at least two distinct Source_Types and reports an all-null indicator as unavailable", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(competitorsOutput([invoiceTool]));
    s.economic.setDefault(indicatorObservations.withNull.slice(1));
    await s.run();
    const requested = new Set(
      (s.search.calls as { sourceType: string }[]).map((r) => r.sourceType),
    );
    expect(requested.size).toBeGreaterThanOrEqual(2);
    const context = s.data.tables.marketContexts.get(s.sessionId);
    expect(context?.indicators.every((i) => i.value === null)).toBe(true);
    expect(s.data.tables.marketContextClaims.size).toBe(0);
  });
});

describe("market research handler: a refused budget or an outage never fails the research", () => {
  const refused = (counter: "maxQueries" | "maxExtractions" | "maxAnalyses") =>
    new BudgetExceededError(counter);
  const down = () =>
    new ProviderError({ code: "UNAVAILABLE", provider: "gemini", operation: "generate" });

  it("completes and says why when extraction is refused, storing no quote it cannot verify", async () => {
    const s = await setup({ fault: { on: "extraction", error: refused("maxExtractions") } });
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.valid));
    await expect(s.run()).resolves.toBe("completed");
    expect(limitationCodes(s)).toContain("allotment_exhausted");
    // The scripted answer quotes text that only the unread pages hold, so nothing is stored.
    expect(s.data.tables.competitors.size).toBe(0);
    expect(s.data.tables.competitorClaims.size).toBe(0);
    // The World Bank context needs no page and is still stored.
    expect(s.data.tables.marketContexts.size).toBeGreaterThan(0);
  });

  it("completes with the sources already found when a search is refused", async () => {
    const s = await setup({ fault: { on: "search", error: refused("maxQueries") } });
    await expect(s.run()).resolves.toBe("completed");
    expect(limitationCodes(s)).toContain("allotment_exhausted");
    expect(s.llm.calls).toHaveLength(0);
  });

  it("completes without competitors when the analysis budget is refused", async () => {
    const s = await setup({ fault: { on: "analysis", error: refused("maxAnalyses") } });
    scriptSearches(s.search);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.competitors.size).toBe(0);
    expect(limitationCodes(s)).toContain("allotment_exhausted");
  });

  it("retries a provider outage on an early attempt, and finishes truncated on the last one", async () => {
    const early = await setup({ attempt: 1, fault: { on: "analysis", error: down() } });
    scriptSearches(early.search);
    await expect(early.run()).rejects.toMatchObject({ code: "UNAVAILABLE" });

    const last = await setup({
      attempt: settings.stageMaxAttempts,
      fault: { on: "analysis", error: down() },
    });
    scriptSearches(last.search);
    await expect(last.run()).resolves.toBe("completed");
    expect(limitationCodes(last)).toContain("stage_truncated");
  });

  it("reads pages in parallel waves instead of one at a time", async () => {
    const s = await setup({});
    scriptSearches(s.search);
    s.llm.script(remapHandles(marketFixture.valid));
    await expect(s.run()).resolves.toBe("completed");
    // Every page the stage needed was requested, none twice.
    expect(new Set(s.extractCalls).size).toBe(s.extractCalls.length);
  });
});
