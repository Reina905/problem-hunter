import { describe, expect, it } from "vitest";
import type { SessionStatus, SourceType } from "@problem-hunter/contracts";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { analysisFixtures, extractedContents, SOURCE_TEXTS } from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryCacheProvider } from "../../testing/in-memory-cache-provider.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEconomicDataProvider } from "../../testing/in-memory-economic-data-provider.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { InMemoryLLMProvider } from "../../testing/in-memory-llm-provider.ts";
import { InMemoryProgressCounter } from "../../testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "../../testing/in-memory-progress-reporter.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import {
  BudgetExceededError,
  makeBudgetEnforcer,
  type BudgetCounter,
  type BudgetEnforcer,
} from "../budget-enforcer.ts";
import { makeCacheManager } from "../cache/cache-manager.ts";
import { makeConcurrencyLimiter } from "../concurrency-limiter.ts";
import { makeAnalysisFacade } from "../facades/analysis-facade.ts";
import { makeEconomicDataFacade } from "../facades/economic-data-facade.ts";
import { makeExtractionFacade } from "../facades/extraction-facade.ts";
import { makeSearchFacade } from "../facades/search-facade.ts";
import { makeHandlerRegistry } from "../handler-registry.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type {
  ExtractedContent,
  ExtractionProvider,
  ExtractionRequest,
} from "../ports/extraction-provider.ts";
import type { LLMProvider, LLMRequest } from "../ports/llm-provider.ts";
import type { AddSourceResult, PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type { SearchProvider, SearchRequest, SearchResult } from "../ports/search-provider.ts";
import type { StageAbortSignal, StageHandler, StageServices } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError } from "../provider-error.ts";
import { makeRunStageJob } from "../use-cases/run-stage-job.ts";
import { makeAgentHandlers } from "./agent-handlers.ts";
import type { AgentSettings } from "./agent-settings.ts";
import { CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION } from "./evidence-auditor/prompts.ts";

// Feature: evidence-and-opportunities, task 12.4 (end-to-end pipeline test)
// **Validates: Requirements 3.1, 4.11, 5.1, 5.2, 28.7**
// The eight real handlers of `makeAgentHandlers`, registered in the Spec 04 HandlerRegistry and
// run by the real Stage_Runner over the In_Memory doubles and the real Facades. Providers are
// scripted doubles; no network, no live content.

const STAGES = RESEARCH_STAGES as readonly ResearchStage[];
const WORKER = "worker-e2e";
const MAX_ATTEMPTS = 3;
const MODEL = "in-memory-model";

const SCOPE_LIMITS = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
} as const;

const JOB_SETTINGS = {
  leaseSeconds: 60,
  workerBudgetMs: 50_000,
  maxAttempts: MAX_ATTEMPTS,
  retryBaseDelaySeconds: 10,
  retryMaxDelaySeconds: 100,
  workerBatchSize: 3,
  sessionStallTimeoutSeconds: 600,
  recoverySweepBatchSize: 50,
} as const;

const AGENT_SETTINGS: AgentSettings = {
  painPointsMax: 7,
  competitorsPerPainPointMax: 4,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 600,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: MAX_ATTEMPTS,
  workerBudgetMs: 600_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};

const PIPELINE_SETTINGS = {
  cache: {
    enabled: true,
    refreshEnabled: false,
    maxEntries: 200,
    searchTtlSeconds: 100,
    extractionTtlSeconds: 100,
    aiTtlSeconds: 100,
    categoryTtlSeconds: {
      searchProblems: 100,
      searchGeneral: 100,
      searchCompetitors: 100,
      searchPricing: 100,
      searchTimeSensitive: 100,
      extractionCommunity: 100,
      extractionArticle: 100,
      extractionDocumentation: 100,
      extractionPricing: 100,
    },
  },
  lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
} as unknown as PipelineSettings;

/** Prompt_Version the stage's analysis must record on its agent run. */
const PROMPT_BY_STAGE: Readonly<Record<ResearchStage, string>> = {
  audience_research: analysisFixtures.audience.promptVersion,
  pain_discovery: analysisFixtures.discovery.promptVersion,
  pain_validation: analysisFixtures.validation.promptVersion,
  market_research: analysisFixtures.marketResearch.promptVersion,
  market_gap_analysis: analysisFixtures.marketGap.promptVersion,
  opportunity_generation: analysisFixtures.opportunityGeneration.promptVersion,
  opportunity_evaluation: analysisFixtures.opportunityEvaluation.promptVersion,
  evidence_audit: analysisFixtures.claimAudit.promptVersion,
};

const neverAborted: StageAbortSignal = {
  aborted: false,
  addEventListener: () => {},
  removeEventListener: () => {},
};

// ---------------------------------------------------------------------------
// Scripted content. Two source types per hunter, every URL on an `example.*` host.
// ---------------------------------------------------------------------------

type SearchableType = Exclude<SourceType, "official_statistics">;

/** Host of an absolute https URL (the core type-check has no URL global). */
function hostOf(url: string): string {
  return /^https:\/\/([^/]+)/.exec(url)?.[1] ?? url;
}

function hit(
  url: string,
  title: string,
  snippet: string,
  sourceType: SearchableType,
  relevanceScore: number,
): SearchResult {
  return {
    url,
    host: hostOf(url),
    title,
    snippet,
    sourceType,
    provider: "tavily",
    relevanceScore,
    retrievedAt: "2025-03-11T17:00:00.000Z",
  };
}

const URLS = {
  audienceForum: "https://forum.example.com/t/freelancer-communities",
  audienceBlog: "https://blog.example.net/freelancer-market",
  blog: "https://blog.example.com/invoice-pain",
  forum: "https://forum.example.com/t/late-invoices",
  groups: "https://groups.example.org/freelancers/late-payment",
  news: "https://news.example.com/late-payment",
  reviewsPay: "https://reviews.example.org/freelance-pay",
  invoiceTool: "https://reviews.example.com/invoice-tool",
  payRemind: "https://reviews.example.net/payremind",
  zine: "https://zine.example.org/invoice-roundup",
} as const;

/** Search results per stage and Source_Type. A stage absent from the table finds nothing. */
const SEARCH_RESULTS: Partial<
  Record<ResearchStage, Partial<Record<SearchableType, readonly SearchResult[]>>>
> = {
  audience_research: {
    community: [
      hit(
        URLS.audienceForum,
        "Where freelancers meet",
        "Freelancers share invoicing tips in forums.",
        "community",
        0.9,
      ),
    ],
    web: [
      hit(
        URLS.audienceBlog,
        "The freelance market",
        "An overview of solo workers and their clients.",
        "web",
        0.7,
      ),
    ],
  },
  pain_discovery: {
    community: [
      hit(
        URLS.forum,
        "How do you chase late invoices?",
        "Waiting weeks for payment.",
        "community",
        0.92,
      ),
      hit(URLS.groups, "Late payment thread", "Members compare notes.", "community", 0.8),
    ],
    web: [hit(URLS.blog, "The cost of late invoices", "Cash-flow gaps.", "web", 0.65)],
  },
  pain_validation: {
    community: [
      hit(URLS.reviewsPay, "Freelance pay forum", "Late payment is common.", "community", 0.85),
    ],
    tech_community: [
      hit(
        URLS.news,
        "Late payment news",
        "Independent workers report delays.",
        "tech_community",
        0.6,
      ),
    ],
  },
  market_research: {
    reviews: [
      hit(URLS.invoiceTool, "InvoiceTool reviews", "Reminders; from 15 USD.", "reviews", 0.88),
      hit(URLS.payRemind, "PayRemind reviews", "Solid reminders.", "reviews", 0.7),
    ],
    web: [hit(URLS.zine, "Invoicing tools roundup", "A roundup.", "web", 0.5)],
  },
};

/** Page text per URL. Excerpts of the scripted responses are verbatim substrings of these. */
const PAGE_TEXTS: Readonly<Record<string, string>> = {
  [URLS.blog]: "Late invoices open cash-flow gaps for solo workers across many industries.",
  [URLS.forum]: SOURCE_TEXTS.complaint,
  [URLS.groups]:
    "Several members of our freelancer group say clients pay late and nobody tracks it.",
  [URLS.news]:
    "Surveys of independent workers report that late payment is a common cash-flow issue.",
  [URLS.reviewsPay]: SOURCE_TEXTS.corroboration,
  [URLS.invoiceTool]: SOURCE_TEXTS.competitorReview,
  [URLS.payRemind]: SOURCE_TEXTS.competitorNoPrice,
  [URLS.zine]: "A roundup of invoicing tools for freelancers, with notes on reminders and pricing.",
};

interface DigestRuntime {
  readonly crypto: {
    readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}

/** The Evidence Auditor trusts stored content only when its SHA-256 matches (INT-3). */
async function sha256Hex(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function buildPages(): Promise<ReadonlyMap<string, ExtractedContent>> {
  const entries = await Promise.all(
    Object.entries(PAGE_TEXTS).map(async ([url, text]): Promise<[string, ExtractedContent]> => [
      url,
      {
        ...extractedContents.complaint,
        url,
        host: hostOf(url),
        text,
        contentHash: await sha256Hex(text),
        truncated: false,
      },
    ]),
  );
  return new Map(entries);
}

// ---------------------------------------------------------------------------
// Doubles built for this test
// ---------------------------------------------------------------------------

/** Answers a search from the Source_Type of the request, within the stage it is built for. */
class StageSearchProvider implements SearchProvider {
  readonly calls: SearchRequest[] = [];
  constructor(private readonly stage: ResearchStage) {}
  search(request: SearchRequest): Promise<SearchResult[]> {
    this.calls.push(request);
    const found = SEARCH_RESULTS[this.stage]?.[request.sourceType as SearchableType] ?? [];
    return Promise.resolve(found.slice(0, request.maxResults).map((result) => ({ ...result })));
  }
}

class PageExtractionProvider implements ExtractionProvider {
  readonly calls: string[] = [];
  constructor(private readonly pages: ReadonlyMap<string, ExtractedContent>) {}
  extract(request: ExtractionRequest): Promise<ExtractedContent> {
    this.calls.push(request.url);
    const page = this.pages.get(request.url);
    if (page === undefined) {
      return Promise.reject(
        new ProviderError({ code: "CONTENT_BLOCKED", provider: "tavily", operation: "extract" }),
      );
    }
    return Promise.resolve({ ...page });
  }
}

/**
 * Pool whose Pool_Source ids are the ids of the evidence tables, so the evidence a handler
 * stores resolves to the same sources the pool serves. Content attached to the pool is mirrored
 * to the evidence source row, as one database holds both.
 */
class DataBackedPool implements ResearchPool {
  readonly #sources = new Map<string, PoolSource>();
  constructor(
    private readonly data: InMemoryEvidenceData,
    private readonly sessionId: string,
  ) {}

  addSource(
    _sessionId: string,
    input: Omit<PoolSource, "id">,
    maxSources: number,
  ): Promise<AddSourceResult> {
    const existing = this.#sources.get(input.canonicalUrl);
    if (existing !== undefined) return Promise.resolve({ source: existing, isNew: false });
    if (this.#sources.size >= maxSources) return Promise.resolve({ refused: true });
    const id = this.data.seedSource(this.sessionId, {
      sourceType: input.sourceType,
      url: input.originalUrl,
      canonicalUrl: input.canonicalUrl,
    });
    const source: PoolSource = { ...input, id };
    this.#sources.set(input.canonicalUrl, source);
    return Promise.resolve({ source, isNew: true });
  }

  getByCanonicalUrl(_sessionId: string, canonicalUrl: string): Promise<PoolSource | null> {
    return Promise.resolve(this.#sources.get(canonicalUrl) ?? null);
  }

  listSources(_sessionId?: string): Promise<readonly PoolSource[]> {
    return Promise.resolve([...this.#sources.values()]);
  }

  attachContent(
    _sessionId: string,
    canonicalUrl: string,
    content: { readonly text: string; readonly contentHash: string; readonly truncated: boolean },
  ): Promise<void> {
    const current = this.#sources.get(canonicalUrl);
    if (current !== undefined && current.extractedContent === null) {
      this.#sources.set(canonicalUrl, {
        ...current,
        extractedContent: content.text,
        contentHash: content.contentHash,
        contentTruncated: content.truncated,
      });
      const row = this.data.tables.sources.get(current.id);
      if (row !== undefined) {
        row.extractedContent = content.text;
        row.contentHash = content.contentHash;
      }
    }
    return Promise.resolve();
  }
}

/**
 * Scripts the first seven analyses in order. The Evidence Auditor's pair judgments depend on
 * handles it builds itself (K01, E01, ...), so they are answered from the request: every pair
 * the request lists is judged `entails`.
 */
class PipelineLLM implements LLMProvider {
  readonly inner = new InMemoryLLMProvider({ model: MODEL });
  generate<T>(request: LLMRequest<T>) {
    if (request.systemInstruction === CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION) {
      this.inner.script(entailEveryListedPair(request.untrustedContent));
    }
    return this.inner.generate(request);
  }
}

function entailEveryListedPair(parts: readonly string[]) {
  const judgments: { claim: string; evidence: string; judgment: "entails" }[] = [];
  for (const part of parts) {
    const claim = /^\[(K\d+)\]/.exec(part)?.[1];
    if (claim === undefined) continue;
    for (const line of part.split("\n")) {
      const evidence = /^\[(E\d+)\]/.exec(line)?.[1];
      if (evidence !== undefined) judgments.push({ claim, evidence, judgment: "entails" });
    }
  }
  return { schemaVersion: 1, insufficientEvidence: false, judgments };
}

// ---------------------------------------------------------------------------
// Scripted analysis outputs for the seven stages whose handles are known up front.
// ---------------------------------------------------------------------------

function discoveryOutput() {
  const base = analysisFixtures.discovery.valid.painPoints[0];
  return {
    ...analysisFixtures.discovery.valid,
    painPoints: [
      {
        ...base,
        consequences: ["Chasing clients by email takes hours"],
        currentSolutions: [],
        // S01 blog, S02 forum, S03 groups (ascending canonical URL).
        evidence: [
          {
            handle: "S02",
            excerpt: "I wait six weeks for most invoices to be paid.",
            origin: "extracted_content",
            class: "direct",
          },
          {
            handle: "S02",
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
      },
    ],
  };
}

function validationOutput() {
  // S01 news.example.com, S02 reviews.example.org.
  return analysisFixtures.validation.valid;
}

function competitorsOutput() {
  // S01 reviews.example.com/invoice-tool, S02 reviews.example.net/payremind, S03 zine.
  const [invoiceTool, payRemind] = analysisFixtures.marketResearch.valid.competitors;
  return {
    ...analysisFixtures.marketResearch.valid,
    competitors: [
      { ...invoiceTool, evidence: [{ ...invoiceTool?.evidence[0], handle: "S01" }] },
      { ...payRemind, evidence: [{ ...payRemind?.evidence[0], handle: "S02" }] },
    ],
  };
}

function gapsOutput() {
  // Eight pooled sources with content, by ascending canonical URL: blog S01, forum S02,
  // groups S03, news S04, reviews.example.com/invoice-tool S05, payremind S06, reviewsPay S07,
  // zine S08.
  const claim = analysisFixtures.marketGap.valid.claims[0];
  return {
    ...analysisFixtures.marketGap.valid,
    claims: [{ ...claim, evidence: [{ ...claim?.evidence[0], handle: "S05" }] }],
  };
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

async function setupPipeline() {
  const harness = makeTestHarness();
  const session = await harness.seedSession({ status: "pending" });
  const data = new InMemoryEvidenceData();
  data.createSession(session.id);
  const checkpoints = new InMemoryCheckpointStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  const pool = new DataBackedPool(data, session.id);
  const pages = await buildPages();
  const extractionProvider = new PageExtractionProvider(pages);
  const searchProviders = new Map<ResearchStage, StageSearchProvider>(
    STAGES.map((stage) => [stage, new StageSearchProvider(stage)]),
  );
  const llm = new PipelineLLM();
  llm.inner.script(
    analysisFixtures.audience.valid,
    discoveryOutput(),
    validationOutput(),
    competitorsOutput(),
    gapsOutput(),
    analysisFixtures.opportunityGeneration.valid,
    analysisFixtures.opportunityEvaluation.valid,
  );

  // Shared infrastructure of one session: cache, counters, progress.
  const cacheClock = new FixedClock();
  const cacheManager = makeCacheManager({
    cache: new InMemoryCacheProvider(cacheClock),
    clock: cacheClock,
    ids: new SequentialIdGenerator(),
    settings: PIPELINE_SETTINGS,
    sleep: (ms) => {
      cacheClock.advanceMs(ms);
      return Promise.resolve();
    },
    log: () => undefined,
  });
  const counters = new InMemoryProgressCounter();
  counters.createSession(session.id);
  const progress = new InMemoryProgressReporter();
  const enforcer = makeBudgetEnforcer(counters);
  const budgetRefusals: BudgetExceededError[] = [];
  const budget: BudgetEnforcer = {
    async reserve(sessionId: string, counter: BudgetCounter, limit: number): Promise<void> {
      try {
        await enforcer.reserve(sessionId, counter, limit);
      } catch (error) {
        if (error instanceof BudgetExceededError) budgetRefusals.push(error);
        throw error;
      }
    },
  };
  const economicProvider = new InMemoryEconomicDataProvider();
  const limiter = makeConcurrencyLimiter(SCOPE_LIMITS.maxConcurrency);
  const { region, languages } = session.configuration;

  function servicesFactory(sessionId: string, stage: ResearchStage): StageServices {
    return {
      search: makeSearchFacade({
        provider: searchProviders.get(stage) as StageSearchProvider,
        cacheManager,
        budget,
        pool,
        progress,
        sessionId,
        region,
        languages,
        scopeLimits: SCOPE_LIMITS,
        providerConfigVersion: "v1",
        stage,
      }),
      extraction: makeExtractionFacade({
        provider: extractionProvider,
        cacheManager,
        budget,
        pool,
        progress,
        isAcceptableUrl: (url) => url.startsWith("https://"),
        clock: cacheClock,
        sessionId,
        scopeLimits: SCOPE_LIMITS,
        stage,
      }),
      analyze: makeAnalysisFacade({
        provider: llm,
        cacheManager,
        budget,
        progress,
        sessionId,
        scopeLimits: SCOPE_LIMITS,
        model: MODEL,
      }),
      economicData: makeEconomicDataFacade({
        provider: economicProvider,
        cacheManager,
        pool,
        progress,
        sessionId,
        scopeLimits: SCOPE_LIMITS,
        providerConfigVersion: "v1",
        stage,
      }),
      researchPool: pool,
      concurrencyLimiter: limiter,
      progress,
    };
  }

  // The eight real handlers, wrapped only to record the order in which the runner calls them.
  const executed: ResearchStage[] = [];
  const handlers: StageHandler[] = makeAgentHandlers({
    settings: AGENT_SETTINGS,
    checkpoints,
    findings: new InMemoryFindingsStore(data),
    evidence: new InMemoryEvidenceStore(data),
    runs: recorder,
    clock: new FixedClock(),
  }).map((handler) => ({
    stage: handler.stage,
    agentType: handler.agentType,
    execute: (context) => {
      executed.push(handler.stage);
      return handler.execute(context);
    },
  }));
  const registry = makeHandlerRegistry(handlers);

  const jobs = new InMemoryJobRepository();
  STAGES.forEach((stage, index) => {
    jobs.seedJob({
      id: `job-${stage}`,
      researchSessionId: session.id,
      stage,
      messageId: String(index + 1),
      state: "queued",
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: null,
      failureCode: null,
    });
  });
  const run = makeRunStageJob({
    sessionRepo: harness.repo,
    jobs,
    agentRuns: new InMemoryAgentRunRepository(),
    handlers: registry,
    servicesFactory,
    advance: harness.advanceResearchSession,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings: { job: JOB_SETTINGS, scopeLimits: SCOPE_LIMITS },
  });

  /** Claims the stage's job and runs it, as the Stage_Worker does for one message. */
  async function runStage(stage: ResearchStage) {
    const runId = recorder.start(session.id, stage);
    const claim = await jobs.claimJob({
      sessionId: session.id,
      stage,
      leaseOwner: WORKER,
      leaseSeconds: JOB_SETTINGS.leaseSeconds,
      maxAttempts: MAX_ATTEMPTS,
      now: harness.clock.now(),
    });
    if (!claim.applied) throw new Error(`claim not applied for ${stage}`);
    const result = await run({
      jobId: claim.job.id,
      sessionId: session.id,
      stage,
      messageId: claim.job.messageId ?? "0",
      leaseOwner: WORKER,
      attempt: claim.job.attempts,
      abortSignal: neverAborted,
    });
    const details = recorder.details(runId);
    recorder.finish(runId);
    return { result, runDetails: details };
  }

  const status = async (): Promise<SessionStatus | undefined> =>
    (await harness.repo.findById(session.id))?.status;

  return {
    harness,
    session,
    data,
    checkpoints,
    pool,
    jobs,
    counters,
    budgetRefusals,
    searchProviders,
    extractionProvider,
    llm,
    executed,
    runStage,
    status,
  };
}

type Pipeline = Awaited<ReturnType<typeof setupPipeline>>;

/** What each stage must have persisted once it has run (design: stage outputs). */
const ROWS_AFTER: Readonly<Record<ResearchStage, (p: Pipeline) => void>> = {
  audience_research: (p) => {
    expect(p.data.tables.audiences.size).toBe(1);
    expect([...p.data.tables.audiences.values()][0]?.unit.builtWithoutEvidence).toBe(false);
    expect(p.data.tables.painPoints.size).toBe(0);
  },
  pain_discovery: (p) => {
    const painPoints = [...p.data.tables.painPoints.values()];
    expect(painPoints).toHaveLength(1);
    expect(painPoints[0]?.validationStatus).toBe("candidate");
    expect(p.data.tables.evidence.size).toBe(2);
    expect([...p.data.tables.claims.values()].map((claim) => claim.claimType)).toEqual([
      "fact",
      "interpretation",
    ]);
    expect(p.data.tables.painPointEvidence.size).toBe(2);
  },
  pain_validation: (p) => {
    const [painPoint] = [...p.data.tables.painPoints.values()];
    expect(painPoint).toMatchObject({
      validationStatus: "validated",
      independentSourceCount: 2,
      estimatedIntensity: "high",
    });
    expect(painPoint?.observedFrequency).not.toBeNull();
    expect(p.data.tables.claims.size).toBe(3);
  },
  market_research: (p) => {
    const competitors = [...p.data.tables.competitors.values()];
    expect(competitors.map((competitor) => competitor.name)).toEqual(["InvoiceTool", "PayRemind"]);
    expect(competitors.map((competitor) => competitor.pricingStatus)).toEqual([
      "documented",
      "unavailable",
    ]);
    expect(competitors[1]?.pricing).toBeNull();
    expect(p.data.tables.competitorPainPoints.size).toBe(2);
  },
  market_gap_analysis: (p) => {
    expect(p.data.tables.marketGaps.size).toBe(1);
    expect(p.data.tables.marketGapClaims.size).toBe(1);
    const gapClaimIds = new Set(
      [...p.data.tables.marketGapClaims.values()].map((link) => link.right),
    );
    for (const id of gapClaimIds) {
      // A gap is an interpretation, never a documented fact.
      expect(p.data.tables.claims.get(id)?.claimType).toBe("interpretation");
    }
  },
  opportunity_generation: (p) => {
    expect(p.data.tables.opportunities.size).toBe(1);
    expect(p.data.tables.opportunityMarketGaps.size).toBe(1);
    expect(p.data.tables.opportunityCompetitors.size).toBe(1);
    expect(p.data.tables.opportunityClaims.size).toBeGreaterThanOrEqual(1);
    expect(p.data.tables.scores.size).toBe(0);
  },
  opportunity_evaluation: (p) => {
    const scores = [...p.data.tables.scores.values()];
    const byDimension = new Map(scores.map((score) => [score.dimension, score.value]));
    // Computed from the Domain_Layer, never from the model.
    expect(byDimension.get("frequency")).not.toBeNull();
    expect(byDimension.get("competition")).not.toBeNull();
    expect(byDimension.get("pain_intensity")).toBe(80);
    expect(byDimension.get("willingness_to_pay") ?? null).toBeNull();
    expect(p.data.tables.audits.size).toBe(0);
  },
  evidence_audit: (p) => {
    const claims = [...p.data.tables.claims.values()];
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.some((claim) => claim.auditStatus === "verified")).toBe(true);
    for (const claim of claims) {
      if (claim.auditStatus === "verified") expect(claim.claimType).toBe("fact");
    }
    const audits = [...p.data.tables.audits.values()];
    expect(audits).toHaveLength(p.data.tables.opportunities.size);
    for (const audit of audits) {
      expect(audit.summary).toMatch(/not a guarantee/);
    }
  },
};

describe("the eight agent handlers end to end over the Spec 04 pipeline doubles", () => {
  it("runs a session through all eight stages and completes it", async () => {
    const p = await setupPipeline();
    const statusBefore: (SessionStatus | undefined)[] = [];
    const statusAfter: (SessionStatus | undefined)[] = [];

    for (const stage of STAGES) {
      statusBefore.push(await p.status());
      const { result, runDetails } = await p.runStage(stage);
      expect(result, `stage ${stage}`).toBe("executed");
      statusAfter.push(await p.status());

      // Rows persisted by this stage, and the stage's own analysis recorded on its agent run.
      ROWS_AFTER[stage](p);
      expect(runDetails).toEqual({ model: MODEL, promptVersion: PROMPT_BY_STAGE[stage] });
      expect(p.checkpoints.isComplete(p.session.id, stage)).toBe(true);
      const job = await p.jobs.findBySessionAndStage(p.session.id, stage);
      expect(job).toMatchObject({ state: "completed", failureCode: null });
      expect(job?.errorCode ?? null).toBeNull();
    }

    // Stage order: the runner called each handler once, in lifecycle order, and the session
    // moved one stage at a time to `completed`.
    expect(p.executed).toEqual(STAGES);
    expect(statusBefore).toEqual(["pending", ...STAGES.slice(1)]);
    expect(statusAfter).toEqual([...STAGES.slice(1), "completed"]);
    expect(p.harness.scheduler.requests.map((request) => request.stage)).toEqual(STAGES);
    expect(await p.status()).toBe("completed");
    expect((await p.harness.repo.findById(p.session.id))?.failure).toBeNull();

    // No stage was refused by the budget, and the counters stay inside the Scope_Limits.
    expect(p.budgetRefusals).toEqual([]);
    const used = p.counters.counts(p.session.id);
    expect(used.queriesUsed).toBeLessThanOrEqual(SCOPE_LIMITS.maxQueries);
    expect(used.extractionsUsed).toBeLessThanOrEqual(SCOPE_LIMITS.maxExtractions);
    expect(used.analysesUsed).toBeLessThanOrEqual(SCOPE_LIMITS.maxAnalyses);
    expect(used.analysesUsed).toBe(STAGES.length);
    expect((await p.pool.listSources(p.session.id)).length).toBeLessThanOrEqual(
      SCOPE_LIMITS.maxSources,
    );
  });

  it("gives Pain Hunter and Market Hunter at least two distinct source types each", async () => {
    const p = await setupPipeline();
    for (const stage of STAGES) expect((await p.runStage(stage)).result).toBe("executed");

    const sources = await p.pool.listSources(p.session.id);
    const typesFoundBy = (stages: readonly ResearchStage[]): Set<SourceType> =>
      new Set(
        sources
          .filter((source) => stages.includes(source.discoveredByStage))
          .map((source) => source.sourceType),
      );
    const painHunter = typesFoundBy(["audience_research", "pain_discovery", "pain_validation"]);
    const marketHunter = typesFoundBy(["market_research", "market_gap_analysis"]);
    expect(painHunter.size).toBeGreaterThanOrEqual(2);
    expect(marketHunter.size).toBeGreaterThanOrEqual(2);

    // The handlers saw the same thing: neither recorded a missing-diversity limitation.
    const limitations = [...p.data.tables.limitations.values()].map((row) => row.code);
    expect(limitations).not.toContain("single_source_type");
    expect(limitations).not.toContain("no_sources_found");
  });

  it("keeps every persisted evidence row tied to a pooled source of the session", async () => {
    const p = await setupPipeline();
    for (const stage of STAGES) expect((await p.runStage(stage)).result).toBe("executed");

    const pooledUrls = new Set((await p.pool.listSources(p.session.id)).map((s) => s.canonicalUrl));
    for (const evidence of p.data.tables.evidence.values()) {
      const source = p.data.tables.sources.get(evidence.sourceId);
      expect(source && pooledUrls.has(source.canonicalUrl)).toBe(true);
    }
    // Every source a handler cited is one of the scripted example hosts.
    for (const url of pooledUrls)
      expect(url).toMatch(/^https:\/\/[a-z.]+\.example\.(com|net|org)\//);
  });
});
