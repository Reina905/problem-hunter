import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  adversarialContent,
  adversarialSearchResult,
  analysisFixtures,
  SOURCE_TEXTS,
} from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCacheProvider } from "../../testing/in-memory-cache-provider.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEconomicDataProvider } from "../../testing/in-memory-economic-data-provider.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../testing/in-memory-llm-provider.ts";
import { InMemoryProgressCounter } from "../../testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "../../testing/in-memory-progress-reporter.ts";
import { InMemorySearchProvider } from "../../testing/in-memory-search-provider.ts";
import { SequentialIdGenerator } from "../../testing/sequential-id-generator.ts";
import { makeBudgetEnforcer } from "../budget-enforcer.ts";
import { makeCacheManager, type CacheLogEntry } from "../cache/cache-manager.ts";
import { errorMapper } from "../errors.ts";
import { makeAnalysisFacade } from "../facades/analysis-facade.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { LLMProvider, LLMRequest } from "../ports/llm-provider.ts";
import type { PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type { StageContext, StageServices } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError } from "../provider-error.ts";
import type { AgentSettings } from "./agent-settings.ts";
import { makeEvidenceAuditHandler } from "./evidence-auditor/evidence-audit.ts";
import {
  CLAIM_JUDGMENTS_PROMPT_VERSION,
  CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION,
} from "./evidence-auditor/prompts.ts";
import { makeAudienceResearchHandler } from "./pain-hunter/audience-research.ts";
import { makePainDiscoveryHandler } from "./pain-hunter/pain-discovery.ts";
import {
  AUDIENCE_SYSTEM_INSTRUCTION,
  DISCOVERY_SYSTEM_INSTRUCTION,
} from "./pain-hunter/prompts.ts";

// Feature: evidence-and-opportunities, task 18.3 (secret exposure and log leak tests)
// **Validates: Requirements 21.6, 22.9, 26.6, 28.10**
// Each handler runs on success and on two failures with unique marker strings planted in the
// prompt inputs, the retrieved content, the Agent_Output, and a provider credential. Everything a
// handler can emit (console output, cache log entries, thrown errors, mapped API errors, stored
// run records) is searched for those markers and for the constant prompts.

const PROMPT_MARKER = "MARKER-PROMPT-audience-5b2e91";
const CONTENT_MARKER = "MARKER-CONTENT-retrieved-77a0c4";
const OUTPUT_MARKER = "MARKER-OUTPUT-agent-3d8f12";
const KEY_MARKER = "MARKER-KEY-AIzaSyFakeKey-9e41ab";
const SQL_MARKER = "SELECT * FROM research_sessions";

const settings: AgentSettings = {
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
const scopeLimits = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
};

const pipelineSettings = {
  cache: {
    enabled: true,
    refreshEnabled: false,
    maxEntries: 100,
    aiTtlSeconds: 100,
    categoryTtlSeconds: {},
  },
  lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
} as unknown as PipelineSettings;

/** `console` is not in the core type environment; reach it through the global object. */
type ConsoleMethod = "log" | "info" | "warn" | "error" | "debug";
const CONSOLE_METHODS: readonly ConsoleMethod[] = ["log", "info", "warn", "error", "debug"];
const consoleObject = (
  globalThis as unknown as { console: Record<ConsoleMethod, (...args: unknown[]) => void> }
).console;

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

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
      extractedContent: input.extractedContent,
      contentHash: input.contentHash,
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

/** A provider that fails like an authenticated call that was refused, with the key in its cause. */
class KeyLeakingLLM implements LLMProvider {
  generate<T>(_request: LLMRequest<T>): Promise<never> {
    return Promise.reject(
      new ProviderError({
        code: "AUTHENTICATION_FAILED",
        provider: "gemini",
        operation: "generate",
        cause: new Error(`401 for key ${KEY_MARKER} while running ${SQL_MARKER}`),
      }),
    );
  }
}

interface Run {
  readonly stage: ResearchStage;
  readonly systemInstruction: string;
  readonly promptVersion: string;
  readonly benign: unknown;
  /** A response with an extra field carrying the Agent_Output marker. */
  readonly tampered: unknown;
  readonly build: (llm: LLMProvider, log: (entry: CacheLogEntry) => void) => Promise<Harness>;
}

interface Harness {
  readonly data: InMemoryEvidenceData;
  readonly execute: () => Promise<string>;
}

async function sha(text: string): Promise<string> {
  const runtime = globalThis as unknown as {
    crypto: { subtle: { digest(a: "SHA-256", d: Uint8Array): Promise<ArrayBuffer> } };
    TextEncoder: new () => { encode(text: string): Uint8Array };
  };
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function commonSetup(
  stage: ResearchStage,
  llm: LLMProvider,
  log: (entry: CacheLogEntry) => void,
) {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const checkpoints = new InMemoryCheckpointStore(data);
  const findings = new InMemoryFindingsStore(data);
  const evidence = new InMemoryEvidenceStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  runs.start(sessionId, stage);

  const clock = new FixedClock();
  const cacheManager = makeCacheManager({
    cache: new InMemoryCacheProvider(clock),
    clock,
    ids: new SequentialIdGenerator(),
    settings: pipelineSettings,
    sleep: (ms) => {
      clock.advanceMs(ms);
      return Promise.resolve();
    },
    log,
  });
  const counters = new InMemoryProgressCounter();
  counters.createSession(sessionId);
  const analyze = makeAnalysisFacade({
    provider: llm,
    cacheManager,
    budget: makeBudgetEnforcer(counters),
    progress: new InMemoryProgressReporter(),
    sessionId,
    model: "in-memory-model",
    scopeLimits,
  });

  const pool = new DataBackedPool(data, sessionId);
  const pageText = `${SOURCE_TEXTS.complaint} ${CONTENT_MARKER}`;
  const page = { ...adversarialContent, text: pageText, contentHash: await sha(pageText) };
  const canonical = canonicalizeUrl(page.url);
  if (!canonical.ok) throw new Error("fixture url");
  const search = new InMemorySearchProvider().setDefault([
    { ...adversarialSearchResult, snippet: `snippet ${CONTENT_MARKER}` },
  ]);
  const services = {
    search: {
      search: async (request: Parameters<InMemorySearchProvider["search"]>[0]) => {
        const results = await search.search(request);
        for (const result of results) {
          const found = canonicalizeUrl(result.url);
          if (!found.ok) continue;
          await pool.addSource(sessionId, {
            canonicalUrl: found.url,
            originalUrl: result.url,
            sourceType: result.sourceType,
            origin: "search",
            provider: "tavily",
            discoveredByStage: stage as PoolSource["discoveredByStage"],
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
      extract: async () => {
        await pool.attachContent(sessionId, canonical.url, {
          text: page.text,
          contentHash: page.contentHash,
          truncated: false,
        });
        return page;
      },
    },
    analyze,
    economicData: new InMemoryEconomicDataProvider().setDefault([]),
    researchPool: pool,
    concurrencyLimiter: { run: <T>(fn: () => Promise<T>) => fn() },
    progress: { reportCountersChanged: () => Promise.resolve() },
  } as unknown as StageServices;

  const context: StageContext = {
    sessionId,
    configuration: { audience: PROMPT_MARKER, region: "Mexico", languages: ["en"] },
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    services,
  };
  const ports = { checkpoints, findings, evidence, runs, clock: new FixedClock() };
  return { data, sessionId, pool, page, canonical: canonical.url, context, ports };
}

const runs: readonly Run[] = [
  {
    stage: "audience_research",
    systemInstruction: AUDIENCE_SYSTEM_INSTRUCTION,
    promptVersion: analysisFixtures.audience.promptVersion,
    benign: analysisFixtures.audience.valid,
    tampered: { ...analysisFixtures.audience.valid, injectedField: OUTPUT_MARKER },
    build: async (llm, log) => {
      const c = await commonSetup("audience_research", llm, log);
      const handler = makeAudienceResearchHandler(c.ports, settings);
      return { data: c.data, execute: () => handler.execute(c.context) };
    },
  },
  {
    stage: "pain_discovery",
    systemInstruction: DISCOVERY_SYSTEM_INSTRUCTION,
    promptVersion: analysisFixtures.discovery.promptVersion,
    benign: { schemaVersion: 1, insufficientEvidence: true, painPoints: [] },
    tampered: {
      schemaVersion: 1,
      insufficientEvidence: true,
      painPoints: [],
      injectedField: OUTPUT_MARKER,
    },
    build: async (llm, log) => {
      const c = await commonSetup("pain_discovery", llm, log);
      const handler = makePainDiscoveryHandler({ settings, ...c.ports });
      return { data: c.data, execute: () => handler.execute(c.context) };
    },
  },
  {
    stage: "evidence_audit",
    systemInstruction: CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION,
    promptVersion: CLAIM_JUDGMENTS_PROMPT_VERSION,
    benign: {
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "does_not_support" }],
    },
    tampered: {
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "entails" }],
      injectedField: OUTPUT_MARKER,
    },
    build: async (llm, log) => {
      const c = await commonSetup("evidence_audit", llm, log);
      const { source } = await c.pool.addSource(c.sessionId, {
        canonicalUrl: c.canonical,
        originalUrl: c.page.url,
        sourceType: "community",
        origin: "extraction",
        provider: "tavily",
        discoveredByStage: "pain_discovery",
        discoveryQuery: null,
        reusedFromCache: false,
        extractedContent: c.page.text,
        contentHash: c.page.contentHash,
        contentTruncated: false,
      });
      const evidenceIds = c.data.upsertEvidenceRows(c.sessionId, [
        {
          sourceId: source.id,
          excerpt: SOURCE_TEXTS.complaint.slice(0, 40),
          excerptOrigin: "extracted_content",
          evidenceClass: "direct",
        },
      ]);
      c.data.upsertClaimRows(c.sessionId, [
        {
          statement: "Clients pay invoices six weeks late.",
          claimType: "fact",
          minIndependentSources: 1,
          evidenceIds,
        },
      ]);
      const handler = makeEvidenceAuditHandler(c.ports, settings);
      return { data: c.data, execute: () => handler.execute(c.context) };
    },
  },
];

/** Every surface of a thrown value that a caller, a log line, or a response body could carry. */
function errorSurfaces(error: unknown): string[] {
  const surfaces = [String(error), stringify(error), stringify(errorMapper(error))];
  if (error instanceof Error) surfaces.push(error.name, error.message, error.stack ?? "");
  return surfaces;
}

function storedText(data: InMemoryEvidenceData): string {
  return stringify(
    Object.fromEntries(
      Object.entries(data.tables).map(([name, table]) => [
        name,
        [...(table as Map<string, unknown>).values()],
      ]),
    ),
  );
}

type Mode = "success" | "invalid_output" | "provider_failure";

/** Runs one stage and returns everything it emitted, plus the error it threw, if any. */
async function runCaptured(run: Run, mode: Mode) {
  const consoleLines: string[] = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(consoleObject, method).mockImplementation((...args: unknown[]) => {
      consoleLines.push(args.map(stringify).join(" "));
    });
  }
  const cacheLogs: CacheLogEntry[] = [];
  let llm: LLMProvider;
  const inMemory = new InMemoryLLMProvider();
  if (mode === "provider_failure") llm = new KeyLeakingLLM();
  else {
    inMemory.script(mode === "success" ? run.benign : run.tampered);
    llm = inMemory;
  }
  const harness = await run.build(llm, (entry) => cacheLogs.push(entry));
  let thrown: unknown = null;
  let result: string | null = null;
  try {
    result = await harness.execute();
  } catch (error) {
    thrown = error;
  }
  return { harness, consoleLines, cacheLogs, thrown, result, calls: inMemory.calls };
}

const FORBIDDEN = [PROMPT_MARKER, CONTENT_MARKER, OUTPUT_MARKER, KEY_MARKER, SQL_MARKER, "MARKER-"];

function expectNoLeak(label: string, surfaces: readonly string[], run: Run): void {
  const text = surfaces.join("\n");
  for (const forbidden of [...FORBIDDEN, run.systemInstruction]) {
    expect(text.includes(forbidden), `${label} must not contain ${forbidden.slice(0, 40)}`).toBe(
      false,
    );
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(runs)("secret and log leak checks for $stage", (run) => {
  const modes: readonly Mode[] = ["success", "invalid_output", "provider_failure"];

  it.each(modes)("emits no prompt, content, output, or key on %s", async (mode) => {
    const outcome = await runCaptured(run, mode);

    if (mode === "success") expect(outcome.thrown).toBeNull();
    // The planted markers did reach the model as untrusted input, so absence below is meaningful.
    if (mode === "success" && run.stage !== "evidence_audit") {
      const sent = stringify(outcome.calls.map((call) => call.request.untrustedContent));
      expect(sent).toContain(PROMPT_MARKER);
    }
    if (mode === "provider_failure") {
      expect(outcome.thrown).toBeInstanceOf(ProviderError);
      expect((outcome.thrown as ProviderError).code).toBe("AUTHENTICATION_FAILED");
    }

    expectNoLeak("console output", outcome.consoleLines, run);
    expectNoLeak("cache log entries", outcome.cacheLogs.map(stringify), run);
    if (outcome.thrown !== null) expectNoLeak("thrown error", errorSurfaces(outcome.thrown), run);
    expect(errorMapper(outcome.thrown).code).toMatch(/^[A-Z_]+$/);

    // Stored run records name the model and Prompt_Version, never the prompt, response, or key.
    const stored = storedText(outcome.harness.data);
    expect(stored).not.toContain(KEY_MARKER);
    expect(stored).not.toContain(OUTPUT_MARKER);
    // The configuration-only profile of a failed audience analysis carries the researcher's own
    // audience text (here the marker) and nothing else. Every other stage stores none of it.
    if (!(run.stage === "audience_research" && mode === "invalid_output")) {
      expect(stored).not.toContain(PROMPT_MARKER);
    }
    expect(stored).not.toContain(run.systemInstruction);
    expect(stringify([...outcome.harness.data.tables.runs.values()])).not.toContain(CONTENT_MARKER);
  });

  it("logs only identifiers and kinds in cache entries", async () => {
    const outcome = await runCaptured(run, "success");
    const allowed = new Set(["event", "operation", "kind", "cacheKey"]);
    for (const entry of outcome.cacheLogs) {
      for (const key of Object.keys(entry)) expect(allowed.has(key), key).toBe(true);
    }
  });
});

describe("agent secret leak: the thrown error carries no cause text on its serialized surfaces", () => {
  it("keeps the provider key inside `cause` only, which no serializer reads", async () => {
    const run = runs[0] as Run;
    const outcome = await runCaptured(run, "provider_failure");
    const error = outcome.thrown as ProviderError;
    for (const surface of errorSurfaces(error)) expect(surface).not.toContain(KEY_MARKER);
    // The raw API error text exists only on the non-enumerable cause, as a diagnostic.
    expect(Object.keys(error)).not.toContain("cause");
    expect(errorMapper(error)).toEqual({
      code: "INTERNAL_ERROR",
      message: "Something went wrong. Please try again.",
    });
  });
});
