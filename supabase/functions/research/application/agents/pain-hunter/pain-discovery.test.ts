import { describe, expect, it } from "vitest";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import {
  analysisFixtures,
  extractedContents,
  SOURCE_TEXTS,
  searchResults,
} from "../../../testing/agent-fixtures.ts";
import { makeCachedAnalyze } from "../../../testing/cached-analyze.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryExtractionProvider } from "../../../testing/in-memory-extraction-provider.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import { InMemorySearchProvider } from "../../../testing/in-memory-search-provider.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import type { PoolSource, ResearchPool } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { makePainDiscoveryHandler } from "./pain-discovery.ts";

const SETTINGS: AgentSettings = {
  painPointsMax: 10,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 500,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 1_000_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};

/** Pool backed by the evidence tables, so Pool_Source ids are the ids the evidence store resolves. */
class DataBackedPool implements ResearchPool {
  readonly #sources = new Map<string, PoolSource>();
  constructor(
    private readonly data: InMemoryEvidenceData,
    private readonly sessionId: string,
  ) {}
  addSource(_sessionId: string, input: Omit<PoolSource, "id">) {
    const existing = this.#sources.get(input.canonicalUrl);
    if (existing !== undefined) return Promise.resolve({ source: existing, isNew: false });
    const id = this.data.seedSource(this.sessionId, {
      sourceType: input.sourceType,
      url: input.originalUrl,
      canonicalUrl: input.canonicalUrl,
    });
    const source: PoolSource = { ...input, id };
    this.#sources.set(input.canonicalUrl, source);
    return Promise.resolve({ source, isNew: true });
  }
  getByCanonicalUrl(_sessionId: string, canonicalUrl: string) {
    return Promise.resolve(this.#sources.get(canonicalUrl) ?? null);
  }
  listSources() {
    return Promise.resolve([...this.#sources.values()]);
  }
  attachContent(
    _sessionId: string,
    canonicalUrl: string,
    content: { text: string; contentHash: string; truncated: boolean },
  ) {
    const current = this.#sources.get(canonicalUrl);
    if (current !== undefined && current.extractedContent === null) {
      this.#sources.set(canonicalUrl, {
        ...current,
        extractedContent: content.text,
        contentHash: content.contentHash,
        contentTruncated: content.truncated,
      });
    }
    return Promise.resolve();
  }
}

function setup(settings: AgentSettings = SETTINGS) {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const checkpoints = new InMemoryCheckpointStore(data);
  const findings = new InMemoryFindingsStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  const runId = recorder.start(sessionId, "pain_discovery");
  const pool = new DataBackedPool(data, sessionId);
  const search = new InMemorySearchProvider().setDefault([
    ...searchResults.community,
    ...searchResults.web,
  ]);
  const extraction = new InMemoryExtractionProvider()
    .enqueue(extractedContents.complaint)
    .enqueue(extractedContents.corroboration)
    .enqueue(extractedContents.truncated);
  const llm = new InMemoryLLMProvider();
  const cached = makeCachedAnalyze(llm, sessionId);

  const context: StageContext = {
    sessionId,
    configuration: { audience: "Freelance designers", region: "Mexico", languages: ["en"] },
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses: 16,
      maxConcurrency: 3,
    },
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    services: {
      search: {
        async search(request) {
          const results = await search.search(request);
          for (const result of results) {
            const canonical = canonicalizeUrl(result.url);
            if (!canonical.ok) continue;
            await pool.addSource(sessionId, {
              canonicalUrl: canonical.url,
              originalUrl: result.url,
              sourceType: result.sourceType,
              origin: "search",
              provider: "tavily",
              discoveredByStage: "pain_discovery",
              discoveryQuery: request.query,
              reusedFromCache: false,
              extractedContent: null,
              contentHash: null,
              contentTruncated: false,
            });
          }
          return results;
        },
      },
      extraction: {
        async extract(request) {
          const content = await extraction.extract(request);
          const canonical = canonicalizeUrl(request.url);
          if (canonical.ok) {
            await pool.attachContent(sessionId, canonical.url, {
              text: content.text,
              contentHash: content.contentHash,
              truncated: content.truncated,
            });
          }
          return content;
        },
      },
      analyze: cached.analyze,
      economicData: { getIndicator: () => Promise.reject(new Error("not used")) } as never,
      researchPool: pool,
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    },
  };
  const handler = makePainDiscoveryHandler({
    settings,
    checkpoints,
    findings,
    runs: recorder,
    clock: new FixedClock(),
  });
  return {
    data,
    sessionId,
    runId,
    recorder,
    checkpoints,
    search,
    extraction,
    llm,
    cached,
    context,
    handler,
    pool,
  };
}

const emptyDiscovery = () => ({ schemaVersion: 1, insufficientEvidence: true, painPoints: [] });

/** The `discovery.valid` fixture with the excerpt origin the Output_Schema accepts. */
function discoveryResponse(overrides: Record<string, unknown> = {}, handle = "S02") {
  const base = analysisFixtures.discovery.valid.painPoints[0];
  return {
    ...analysisFixtures.discovery.valid,
    painPoints: [
      {
        ...base,
        consequences: ["Chasing clients by email takes hours", "Lost sales opportunities"],
        currentSolutions: [],
        evidence: [
          {
            handle,
            excerpt: "I wait six weeks for most invoices to be paid.",
            origin: "extracted_content",
            class: "direct",
          },
          {
            handle,
            excerpt: "Chasing clients by email takes me about two hours every Friday.",
            origin: "extracted_content",
            class: "direct",
          },
        ],
        claims: [
          {
            statement: "Some freelancers wait about six weeks for payment.",
            type: "fact",
            assertsPattern: false,
            evidenceRefs: [0],
          },
          {
            statement: "Late payment is a recurring burden for freelancers.",
            type: "interpretation",
            assertsPattern: true,
            evidenceRefs: [0, 1],
          },
        ],
        ...overrides,
      },
    ],
  };
}

const limitations = (data: InMemoryEvidenceData) =>
  Object.fromEntries([...data.tables.limitations.values()].map((row) => [row.code, row.count]));

describe("pain discovery handler", () => {
  it("persists a verified Pain_Point with evidence, claims, and the checkpoint in one unit", async () => {
    const t = setup();
    t.llm.script(discoveryResponse());

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const searched = (t.search.calls as { sourceType: string }[]).map((call) => call.sourceType);
    expect(searched).toContain("web");
    expect(new Set(searched).size).toBeGreaterThanOrEqual(2);

    const [painPoint] = [...t.data.tables.painPoints.values()];
    expect(t.data.tables.painPoints.size).toBe(1);
    expect(painPoint?.validationStatus).toBe("candidate");

    const evidence = [...t.data.tables.evidence.values()];
    expect(evidence.map((row) => row.excerpt)).toEqual([
      "I wait six weeks for most invoices to be paid.",
      "Chasing clients by email takes me about two hours every Friday.",
    ]);
    for (const row of evidence) expect(SOURCE_TEXTS.complaint).toContain(row.excerpt);

    const claims = [...t.data.tables.claims.values()];
    expect(claims.map((c) => [c.claimType, c.minIndependentSources])).toEqual([
      ["fact", 1],
      ["interpretation", 2],
    ]);

    // The consequence no Excerpt supports is dropped and counted.
    expect(limitations(t.data)).toMatchObject({ items_discarded: 1 });
    expect(t.recorder.details(t.runId)).toEqual({
      model: "in-memory-model",
      promptVersion: "pain-hunter.discovery@3",
    });
    expect(t.checkpoints.isComplete(t.sessionId, "pain_discovery")).toBe(true);
    const stored = await t.checkpoints.load(t.sessionId, "pain_discovery");
    expect(stored).toMatchObject({ sequence: 1, cursor: { batchIndex: 1 } });
  });

  it("on resume keeps a source first found by audience_research and re-found by discovery", async () => {
    const t = setup();
    // The first attempt saw every result; audience research found them first, so the pool
    // reports audience_research even though discovery found them again.
    const all = [...searchResults.community, ...searchResults.web];
    const urls: string[] = [];
    for (const result of all) {
      const canonical = canonicalizeUrl(result.url);
      if (!canonical.ok) continue;
      urls.push(canonical.url);
      await t.pool.addSource(t.sessionId, {
        canonicalUrl: canonical.url,
        originalUrl: result.url,
        sourceType: result.sourceType,
        origin: "search",
        provider: "tavily",
        discoveredByStage: "audience_research",
        discoveryQuery: "seed",
        reusedFromCache: false,
        extractedContent: null,
        contentHash: null,
        contentTruncated: false,
      });
    }
    const complaint = canonicalizeUrl(searchResults.community[0]?.url ?? "");
    if (!complaint.ok) throw new Error("fixture URL");
    await t.pool.attachContent(t.sessionId, complaint.url, {
      text: extractedContents.complaint.text,
      contentHash: extractedContents.complaint.contentHash,
      truncated: false,
    });
    const handle = `S${String([...urls].sort().indexOf(complaint.url) + 1).padStart(2, "0")}`;
    await t.checkpoints.save(t.sessionId, {
      stage: "pain_discovery",
      version: 1,
      sequence: 1,
      used: { queries: 1, extractions: 0, analyses: 0, sources: 0 },
      doneKeys: [],
      attemptsSeen: 1,
      cursor: { batchIndex: 0 },
    });
    t.llm.script(discoveryResponse({}, handle));
    await expect(t.handler.execute({ ...t.context, attempt: 2 })).resolves.toBe("completed");
    expect(t.search.calls).toHaveLength(0);
    expect(t.data.tables.painPoints.size).toBe(1);
  });
  it.each([
    ["fabricated handle", discoveryResponse({}, "S99")],
    [
      "non-verbatim excerpt",
      discoveryResponse({
        evidence: [
          {
            handle: "S02",
            excerpt: "Clients never pay anyone, ever.",
            origin: "extracted_content",
            class: "direct",
          },
        ],
        claims: [],
      }),
    ],
  ])("discards a Pain_Point whose evidence fails verification: %s", async (_name, response) => {
    const t = setup();
    t.llm.script(response);

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    expect(t.data.tables.painPoints.size).toBe(0);
    expect(t.data.tables.evidence.size).toBe(0);
    expect(limitations(t.data)).toMatchObject({ insufficient_evidence: 1 });
    expect(limitations(t.data).items_discarded).toBeGreaterThanOrEqual(1);
  });

  it("discards a fact whose number is absent from its Excerpts and keeps the Pain_Point", async () => {
    const t = setup();
    t.llm.script(
      discoveryResponse({
        claims: [
          {
            statement: "Freelancers wait 90 days for payment.",
            type: "fact",
            assertsPattern: false,
            evidenceRefs: [0],
          },
        ],
      }),
    );

    await t.handler.execute(t.context);

    expect(t.data.tables.painPoints.size).toBe(1);
    expect(t.data.tables.claims.size).toBe(0);
  });

  it("enforces PAIN_POINTS_MAX across distinct titles", async () => {
    const t = setup({ ...SETTINGS, painPointsMax: 1 });
    const first = discoveryResponse();
    const second = discoveryResponse({ title: "Clients ignore payment reminders" });
    t.llm.script({
      ...first,
      painPoints: [...first.painPoints, ...second.painPoints],
    });

    await t.handler.execute(t.context);

    expect(t.data.tables.painPoints.size).toBe(1);
  });

  it("extracts community sources before web sources, even when the web result ranks higher", async () => {
    const t = setup();
    const [community] = searchResults.community;
    const [web] = searchResults.web;
    if (community === undefined || web === undefined) throw new Error("fixture missing");
    t.search.setDefault([
      { ...web, relevanceScore: 0.99 },
      { ...community, relevanceScore: 0.1 },
    ]);
    t.llm.script(emptyDiscovery(), emptyDiscovery());
    await t.handler.execute(t.context);
    const urls = t.extraction.calls.map((call) => (call as { url: string }).url);
    expect(urls[0]).toBe(community.url);
    expect(urls.indexOf(community.url)).toBeLessThan(urls.indexOf(web.url));
  });

  it("spends no extraction on a search result that already carries the page text", async () => {
    const t = setup();
    const [community] = searchResults.community;
    const [web] = searchResults.web;
    if (community === undefined || web === undefined) throw new Error("fixture missing");
    t.search
      .enqueue([{ ...community, snippet: "I wait weeks to get paid. ".repeat(40) }, web])
      .setDefault([]);
    t.llm.script(emptyDiscovery(), emptyDiscovery());
    await t.handler.execute(t.context);
    const urls = t.extraction.calls.map((call) => (call as { url: string }).url);
    expect(urls).toEqual([web.url]);
  });

  it("analyzes up to ten snippet-only sources per call, community sources first", async () => {
    const t = setup();
    t.context = {
      ...t.context,
      scopeLimits: { ...t.context.scopeLimits, maxExtractions: 0, maxSources: 120 },
    };
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...(i < 6 ? searchResults.web[0] : searchResults.community[0])!,
      url: `https://${i < 6 ? "blog" : "forum"}.example.com/t/${i}`,
      snippet: `Snippet ${i}: ${i < 6 ? "hiring guide" : "I wait weeks to get paid"}.`,
    }));
    // Each query keeps at most 5 results, so the 12 sources arrive over three queries.
    t.search
      .enqueue(many.slice(0, 5))
      .enqueue(many.slice(5, 10))
      .enqueue(many.slice(10))
      .setDefault([]);
    t.llm.script(emptyDiscovery(), emptyDiscovery());
    await t.handler.execute(t.context);
    expect(t.llm.calls).toHaveLength(2);
    const firstParts = t.llm.calls[0]?.request.untrustedContent.join("\n") ?? "";
    for (let i = 6; i < 12; i += 1) expect(firstParts).toContain(`Snippet ${i}:`);
  });

  it("keeps a snippet quote the model mislabeled as extracted content, stored as search_snippet", async () => {
    const t = setup();
    t.context = {
      ...t.context,
      scopeLimits: { ...t.context.scopeLimits, maxExtractions: 0 },
    };
    const [community] = searchResults.community;
    if (community === undefined) throw new Error("fixture missing");
    const quote = "Basically, each time I change my DB models, I need to change the related type.";
    t.search.enqueue([{ ...community, snippet: `It's a pain.\n\n${quote}` }]).setDefault([]);
    t.llm.script(
      discoveryResponse(
        {
          evidence: [
            { handle: "S01", excerpt: quote, origin: "extracted_content", class: "direct" },
          ],
          claims: [
            {
              statement: "A developer updates types by hand after each model change.",
              type: "fact",
              evidenceRefs: [0],
              assertsPattern: false,
            },
          ],
        },
        "S01",
      ),
    );
    await t.handler.execute(t.context);
    expect(t.data.tables.painPoints.size).toBe(1);
    const evidence = [...t.data.tables.evidence.values()];
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ excerpt: quote, excerptOrigin: "search_snippet" });
  });

  it("discards an invalid model response, persists nothing from it, and completes", async () => {
    const t = setup();
    t.llm.script(analysisFixtures.discovery.invalid.wrongType);
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.data.tables.painPoints.size).toBe(0);
    expect(t.checkpoints.isComplete(t.sessionId, "pain_discovery")).toBe(true);
  });

  it("leaves one set of rows when the stage is delivered twice", async () => {
    const t = setup();
    t.llm.script(discoveryResponse());
    await t.handler.execute(t.context);
    const before = t.data.rowCounts();

    await expect(t.handler.execute({ ...t.context, attempt: 2 })).resolves.toBe("completed");

    expect(t.data.rowCounts()).toEqual(before);
    expect(t.llm.calls).toHaveLength(1);
  });

  describe("analysis matrix", () => {
    const fixture = analysisFixtures.discovery;
    /** The fixtures cite S01 (the forum in the diverse pool). Here the complaint source is S02. */
    const onComplaint = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value).replaceAll('"handle":"S01"', '"handle":"S02"'));
    const schemaRejected = Object.keys(fixture.invalid).filter(
      (key) => !(fixture.schemaValidInvalid as readonly string[]).includes(key),
    );

    it.each(schemaRejected)(
      "discards the %s response and persists nothing from it",
      async (key) => {
        const t = setup();
        t.llm.script(fixture.invalid[key]);
        await expect(t.handler.execute(t.context)).resolves.toBe("completed");
        expect(t.data.tables.painPoints.size).toBe(0);
        expect(t.data.tables.evidence.size).toBe(0);
        expect(t.data.tables.claims.size).toBe(0);
      },
    );

    it("reports a provider failure without persisting", async () => {
      const t = setup();
      t.llm.failNext("TIMEOUT");

      await expect(t.handler.execute(t.context)).rejects.toMatchObject({ code: "TIMEOUT" });

      expect(t.data.tables.painPoints.size).toBe(0);
      expect(t.checkpoints.isComplete(t.sessionId, "pain_discovery")).toBe(false);
    });

    it("fails instead of completing empty when the provider is down on the last attempt", async () => {
      const t = setup();
      t.llm.failNext("UNAVAILABLE");
      await expect(
        t.handler.execute({ ...t.context, attempt: SETTINGS.stageMaxAttempts }),
      ).rejects.toMatchObject({ code: "UNAVAILABLE" });
      expect(t.data.tables.painPoints.size).toBe(0);
      expect(t.checkpoints.isComplete(t.sessionId, "pain_discovery")).toBe(false);
    });
    it("completes with no Pain_Point when the model reports insufficient evidence", async () => {
      const t = setup();
      t.llm.script({ schemaVersion: 1, insufficientEvidence: true, painPoints: [] });

      await expect(t.handler.execute(t.context)).resolves.toBe("completed");

      expect(t.data.tables.painPoints.size).toBe(0);
      expect(limitations(t.data)).toMatchObject({ insufficient_evidence: 1 });
    });

    it("discards a fact whose number is absent from the Excerpts (fixture) and keeps the Pain_Point", async () => {
      const t = setup();
      t.llm.script(onComplaint(fixture.invalid.numberAbsentFromExcerpt));

      await t.handler.execute(t.context);

      expect(t.data.tables.painPoints.size).toBe(1);
      expect(t.data.tables.claims.size).toBe(0);
    });

    it("stores duplicate findings once", async () => {
      const t = setup();
      t.llm.script(onComplaint(fixture.invalid.duplicateFindings));

      await t.handler.execute(t.context);

      expect(t.data.tables.painPoints.size).toBe(1);
      expect(t.data.tables.evidence.size).toBe(1);
    });

    it("keeps evidence references, never invents a testimonial, and separates fact from interpretation", async () => {
      const t = setup();
      t.llm.script(discoveryResponse());
      await t.handler.execute(t.context);

      const sources = new Set(t.data.tables.sources.keys());
      const evidence = [...t.data.tables.evidence.values()];
      expect(evidence.length).toBeGreaterThan(0);
      for (const row of evidence) {
        expect(sources.has(row.sourceId)).toBe(true);
        // Every user statement is a stored, verbatim Excerpt.
        expect(SOURCE_TEXTS.complaint).toContain(row.excerpt);
        expect(row.evidenceClass).toBe("direct");
      }
      const byType = new Map(
        [...t.data.tables.claims.values()].map((claim) => [claim.claimType, claim]),
      );
      expect(byType.get("fact")?.minIndependentSources).toBe(1);
      expect(byType.get("interpretation")?.minIndependentSources).toBe(2);
      // A candidate Pain_Point from one source stays visible and is not rated as validated.
      const [painPoint] = [...t.data.tables.painPoints.values()];
      expect(painPoint?.validationStatus).toBe("candidate");
      expect(t.cached.counters.counts(t.sessionId).analysesUsed).toBe(1);
    });

    it("misses the cached analysis when the Prompt_Version changes", async () => {
      const t = setup();
      t.llm.script(discoveryResponse(), discoveryResponse());
      await t.handler.execute(t.context);
      const [sent] = t.cached.captured;
      if (sent === undefined) throw new Error("no analysis captured");
      expect(sent.descriptor.promptVersion).toBe(fixture.promptVersion);
      const callsBefore = t.llm.calls.length;

      await t.cached.analyze(sent.request, sent.descriptor);
      expect(t.llm.calls).toHaveLength(callsBefore);

      await t.cached.analyze(sent.request, {
        ...sent.descriptor,
        promptVersion: "pain-hunter.discovery@99",
      });
      expect(t.llm.calls).toHaveLength(callsBefore + 1);
    });
  });
});
