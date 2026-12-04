import { describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  analysisFixtures,
  extractedContents,
  indicatorObservations,
  searchResults,
  SOURCE_TEXTS,
} from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEconomicDataProvider } from "../../testing/in-memory-economic-data-provider.ts";
import {
  InMemoryEvidenceData,
  type EvidenceDataOperationName,
} from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import type { LLMRequest } from "../ports/llm-provider.ts";
import type { PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type {
  AnalysisDescriptor,
  StageAbortSignal,
  StageAnalyze,
  StageContext,
  StageHandler,
  StageOutcome,
} from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError } from "../provider-error.ts";
import { makeAgentHandlers } from "./agent-handlers.ts";
import type { AgentSettings } from "./agent-settings.ts";

// Feature: evidence-and-opportunities, duplicate delivery and empty-result tests (task 12.5)
// **Validates: Requirements 3.9, 21.9, 21.10, 21.11, 28.8**

const SETTINGS: AgentSettings = {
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

const STAGES = RESEARCH_STAGES as readonly ResearchStage[];

// ---------------------------------------------------------------------------
// Scripted world: pages, search results, and one analysis responder per Prompt_Version.
// ---------------------------------------------------------------------------

const BLOG_TEXT =
  "Another freelancer writes: late payment is the biggest problem for me, and chasing invoices ruins my week.";
const SPREADSHEET_EXCERPT = "Half of us use spreadsheets to track who owes what.";
const BLOG_EXCERPT = "late payment is the biggest problem for me";

const PAGES = new Map<string, { host: string; text: string }>([
  [extractedContents.complaint.url, { host: "forum.example.com", text: SOURCE_TEXTS.complaint }],
  [
    extractedContents.corroboration.url,
    { host: "groups.example.org", text: SOURCE_TEXTS.corroboration },
  ],
  [
    extractedContents.competitorReview.url,
    { host: "reviews.example.com", text: SOURCE_TEXTS.competitorReview },
  ],
  [
    extractedContents.competitorNoPrice.url,
    { host: "reviews.example.net", text: SOURCE_TEXTS.competitorNoPrice },
  ],
  [extractedContents.truncated.url, { host: "blog.example.com", text: BLOG_TEXT }],
]);

interface DigestRuntime {
  readonly crypto: {
    readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}
async function sha256(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The handle of the extracted text that contains `needle`, from the request's own parts. */
function handleContaining(request: LLMRequest<unknown>, needle: string): string {
  for (const part of request.untrustedContent) {
    const match = /^\[(S\d+) text\] /.exec(part);
    if (match?.[1] !== undefined && part.includes(needle)) return match[1];
  }
  throw new Error(`Test setup: no extracted text contains "${needle}"`);
}

/** Rewrites every `{ handle, excerpt }` pair so the handle names the source that holds the excerpt. */
function rehandle(value: unknown, request: LLMRequest<unknown>): unknown {
  if (Array.isArray(value)) return value.map((item) => rehandle(item, request));
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) copy[key] = rehandle(item, request);
  if (typeof record.handle === "string" && typeof record.excerpt === "string") {
    copy.handle = handleContaining(request, record.excerpt);
  }
  return copy;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type DiscoveryMode = "one" | "two" | "none";
type ValidationMode = "valid" | "fabricated";

interface Modes {
  discovery: DiscoveryMode;
  validation: ValidationMode;
}

function discoveryResponse(request: LLMRequest<unknown>, mode: DiscoveryMode): unknown {
  if (mode === "none") return { schemaVersion: 1, insufficientEvidence: true, painPoints: [] };
  const first = clone(analysisFixtures.discovery.valid.painPoints[0]) as Record<string, unknown>;
  const painPoints: unknown[] = [first];
  if (mode === "two") {
    painPoints.push({
      ...first,
      title: "Freelancers track unpaid invoices in spreadsheets",
      description: "Debts are tracked by hand.",
      consequences: [],
      currentSolutions: [],
      evidence: [
        {
          handle: "S01",
          excerpt: SPREADSHEET_EXCERPT,
          origin: "extracted_content",
          class: "direct",
        },
      ],
      claims: [
        {
          statement: "Many freelancers rely on spreadsheets to track debts.",
          type: "interpretation",
          assertsPattern: false,
          evidenceRefs: [0],
        },
      ],
    });
  }
  return rehandle({ schemaVersion: 1, insufficientEvidence: false, painPoints }, request);
}

function validationResponse(request: LLMRequest<unknown>, mode: ValidationMode): unknown {
  const evidence = [
    { handle: "S99", excerpt: BLOG_EXCERPT, origin: "extracted_content", class: "direct" },
  ];
  const response = {
    ...clone(analysisFixtures.validation.valid),
    evidence,
    claims: [
      {
        statement: "Late payment is a recurring concern among freelancers.",
        type: "interpretation",
        assertsPattern: true,
        evidenceRefs: [0],
      },
    ],
  };
  return mode === "fabricated" ? response : rehandle(response, request);
}

function generationResponse(): unknown {
  const first = clone(analysisFixtures.opportunityGeneration.valid.opportunities[0]);
  const second = {
    ...first,
    name: "Late payment ledger",
    description: "Tracks every unpaid invoice in one place.",
  };
  return { schemaVersion: 1, insufficientEvidence: false, opportunities: [first, second] };
}

function evaluationResponse(request: LLMRequest<unknown>): unknown {
  const handles = request.untrustedContent
    .map((part) => /^\[(O\d+) opportunity\]/.exec(part)?.[1])
    .filter((handle): handle is string => handle !== undefined);
  const scores = clone(analysisFixtures.opportunityEvaluation.valid.evaluations[0]?.scores);
  return {
    schemaVersion: 1,
    insufficientEvidence: false,
    evaluations: handles.map((opportunity) => ({ opportunity, scores })),
  };
}

function judgmentResponse(request: LLMRequest<unknown>): unknown {
  const judgments: { claim: string; evidence: string; judgment: string }[] = [];
  for (const part of request.untrustedContent) {
    let claim: string | undefined;
    for (const line of part.split("\n")) {
      const claimMatch = /^\[(K\d+)\]/.exec(line);
      if (claimMatch?.[1] !== undefined) claim = claimMatch[1];
      const evidenceMatch = /^\[(E\d+)\]/.exec(line);
      if (claim !== undefined && evidenceMatch?.[1] !== undefined) {
        judgments.push({ claim, evidence: evidenceMatch[1], judgment: "entails" });
      }
    }
  }
  return { schemaVersion: 1, insufficientEvidence: false, judgments };
}

function respond(version: string, request: LLMRequest<unknown>, modes: Modes): unknown {
  switch (version) {
    case analysisFixtures.audience.promptVersion:
      return analysisFixtures.audience.valid;
    case analysisFixtures.discovery.promptVersion:
      return discoveryResponse(request, modes.discovery);
    case analysisFixtures.validation.promptVersion:
      return validationResponse(request, modes.validation);
    case analysisFixtures.marketResearch.promptVersion:
      return rehandle(analysisFixtures.marketResearch.valid, request);
    case analysisFixtures.marketGap.promptVersion:
      return rehandle(analysisFixtures.marketGap.valid, request);
    case analysisFixtures.opportunityGeneration.promptVersion:
      return generationResponse();
    case analysisFixtures.opportunityEvaluation.promptVersion:
      return evaluationResponse(request);
    case analysisFixtures.claimAudit.promptVersion:
      return judgmentResponse(request);
    default:
      throw new Error(`Test setup: no response for ${version}`);
  }
}

// ---------------------------------------------------------------------------
// In-memory pipeline harness
// ---------------------------------------------------------------------------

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

interface InjectedFailure {
  before?: (operation: EvidenceDataOperationName) => void;
  after?: (operation: EvidenceDataOperationName) => Promise<void> | void;
}

interface MutableSignal extends StageAbortSignal {
  aborted: boolean;
}

function createHarness(initial: Partial<Modes> = {}) {
  const modes: Modes = { discovery: "one", validation: "valid", ...initial };
  const injected: InjectedFailure = {};
  const data = new InMemoryEvidenceData({
    before: (operation) => injected.before?.(operation),
    after: (operation) => injected.after?.(operation),
  });
  const sessionId = data.createSession();
  const checkpoints = new InMemoryCheckpointStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  const handlers = new Map<ResearchStage, StageHandler>(
    makeAgentHandlers({
      settings: SETTINGS,
      checkpoints,
      findings: new InMemoryFindingsStore(data),
      evidence: new InMemoryEvidenceStore(data),
      runs: recorder,
      clock: new FixedClock(),
    }).map((handler) => [handler.stage, handler]),
  );
  const pool = new DataBackedPool(data, sessionId);
  const economic = new InMemoryEconomicDataProvider();
  economic.setDefault(indicatorObservations.complete);
  const signal: MutableSignal = {
    aborted: false,
    addEventListener() {},
    removeEventListener() {},
  };
  const analyses: string[] = [];
  const started = new Set<ResearchStage>();
  let current: ResearchStage = "audience_research";

  const register = async (
    url: string,
    sourceType: PoolSource["sourceType"],
    origin: PoolSource["origin"],
    query: string | null,
  ) => {
    const canonical = canonicalizeUrl(url);
    if (!canonical.ok) return;
    await pool.addSource(sessionId, {
      canonicalUrl: canonical.url,
      originalUrl: url,
      sourceType,
      origin,
      provider: origin === "economic_data" ? "world_bank" : "tavily",
      discoveredByStage: current,
      discoveryQuery: query,
      reusedFromCache: false,
      extractedContent: null,
      contentHash: null,
      contentTruncated: false,
    });
  };

  const analyze: StageAnalyze = async <T>(
    request: LLMRequest<T>,
    descriptor: AnalysisDescriptor,
  ) => {
    analyses.push(descriptor.promptVersion);
    const raw = respond(descriptor.promptVersion, request as LLMRequest<unknown>, modes);
    const parsed = request.outputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProviderError({
        code: "INVALID_OUTPUT",
        provider: "gemini",
        operation: "generate",
      });
    }
    return { value: parsed.data, model: "in-memory-model" };
  };

  const context = (attempt: number): StageContext => ({
    sessionId,
    configuration: { audience: "Freelance designers", region: "Mexico", languages: ["en"] },
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses: 16,
      maxConcurrency: 3,
    },
    abortSignal: signal,
    attempt,
    services: {
      search: {
        async search(request) {
          // The audience stage reads no source here, so every source belongs to the stage that
          // extracts it (see the note on resumed discovery in the task report).
          if (current === "audience_research") return [];
          const results =
            request.sourceType === "community"
              ? searchResults.community
              : request.sourceType === "reviews"
                ? searchResults.reviews
                : request.sourceType === "web"
                  ? searchResults.web
                  : [];
          for (const result of results) {
            await register(result.url, result.sourceType, "search", request.query);
          }
          return [...results];
        },
      },
      extraction: {
        async extract(request) {
          const page = PAGES.get(request.url);
          if (page === undefined) {
            throw new ProviderError({
              code: "CONTENT_BLOCKED",
              provider: "tavily",
              operation: "extract",
            });
          }
          const contentHash = await sha256(page.text);
          const canonical = canonicalizeUrl(request.url);
          if (canonical.ok) {
            await pool.attachContent(sessionId, canonical.url, {
              text: page.text,
              contentHash,
              truncated: false,
            });
          }
          return {
            url: request.url,
            host: page.host,
            text: page.text,
            contentHash,
            truncated: false,
            provider: "tavily" as const,
            extractedAt: "2025-03-11T17:00:00.000Z",
          };
        },
      },
      analyze,
      economicData: {
        async getIndicator(request) {
          const rows = await economic.getIndicator(request);
          for (const row of rows) {
            await register(
              row.sourceUrl,
              "official_statistics",
              "economic_data",
              request.indicatorCode,
            );
          }
          return rows;
        },
      },
      researchPool: pool,
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    },
  });

  const run = (stage: ResearchStage, attempt = 1): Promise<StageOutcome> => {
    current = stage;
    if (!started.has(stage)) {
      recorder.start(sessionId, stage);
      started.add(stage);
    }
    const handler = handlers.get(stage);
    if (handler === undefined) throw new Error(`No handler for ${stage}`);
    return handler.execute(context(attempt));
  };

  /** Runs every stage up to and including `last`, each of which must complete. */
  const runThrough = async (last: ResearchStage): Promise<void> => {
    for (const stage of STAGES.slice(0, STAGES.indexOf(last) + 1)) {
      await expect(run(stage)).resolves.toBe("completed");
    }
  };

  return {
    data,
    sessionId,
    checkpoints,
    injected,
    signal,
    analyses,
    run,
    runThrough,
    clearInjection() {
      injected.before = undefined;
      injected.after = undefined;
      signal.aborted = false;
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

// ---------------------------------------------------------------------------
// Assertions over stored rows
// ---------------------------------------------------------------------------

const sorted = (values: readonly string[]): string[] => [...values].sort();

/** Content-keyed view of the findings, independent of generated ids and of limitation counts. */
function fingerprint(data: InMemoryEvidenceData) {
  const t = data.tables;
  const { limitations: _l, checkpoints: _c, runs: _r, ...counts } = data.rowCounts();
  return {
    counts,
    painPoints: sorted(
      [...t.painPoints.values()].map((r) => `${r.dedupeKey}|${r.validationStatus}`),
    ),
    claims: sorted([...t.claims.values()].map((r) => r.dedupeKey)),
    evidence: sorted([...t.evidence.values()].map((r) => r.excerptHash)),
    competitors: sorted([...t.competitors.values()].map((r) => r.nameKey)),
    marketGaps: sorted([...t.marketGaps.values()].map((r) => r.dedupeKey)),
    opportunities: sorted([...t.opportunities.values()].map((r) => r.dedupeKey)),
    scores: sorted([...t.scores.values()].map((r) => `${r.dimension}|${String(r.value)}`)),
    audits: sorted([...t.audits.values()].map((r) => r.auditStatus)),
  };
}

/** No logical result appears twice: every natural key is unique among the stored rows. */
function expectNoDuplicates(data: InMemoryEvidenceData): void {
  const t = data.tables;
  const unique = (label: string, keys: readonly string[]) => {
    expect(new Set(keys).size, `duplicate ${label}`).toBe(keys.length);
  };
  unique(
    "Pain_Point",
    [...t.painPoints.values()].map((r) => r.dedupeKey),
  );
  unique(
    "Claim",
    [...t.claims.values()].map((r) => r.dedupeKey),
  );
  unique(
    "Evidence_Record",
    [...t.evidence.values()].map((r) => `${r.sourceId}|${r.excerptHash}`),
  );
  unique(
    "Competitor",
    [...t.competitors.values()].map((r) => r.nameKey),
  );
  unique(
    "Market_Gap",
    [...t.marketGaps.values()].map((r) => `${r.painPointId}|${r.dedupeKey}`),
  );
  unique(
    "Opportunity",
    [...t.opportunities.values()].map((r) => `${r.painPointId}|${r.dedupeKey}`),
  );
  unique(
    "Opportunity_Audit",
    [...t.audits.values()].map((r) => r.opportunityId),
  );
  unique(
    "Opportunity score",
    [...t.scores.values()].map((r) => `${r.opportunityId}|${r.dimension}`),
  );
}

/** A unit is atomic: a stored row never lacks the links its unit wrote with it. */
function expectWholeUnits(data: InMemoryEvidenceData): void {
  const t = data.tables;
  for (const painPoint of t.painPoints.values()) {
    const linked = [...t.painPointEvidence.values()].some((l) => l.left === painPoint.id);
    expect(linked, `Pain_Point ${painPoint.title} has no evidence`).toBe(true);
  }
  for (const claim of t.claims.values()) {
    // Estimates and hypotheses carry no evidence of their own.
    if (claim.claimType !== "fact" && claim.claimType !== "interpretation") continue;
    const linked = [...t.claimEvidence.values()].some((l) => l.left === claim.id);
    expect(linked, `Claim ${claim.statement} has no evidence`).toBe(true);
  }
  for (const opportunity of t.opportunities.values()) {
    const linked = [...t.opportunityClaims.values()].some((l) => l.left === opportunity.id);
    expect(linked, "Opportunity has no claim link").toBe(true);
  }
  const perOpportunity = new Map<string, number>();
  for (const score of t.scores.values()) {
    perOpportunity.set(score.opportunityId, (perOpportunity.get(score.opportunityId) ?? 0) + 1);
  }
  expect(new Set(perOpportunity.values()).size).toBeLessThanOrEqual(1);
}

const limitationCodes = (data: InMemoryEvidenceData, stage: ResearchStage): string[] =>
  [...data.tables.limitations.values()].filter((row) => row.stage === stage).map((r) => r.code);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("duplicate delivery of each stage", () => {
  it.each(STAGES)("%s: a second delivery after completion adds nothing", async (stage) => {
    const h = createHarness();
    await h.runThrough(stage);
    const before = fingerprint(h.data);
    expect(before).toEqual(fingerprint(h.data));

    await expect(h.run(stage, 2)).resolves.toBe("completed");

    expect(fingerprint(h.data)).toEqual(before);
    expectNoDuplicates(h.data);
  });

  it.each(STAGES)(
    "%s: a delivery repeated after a crash before completion yields the uninterrupted rows",
    async (stage) => {
      const baseline = createHarness();
      await baseline.runThrough(stage);

      const h = createHarness();
      if (stage !== STAGES[0])
        await h.runThrough(STAGES[STAGES.indexOf(stage) - 1] as ResearchStage);
      h.injected.before = (operation) => {
        if (operation === "markCheckpointComplete") throw new Error("injected crash");
      };
      await expect(h.run(stage)).rejects.toThrow("injected crash");
      expect(h.checkpoints.isComplete(h.sessionId, stage)).toBe(false);
      expectNoDuplicates(h.data);

      h.clearInjection();
      await expect(h.run(stage, 2)).resolves.toBe("completed");

      expect(h.checkpoints.isComplete(h.sessionId, stage)).toBe(true);
      expect(fingerprint(h.data)).toEqual(fingerprint(baseline.data));
      expectNoDuplicates(h.data);
    },
  );

  it("keeps one Opportunity_Audit per Opportunity when the audit is delivered repeatedly", async () => {
    const h = createHarness();
    await h.runThrough("evidence_audit");
    const opportunities = h.data.tables.opportunities.size;
    expect(opportunities).toBeGreaterThan(0);
    expect(h.data.tables.audits.size).toBe(opportunities);

    await h.run("evidence_audit", 2);
    await h.run("evidence_audit", 3);

    expect(h.data.tables.audits.size).toBe(opportunities);
  });
});

/** Stages whose output is several atomic units, with the store operation that persists one. */
const MULTI_UNIT_STAGES: readonly {
  readonly stage: ResearchStage;
  readonly operation: EvidenceDataOperationName;
  readonly modes: Partial<Modes>;
  /** Units in an uninterrupted run. */
  readonly total: number;
  /** How many units survive a failing store; evaluation writes both scores in one unit. */
  readonly survivors: readonly number[];
  readonly units: (data: InMemoryEvidenceData) => number;
}[] = [
  {
    stage: "pain_discovery",
    total: 2,
    survivors: [0, 1],
    operation: "persistPainPointUnit",
    modes: { discovery: "two" },
    units: (data) => data.tables.painPoints.size,
  },
  {
    stage: "market_research",
    total: 2,
    survivors: [0, 1],
    operation: "persistCompetitorUnit",
    modes: {},
    units: (data) => data.tables.competitors.size,
  },
  {
    stage: "opportunity_generation",
    total: 2,
    survivors: [0, 1],
    operation: "persistOpportunityUnit",
    modes: {},
    units: (data) => data.tables.opportunities.size,
  },
  {
    stage: "opportunity_evaluation",
    total: 2,
    survivors: [0],
    operation: "persistScoresUnit",
    modes: {},
    units: (data) => new Set([...data.tables.scores.values()].map((r) => r.opportunityId)).size,
  },
];

async function harnessBefore(stage: ResearchStage, modes: Partial<Modes>): Promise<Harness> {
  const h = createHarness(modes);
  const index = STAGES.indexOf(stage);
  if (index > 0) await h.runThrough(STAGES[index - 1] as ResearchStage);
  return h;
}

describe.each(MULTI_UNIT_STAGES)("$stage: interrupted unit writes", (spec) => {
  it("writes the expected units in an uninterrupted run", async () => {
    const h = await harnessBefore(spec.stage, spec.modes);
    await expect(h.run(spec.stage)).resolves.toBe("completed");
    expect(spec.units(h.data)).toBe(spec.total);
  });

  it.each(spec.survivors)(
    "a store that fails after %i unit(s) keeps those units whole and resumes without duplicates",
    async (survivors) => {
      const baseline = await harnessBefore(spec.stage, spec.modes);
      await baseline.run(spec.stage);

      const h = await harnessBefore(spec.stage, spec.modes);
      let calls = 0;
      h.injected.before = (operation) => {
        if (operation !== spec.operation) return;
        calls += 1;
        if (calls > survivors) throw new Error("injected store failure");
      };

      await expect(h.run(spec.stage)).rejects.toThrow("injected store failure");

      expect(spec.units(h.data)).toBe(survivors);
      expectWholeUnits(h.data);
      expectNoDuplicates(h.data);
      expect(h.checkpoints.isComplete(h.sessionId, spec.stage)).toBe(false);
      const stored = await h.checkpoints.load(h.sessionId, spec.stage);
      if (survivors === 0) {
        expect(stored).toBeNull();
      } else {
        // The checkpoint was written with the surviving units, one sequence step per unit.
        expect(stored?.sequence).toBe(survivors);
      }

      h.clearInjection();
      await expect(h.run(spec.stage, 2)).resolves.toBe("completed");

      expect(fingerprint(h.data)).toEqual(fingerprint(baseline.data));
      expectNoDuplicates(h.data);
    },
  );

  it("an abort after the first unit leaves only whole units and resumes to the same rows", async () => {
    const baseline = await harnessBefore(spec.stage, spec.modes);
    await baseline.run(spec.stage);

    const h = await harnessBefore(spec.stage, spec.modes);
    h.injected.after = (operation) => {
      if (operation === spec.operation) h.signal.aborted = true;
    };

    const outcome = await h.run(spec.stage).then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );

    expectWholeUnits(h.data);
    expectNoDuplicates(h.data);
    if ("error" in outcome) {
      expect(h.checkpoints.isComplete(h.sessionId, spec.stage)).toBe(false);
    }

    h.clearInjection();
    await expect(h.run(spec.stage, 2)).resolves.toBe("completed");

    expect(fingerprint(h.data)).toEqual(fingerprint(baseline.data));
  });
});

describe("a session with no validated Pain_Point", () => {
  const LATER_STAGES = STAGES.slice(STAGES.indexOf("market_research"));

  it.each([
    ["no Pain_Point is discovered", { discovery: "none" } as Partial<Modes>],
    // A pain point whose validation evidence is fabricated stays `weak` and still continues:
    // it rests on its verified discovery quote, so it is not part of this table any more.
  ])("completes every later stage with the matching limitation when %s", async (_name, modes) => {
    const h = createHarness(modes);
    await h.runThrough("pain_validation");
    expect(
      [...h.data.tables.painPoints.values()].filter((r) => r.validationStatus === "validated"),
    ).toHaveLength(0);
    expect(limitationCodes(h.data, "pain_validation")).toContain("no_validated_pain_points");
    const analysesBefore = h.analyses.length;

    for (const stage of LATER_STAGES) {
      await expect(h.run(stage)).resolves.toBe("completed");
    }

    expect(limitationCodes(h.data, "opportunity_generation")).toContain("no_validated_pain_points");
    const t = h.data.tables;
    expect(t.competitors.size).toBe(0);
    expect(t.marketGaps.size).toBe(0);
    expect(t.opportunities.size).toBe(0);
    expect(t.scores.size).toBe(0);
    expect(t.audits.size).toBe(0);
    // Only the audit may call the model (it judges the market-context claims); no other later
    // stage spends an analysis on nothing.
    expect(
      h.analyses
        .slice(analysesBefore)
        .filter((v) => v !== analysisFixtures.claimAudit.promptVersion),
    ).toEqual([]);
    expectNoDuplicates(h.data);
  });

  it("records insufficient_evidence for discovery when the model finds nothing", async () => {
    const h = createHarness({ discovery: "none" });
    await h.runThrough("pain_discovery");

    expect(limitationCodes(h.data, "pain_discovery")).toContain("insufficient_evidence");
    expect(h.data.tables.painPoints.size).toBe(0);
  });
});
