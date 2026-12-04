import type { SourceType } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import { analysisFixtures, SOURCE_TEXTS, searchResults } from "../../../testing/agent-fixtures.ts";
import { makeCachedAnalyze } from "../../../testing/cached-analyze.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryExtractionProvider } from "../../../testing/in-memory-extraction-provider.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import { InMemorySearchProvider } from "../../../testing/in-memory-search-provider.ts";
import type { ExtractedContent } from "../../ports/extraction-provider.ts";
import type { PoolSource, ResearchPool } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { makePainValidationHandler } from "./pain-validation.ts";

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

const CORROBORATION = "Late payment is the biggest problem for freelancers in my group.";
const FIRST_URL = "https://forum.example.com/t/late-invoices";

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

const review = (url: string, text: string, seed: string): ExtractedContent => ({
  url,
  host: url.replace(/^https:\/\//, "").split("/")[0] ?? url,
  text,
  contentHash: seed.repeat(64).slice(0, 64),
  truncated: false,
  provider: "tavily",
  extractedAt: "2025-03-11T17:00:00.000Z",
});

const zeroUsage = { queries: 0, extractions: 0, analyses: 0, sources: 0 };

interface SetupOptions {
  /** Texts of the two review pages the extraction double returns, in relevance order. */
  readonly pages?: readonly [string, string];
  /** Excerpts of the Pain_Points seeded before the stage runs. */
  readonly painPoints?: readonly { title: string; excerpt: string }[];
  /** Source_Type of the source the seeded Pain_Points already rest on. Default `community`. */
  readonly seedType?: SourceType;
  /** Scope limit on queries, which sets the stage's query allotment. Default 24 (2 queries). */
  readonly maxQueries?: number;
}

async function setup(options: SetupOptions = {}) {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const checkpoints = new InMemoryCheckpointStore(data);
  const findings = new InMemoryFindingsStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  const runId = recorder.start(sessionId, "pain_validation");
  const pool = new DataBackedPool(data, sessionId);
  const search = new InMemorySearchProvider().setDefault([...searchResults.reviews]);
  const [first, second] = options.pages ?? [
    CORROBORATION,
    "Reminder features are solid, but reporting is weak.",
  ];
  const extraction = new InMemoryExtractionProvider()
    .enqueue(review("https://reviews.example.com/invoice-tool", first, "c3"))
    .enqueue(review("https://reviews.example.net/payremind", second, "d4"));
  const llm = new InMemoryLLMProvider();
  const cached = makeCachedAnalyze(llm, sessionId);

  // Earlier stages: one community source and the candidate Pain_Points it supports.
  const canonical = canonicalizeUrl(FIRST_URL);
  if (!canonical.ok) throw new Error("fixture url");
  const { source } = await pool.addSource(sessionId, {
    canonicalUrl: canonical.url,
    originalUrl: FIRST_URL,
    sourceType: options.seedType ?? "community",
    origin: "extraction",
    provider: "tavily",
    discoveredByStage: "pain_discovery",
    discoveryQuery: "late invoices",
    reusedFromCache: false,
    extractedContent: SOURCE_TEXTS.complaint,
    contentHash: "a1".repeat(32),
    contentTruncated: false,
  });
  const seeded = options.painPoints ?? [
    {
      title: "Freelancers wait weeks for invoice payment",
      excerpt: "I wait six weeks for most invoices to be paid.",
    },
  ];
  const painPointIds: string[] = [];
  for (const item of seeded) {
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      {
        title: item.title,
        description: "Payments arrive late.",
        affectedAudience: "freelancers",
        category: "cash flow",
        consequences: [],
        currentSolutions: [],
        evidence: [
          {
            sourceId: source.id,
            excerpt: item.excerpt,
            excerptOrigin: "extracted_content",
            evidenceClass: "direct",
          },
        ],
        claims: [],
      },
      {
        version: 1,
        stage: "pain_discovery",
        sequence: painPointIds.length + 1,
        used: zeroUsage,
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { batchIndex: 1 },
      },
    );
    painPointIds.push(painPointId);
  }

  const context: StageContext = {
    sessionId,
    configuration: { audience: "Freelance designers", region: "Mexico", languages: ["en"] },
    scopeLimits: {
      maxSources: options.maxQueries === undefined ? 40 : 400,
      maxQueries: options.maxQueries ?? 24,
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
            const url = canonicalizeUrl(result.url);
            if (!url.ok) continue;
            await pool.addSource(sessionId, {
              canonicalUrl: url.url,
              originalUrl: result.url,
              sourceType: result.sourceType,
              origin: "search",
              provider: "tavily",
              discoveredByStage: "pain_validation",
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
          const url = canonicalizeUrl(request.url);
          if (url.ok) {
            await pool.attachContent(sessionId, url.url, {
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
  const handler = makePainValidationHandler({
    settings: SETTINGS,
    checkpoints,
    findings,
    runs: recorder,
    clock: new FixedClock(),
  });
  return { data, sessionId, runId, recorder, checkpoints, search, llm, cached, context, handler };
}

function validationResponse(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    insufficientEvidence: false,
    intensity: "high",
    intensityRationale: "The excerpt calls late payment the biggest problem.",
    evidence: [
      { handle: "S01", excerpt: CORROBORATION, origin: "extracted_content", class: "direct" },
    ],
    claims: [
      {
        statement: "Late payment is a recurring concern among freelancers.",
        type: "interpretation",
        assertsPattern: true,
        evidenceRefs: [0],
      },
    ],
    ...overrides,
  };
}

const painPointRows = (data: InMemoryEvidenceData) => [...data.tables.painPoints.values()];
const limitations = (data: InMemoryEvidenceData) =>
  Object.fromEntries([...data.tables.limitations.values()].map((row) => [row.code, row.count]));

// Feature: evidence-and-opportunities, Pain Hunter pain validation handler
// **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5, 13.7, 13.9, 13.10, 14.3**
describe("pain validation handler", () => {
  it("validates a Pain_Point corroborated by an independent source of another type", async () => {
    const t = await setup();
    t.llm.script(validationResponse());

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const searched = (t.search.calls as { sourceType: string }[]).map((call) => call.sourceType);
    // The Pain_Point rests on a community source, and the first query is still a community one.
    expect(searched).toEqual(["community", "tech_community"]);
    const [painPoint] = painPointRows(t.data);
    expect(painPoint).toMatchObject({
      validationStatus: "validated",
      observedFrequency: "recurring",
      independentSourceCount: 2,
      estimatedIntensity: "high",
    });
    const excerpts = [...t.data.tables.evidence.values()].map((row) => row.excerpt);
    expect(excerpts).toContain(CORROBORATION);
    const claims = [...t.data.tables.claims.values()];
    expect(claims.map((c) => [c.claimType, c.minIndependentSources])).toEqual([
      ["interpretation", 2],
    ]);
    expect(limitations(t.data).no_validated_pain_points).toBeUndefined();
    expect(t.recorder.details(t.runId)).toEqual({
      model: "in-memory-model",
      promptVersion: "pain-hunter.validation@2",
    });
    expect(t.checkpoints.isComplete(t.sessionId, "pain_validation")).toBe(true);
  });

  it("keeps a Pain_Point weak and records no_validated_pain_points when evidence fails verification", async () => {
    const t = await setup();
    t.llm.script(
      validationResponse({
        evidence: [
          { handle: "S99", excerpt: CORROBORATION, origin: "extracted_content", class: "direct" },
        ],
      }),
    );

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    expect(t.data.tables.painPoints.size).toBe(1);
    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "weak",
      observedFrequency: "isolated",
      independentSourceCount: 1,
    });
    expect(t.data.tables.claims.size).toBe(0);
    expect(limitations(t.data)).toMatchObject({ no_validated_pain_points: 1 });
    expect(limitations(t.data).items_discarded).toBeGreaterThanOrEqual(1);
  });

  it("counts a source that repeats the original text as the same origin", async () => {
    const t = await setup({
      pages: [`Reposted: ${SOURCE_TEXTS.complaint}`, "Unrelated page about reporting."],
    });
    t.llm.script(
      validationResponse({
        evidence: [
          {
            handle: "S01",
            excerpt: "I wait six weeks for most invoices to be paid.",
            origin: "extracted_content",
            class: "direct",
          },
        ],
      }),
    );

    await t.handler.execute(t.context);

    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "weak",
      independentSourceCount: 1,
    });
  });

  it("never stores a complaint as commercial evidence", async () => {
    const t = await setup();
    t.llm.script(
      validationResponse({
        evidence: [
          {
            handle: "S01",
            excerpt: CORROBORATION,
            origin: "extracted_content",
            class: "commercial",
          },
        ],
      }),
    );

    await t.handler.execute(t.context);

    const classes = [...t.data.tables.evidence.values()].map((row) => row.evidenceClass);
    expect(classes).not.toContain("commercial");
  });

  it("shares the searches between candidates so each one is checked, and deletes none", async () => {
    const t = await setup({
      painPoints: [
        { title: "A first problem", excerpt: "I wait six weeks for most invoices to be paid." },
        {
          title: "B second problem",
          excerpt: "Chasing clients by email takes me about two hours every Friday.",
        },
      ],
    });
    t.llm.script(validationResponse(), validationResponse());

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const queries = (t.search.calls as { query: string }[]).map((call) => call.query);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("A first problem");
    expect(queries[1]).toContain("B second problem");
    // The audience keeps each query on the researched people.
    for (const query of queries) expect(query).toContain(t.context.configuration.audience);
    const rows = painPointRows(t.data);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.validationStatus)).not.toContain("candidate");
  });

  it("discards an invalid model response and classifies the Pain_Point from its existing evidence", async () => {
    const t = await setup();
    const claimsBefore = t.data.tables.claims.size;
    t.llm.script({ ...validationResponse(), intensity: 4 });
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(painPointRows(t.data)[0]?.validationStatus).not.toBe("candidate");
    expect(t.data.tables.claims.size).toBe(claimsBefore);
    expect(t.checkpoints.isComplete(t.sessionId, "pain_validation")).toBe(true);
  });

  it("retries the stage when the model is unavailable and attempts remain", async () => {
    const t = await setup();
    t.llm.failAlways("UNAVAILABLE");
    await expect(t.handler.execute(t.context)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(painPointRows(t.data)[0]?.validationStatus).toBe("candidate");
    expect(t.checkpoints.isComplete(t.sessionId, "pain_validation")).toBe(false);
  });
  it.each(["UNAVAILABLE", "RATE_LIMITED", "TIMEOUT"] as const)(
    "on the last attempt a %s model classifies the candidate and completes, marked truncated",
    async (code) => {
      const t = await setup();
      t.llm.failAlways(code);
      const outcome = await t.handler.execute({ ...t.context, attempt: SETTINGS.stageMaxAttempts });
      expect(outcome).toBe("completed");
      expect(painPointRows(t.data).map((row) => row.validationStatus)).not.toContain("candidate");
      expect(painPointRows(t.data)[0]?.estimatedIntensity).toBeNull();
      expect(limitations(t.data)).toMatchObject({ stage_truncated: 1 });
      expect(t.checkpoints.isComplete(t.sessionId, "pain_validation")).toBe(true);
    },
  );
  it("still fails on the last attempt for a permanent provider error", async () => {
    const t = await setup();
    t.llm.failAlways("AUTHENTICATION_FAILED");
    await expect(
      t.handler.execute({ ...t.context, attempt: SETTINGS.stageMaxAttempts }),
    ).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(t.checkpoints.isComplete(t.sessionId, "pain_validation")).toBe(false);
  });
  it("leaves one set of rows and makes no new call when the stage is delivered twice", async () => {
    const t = await setup();
    t.llm.script(validationResponse());
    await t.handler.execute(t.context);
    const before = t.data.rowCounts();
    const searches = t.search.calls.length;

    await expect(t.handler.execute({ ...t.context, attempt: 2 })).resolves.toBe("completed");

    expect(t.data.rowCounts()).toEqual(before);
    expect(t.search.calls).toHaveLength(searches);
    expect(t.llm.calls).toHaveLength(1);
  });

  describe("analysis matrix", () => {
    const fixture = analysisFixtures.validation;
    /** The fixtures cite S02; in this setup the corroborating review page is S01. */
    const onReview = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value).replaceAll('"handle":"S02"', '"handle":"S01"'));
    const schemaRejected = Object.keys(fixture.invalid).filter(
      (key) => !(fixture.schemaValidInvalid as readonly string[]).includes(key),
    );

    it("accepts the valid fixture and records the intensity from the model only", async () => {
      const t = await setup();
      t.llm.script(onReview(fixture.valid));

      await expect(t.handler.execute(t.context)).resolves.toBe("completed");

      expect(painPointRows(t.data)[0]).toMatchObject({
        validationStatus: "validated",
        estimatedIntensity: "high",
      });
      expect(t.cached.counters.counts(t.sessionId).analysesUsed).toBe(1);
    });

    it.each(schemaRejected)("discards the %s response and adds nothing from it", async (key) => {
      const t = await setup();
      const claimsBefore = t.data.tables.claims.size;
      t.llm.script(fixture.invalid[key]);
      await expect(t.handler.execute(t.context)).resolves.toBe("completed");
      expect(painPointRows(t.data)[0]?.validationStatus).not.toBe("candidate");
      expect(t.data.tables.claims.size).toBe(claimsBefore);
    });

    it("discards a non-verbatim Excerpt and keeps the Pain_Point weak and visible", async () => {
      const t = await setup();
      t.llm.script(fixture.invalid.nonVerbatimExcerpt);

      await expect(t.handler.execute(t.context)).resolves.toBe("completed");

      expect(painPointRows(t.data)[0]).toMatchObject({
        validationStatus: "weak",
        independentSourceCount: 1,
      });
      const excerpts = [...t.data.tables.evidence.values()].map((row) => row.excerpt);
      expect(excerpts).not.toContain("Everyone pays late, always.");
      expect(t.data.tables.claims.size).toBe(0);
    });

    it("reports a provider failure and leaves the Pain_Point a candidate", async () => {
      const t = await setup();
      t.llm.failNext("TIMEOUT");

      await expect(t.handler.execute(t.context)).rejects.toMatchObject({ code: "TIMEOUT" });

      expect(painPointRows(t.data)[0]?.validationStatus).toBe("candidate");
    });

    it("keeps the Pain_Point weak when the model reports insufficient evidence", async () => {
      const t = await setup();
      t.llm.script(validationResponse({ insufficientEvidence: true, evidence: [], claims: [] }));

      await expect(t.handler.execute(t.context)).resolves.toBe("completed");

      expect(painPointRows(t.data)).toHaveLength(1);
      expect(painPointRows(t.data)[0]).toMatchObject({ validationStatus: "weak" });
    });

    it("searches first-person Source_Types and preserves evidence references", async () => {
      const t = await setup();
      t.llm.script(validationResponse());
      await t.handler.execute(t.context);

      const searched = (t.search.calls as { sourceType: string }[]).map((call) => call.sourceType);
      expect(searched).toContain("community");
      const sourceIds = new Set(t.data.tables.sources.keys());
      for (const row of t.data.tables.evidence.values()) {
        expect(sourceIds.has(row.sourceId)).toBe(true);
        expect(`${SOURCE_TEXTS.complaint} ${CORROBORATION}`).toContain(row.excerpt);
      }
    });

    it("misses the cached analysis when the Prompt_Version changes", async () => {
      const t = await setup();
      t.llm.script(validationResponse(), validationResponse());
      await t.handler.execute(t.context);
      const [sent] = t.cached.captured;
      if (sent === undefined) throw new Error("no analysis captured");
      expect(sent.descriptor.promptVersion).toBe(fixture.promptVersion);
      const before = t.llm.calls.length;

      await t.cached.analyze(sent.request, sent.descriptor);
      expect(t.llm.calls).toHaveLength(before);

      await t.cached.analyze(sent.request, {
        ...sent.descriptor,
        promptVersion: "pain-hunter.validation@99",
      });
      expect(t.llm.calls).toHaveLength(before + 1);
    });
  });
});

/** The review fixtures, relabeled as hits of `sourceType`, so a query of that type finds them. */
const hitsOfType = (sourceType: SourceType) =>
  searchResults.reviews.map((result) => ({ ...result, sourceType }));
const searchedTypes = (t: { search: { calls: unknown[] } }): string[] =>
  (t.search.calls as { sourceType: string }[]).map((call) => call.sourceType);

describe("pain validation query selection", () => {
  it("makes the first query a community query for a Pain_Point found on a community", async () => {
    const t = await setup({ seedType: "community" });
    t.llm.script(validationResponse());
    await t.handler.execute(t.context);
    expect(searchedTypes(t)[0]).toBe("community");
  });

  it("runs only the first-person query when the allotment allows one query", async () => {
    // The Pain_Point has no community source, and the single query is still a community one.
    const t = await setup({ seedType: "web", maxQueries: 12 });
    t.llm.script(validationResponse());
    await t.handler.execute(t.context);
    expect(searchedTypes(t)).toEqual(["community"]);
  });

  it.each([
    ["community", ["community", "tech_community", "web", "reviews"]],
    ["tech_community", ["community", "web", "reviews", "tech_community"]],
    ["web", ["community", "tech_community", "reviews", "web"]],
    ["reviews", ["community", "tech_community", "web", "reviews"]],
  ] as const)(
    "puts community first and then Source_Types a %s Pain_Point lacks before the ones it has",
    async (seedType, expected) => {
      const t = await setup({ seedType, maxQueries: 100 });
      t.llm.script(validationResponse());
      await t.handler.execute(t.context);
      expect(searchedTypes(t)).toEqual(expected);
    },
  );

  it.each([1, 2, 3, 4, 9])(
    "never repeats a Source_Type, whatever the query allotment (%i)",
    async (allotment) => {
      // The stage allotment is 2 / 25 of the scope: 12 queries give 1, 100 give 8.
      const t = await setup({ maxQueries: Math.round(allotment * 12.5) });
      t.llm.script(validationResponse());
      await t.handler.execute(t.context);
      const searched = searchedTypes(t);
      expect(new Set(searched).size).toBe(searched.length);
      expect(searched.length).toBeLessThanOrEqual(4);
      expect(searched.length).toBeGreaterThan(0);
    },
  );

  it("does not add a source already linked to the Pain_Point, and spends no analysis on it", async () => {
    const t = await setup();
    // Every query finds only the thread the Pain_Point already rests on.
    t.search.setDefault([
      {
        ...searchResults.community[0],
        url: FIRST_URL,
        host: "forum.example.com",
        sourceType: "community",
      },
    ]);
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.llm.calls).toHaveLength(0);
    expect(t.data.tables.evidence.size).toBe(1);
    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "weak",
      independentSourceCount: 1,
    });
  });

  it("keeps the linked thread out of the analysis when a new thread is found next to it", async () => {
    const t = await setup();
    t.search.setDefault([
      { ...searchResults.community[0], url: FIRST_URL, host: "forum.example.com" },
      ...hitsOfType("community").slice(0, 1),
    ]);
    t.llm.script(validationResponse());
    await t.handler.execute(t.context);
    const parts = t.cached.captured[0]?.request.untrustedContent ?? [];
    expect(parts.some((part) => part.includes(SOURCE_TEXTS.complaint))).toBe(false);
    expect(parts.some((part) => part.includes(CORROBORATION))).toBe(true);
  });

  it("counts a different community thread as an independent source", async () => {
    const t = await setup();
    t.search.setDefault(hitsOfType("community"));
    t.llm.script(validationResponse());
    await t.handler.execute(t.context);
    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "validated",
      independentSourceCount: 2,
    });
  });

  it("does not count a repost of the same thread found by a new community query", async () => {
    const t = await setup({
      pages: [`Reposted: ${SOURCE_TEXTS.complaint}`, "Unrelated page about reporting."],
    });
    t.search.setDefault(hitsOfType("community"));
    t.llm.script(
      validationResponse({
        evidence: [
          {
            handle: "S01",
            excerpt: "I wait six weeks for most invoices to be paid.",
            origin: "extracted_content",
            class: "direct",
          },
        ],
      }),
    );
    await t.handler.execute(t.context);
    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "weak",
      independentSourceCount: 1,
    });
  });

  it("does not count a thread that links to the thread the Pain_Point rests on", async () => {
    const t = await setup({
      pages: [`Same story as ${FIRST_URL}: late payment is the biggest problem.`, "Other page."],
    });
    t.search.setDefault(hitsOfType("community"));
    t.llm.script(
      validationResponse({
        evidence: [
          {
            handle: "S01",
            excerpt: "late payment is the biggest problem.",
            origin: "extracted_content",
            class: "direct",
          },
        ],
      }),
    );
    await t.handler.execute(t.context);
    expect(painPointRows(t.data)[0]).toMatchObject({
      validationStatus: "weak",
      independentSourceCount: 1,
    });
  });
});
