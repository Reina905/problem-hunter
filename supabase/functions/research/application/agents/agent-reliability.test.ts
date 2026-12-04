import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "../budget-enforcer.ts";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  analysisFixtures,
  extractedContents,
  indicatorObservations,
  searchResults,
} from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import {
  InMemoryEvidenceData,
  type EvidenceDataOperationName,
} from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { makeHandlerRegistry } from "../handler-registry.ts";
import type { PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type { SearchResult } from "../ports/search-provider.ts";
import type { StageAbortSignal, StageServices } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError, type ProviderErrorCode } from "../provider-error.ts";
import { makeRunStageJob } from "../use-cases/run-stage-job.ts";
import { makeAgentHandlers } from "./agent-handlers.ts";
import type { AgentSettings } from "./agent-settings.ts";

declare function setTimeout(callback: () => void, ms: number): unknown;

// Feature: evidence-and-opportunities, reliability failure tests (task 18.2)
// Provider outages, invalid model output, store failures, interruption, and duplicate delivery,
// driven through the Stage_Runner so that retry, failure, and session status are all observed.
// Crash-and-resume, unit atomicity, and handler-level duplicate delivery are covered by the
// resume (12.3) and duplicate-delivery (12.5) tests; this file covers the failure classification.
// **Validates: Requirements 3.9, 3.10, 21.9, 21.10, 28.8**

const STAGES = RESEARCH_STAGES as readonly ResearchStage[];
const MAX_ATTEMPTS = 3;

const settings: AgentSettings = {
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

const scopeLimits = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
};

const jobSettings = {
  scopeLimits,
  job: {
    leaseSeconds: 60,
    workerBudgetMs: 50_000,
    maxAttempts: MAX_ATTEMPTS,
    retryBaseDelaySeconds: 10,
    retryMaxDelaySeconds: 100,
    workerBatchSize: 3,
    sessionStallTimeoutSeconds: 600,
    recoverySweepBatchSize: 50,
  },
};

const configuration = {
  audience: "Freelance designers",
  region: "Mexico",
  languages: ["en"],
} as const;

// ---------------------------------------------------------------------------
// World: the evidence tables and the scripted providers
// ---------------------------------------------------------------------------

const analysisByPromptVersion = new Map<string, unknown>(
  Object.values(analysisFixtures).map((fixture) => [fixture.promptVersion, fixture.valid]),
);
const extractedByUrl = new Map(Object.values(extractedContents).map((c) => [c.url, c]));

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

/** Points each evidence item at the request part that carries its excerpt. */
function retargetHandles(value: unknown, parts: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((entry) => retargetHandles(entry, parts));
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, retargetHandles(entry, parts)]),
  );
  if (typeof record.handle === "string" && typeof record.excerpt === "string") {
    for (const part of parts) {
      const label = /^\[(S\d+) (?:text|snippet)\] /.exec(part);
      if (label !== null && part.includes(record.excerpt)) copy.handle = label[1];
    }
  }
  return copy;
}

/** A failure scripted into the stage under test. */
type Fault =
  | { readonly type: "none" }
  | { readonly type: "provider"; readonly code: ProviderErrorCode; readonly retryAfter?: number }
  /** The analysis never answers; it only ends because the stage is aborted. */
  | { readonly type: "hang" }
  /** The session budget refuses the reservation of a search, extraction, or analysis. */
  | { readonly type: "budget"; readonly counter: "query" | "extraction" | "analysis" };

interface MutableSignal extends StageAbortSignal {
  aborted: boolean;
  abort(): void;
}

function makeSignal(): MutableSignal {
  const listeners = new Set<() => void>();
  const signal: MutableSignal = {
    aborted: false,
    addEventListener: (_type: "abort", listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: "abort", listener: () => void) => void listeners.delete(listener),
    abort() {
      signal.aborted = true;
      for (const listener of [...listeners]) listener();
    },
  } as MutableSignal;
  return signal;
}

function makeWorld(sessionId: string) {
  const injected: { before?: (operation: EvidenceDataOperationName) => void } = {};
  const data = new InMemoryEvidenceData({
    before: (operation) => injected.before?.(operation),
    after: () => {},
  });
  const id = data.createSession(sessionId);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const pool = new DataBackedPool(data, id);
  const deps = {
    settings,
    checkpoints,
    findings: new InMemoryFindingsStore(data),
    evidence: new InMemoryEvidenceStore(data),
    runs,
    clock: new FixedClock(),
  };
  /** Number of provider calls made so far, of every kind. */
  const calls = { count: 0 };
  let fault: Fault = { type: "none" };

  const servicesFor = (stage: ResearchStage): StageServices => {
    const call = () => void (calls.count += 1);
    const refuse = (counter: "query" | "extraction" | "analysis") => {
      if (fault.type === "budget" && fault.counter === counter) {
        throw new BudgetExceededError(
          counter === "query"
            ? "maxQueries"
            : counter === "extraction"
              ? "maxExtractions"
              : "maxAnalyses",
        );
      }
    };
    const trigger = () => {
      if (fault.type === "provider") {
        throw new ProviderError({
          code: fault.code,
          provider: "gemini",
          operation: "generate",
          ...(fault.retryAfter === undefined ? {} : { retryAfterSeconds: fault.retryAfter }),
        });
      }
    };
    return {
      search: {
        async search(request) {
          call();
          refuse("query");
          const results: readonly SearchResult[] =
            request.sourceType === "reviews" ? searchResults.reviews : searchResults.community;
          for (const result of results.slice(0, request.maxResults)) {
            const canonical = canonicalizeUrl(result.url);
            if (!canonical.ok) continue;
            await pool.addSource(id, {
              canonicalUrl: canonical.url,
              originalUrl: result.url,
              sourceType: result.sourceType,
              origin: "search",
              provider: "tavily",
              discoveredByStage: stage,
              discoveryQuery: request.query,
              reusedFromCache: false,
              extractedContent: null,
              contentHash: null,
              contentTruncated: false,
            });
          }
          return results.slice(0, request.maxResults);
        },
      },
      extraction: {
        async extract(request) {
          call();
          refuse("extraction");
          const content = extractedByUrl.get(request.url);
          if (content === undefined) {
            throw new ProviderError({
              code: "CONTENT_BLOCKED",
              provider: "tavily",
              operation: "extract",
            });
          }
          const canonical = canonicalizeUrl(request.url);
          if (canonical.ok) {
            await pool.attachContent(id, canonical.url, {
              text: content.text,
              contentHash: content.contentHash,
              truncated: content.truncated,
            });
          }
          return content;
        },
      },
      analyze: ((request, descriptor) => {
        call();
        if (fault.type === "hang") return new Promise<never>(() => {});
        refuse("analysis");
        trigger();
        const fixture = analysisByPromptVersion.get(descriptor.promptVersion);
        if (fixture === undefined) throw new Error(`no fixture for ${descriptor.promptVersion}`);
        const value = request.outputSchema.parse(
          retargetHandles(fixture, request.untrustedContent),
        );
        return Promise.resolve({ value, model: "test-model" });
      }) as StageServices["analyze"],
      economicData: {
        async getIndicator(request) {
          call();
          const rows = [...indicatorObservations.complete];
          for (const row of rows) {
            const canonical = canonicalizeUrl(row.sourceUrl);
            if (!canonical.ok) continue;
            await pool.addSource(id, {
              canonicalUrl: canonical.url,
              originalUrl: row.sourceUrl,
              sourceType: "official_statistics",
              origin: "economic_data",
              provider: "world_bank",
              discoveredByStage: stage,
              discoveryQuery: request.indicatorCode,
              reusedFromCache: false,
              extractedContent: null,
              contentHash: null,
              contentTruncated: false,
            });
          }
          return rows;
        },
      },
      researchPool: pool,
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    };
  };

  return {
    id,
    data,
    checkpoints,
    deps,
    injected,
    calls,
    servicesFor,
    setFault(next: Fault) {
      fault = next;
    },
  };
}
type World = ReturnType<typeof makeWorld>;

const IGNORED_KEYS = /(^id$|Id$|Ids$|^seq$|^left$|^right$|At$|^sessionId$)/;
function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !IGNORED_KEYS.test(key))
        .map(([key, entry]) => [key, strip(entry)]),
    );
  }
  return value;
}

/** Committed findings and checkpoints with generated ids removed; pool sources and run logs excluded. */
function committed(world: World): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, table] of Object.entries(world.data.tables)) {
    if (name === "runs" || name === "limitations" || name === "sources") continue;
    out[name] = [...(table as Map<string, unknown>).values()]
      .map((row) => JSON.stringify(strip(row)))
      .sort();
  }
  return out;
}

/** The stage's work item: a world whose earlier stages are complete, and a runner for the stage. */
async function prepare(stage: ResearchStage, attempt: number) {
  const harness = makeTestHarness();
  const session = await harness.seedSession({
    status: stage,
    configuration: { ...configuration, languages: [...configuration.languages] },
  });
  const world = makeWorld(session.id);
  const handlers = makeAgentHandlers(world.deps);
  for (const earlier of STAGES.slice(0, STAGES.indexOf(stage))) {
    const handler = handlers.find((h) => h.stage === earlier);
    world.deps.runs.start(world.id, earlier);
    const outcome = await handler?.execute({
      sessionId: world.id,
      configuration: { ...configuration, languages: [...configuration.languages] },
      scopeLimits,
      abortSignal: makeSignal(),
      attempt: 1,
      services: world.servicesFor(earlier),
    });
    expect(outcome).toBe("completed");
  }

  const jobs = new InMemoryJobRepository();
  jobs.seedJob({
    id: "job-1",
    researchSessionId: session.id,
    stage,
    messageId: "7",
    state: "queued",
    attempts: attempt - 1,
    maxAttempts: MAX_ATTEMPTS,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
  });

  const signal = makeSignal();
  const run = makeRunStageJob({
    sessionRepo: harness.repo,
    jobs,
    agentRuns: new InMemoryAgentRunRepository(),
    handlers: makeHandlerRegistry(makeAgentHandlers(world.deps)),
    servicesFactory: (_sessionId, requested) => world.servicesFor(requested),
    advance: harness.advanceResearchSession,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings: jobSettings,
  });

  /** Claims the job and runs one delivery of it. */
  const deliver = async (leaseOwner = "worker-a") => {
    const claim = await jobs.claimJob({
      sessionId: session.id,
      stage,
      leaseOwner,
      leaseSeconds: 60,
      maxAttempts: MAX_ATTEMPTS,
      now: harness.clock.now(),
    });
    if (!claim.applied) throw new Error("claim not applied");
    return run({
      jobId: "job-1",
      sessionId: session.id,
      stage,
      messageId: "7",
      leaseOwner,
      attempt: claim.job.attempts,
      abortSignal: signal,
    });
  };

  const status = async () => (await harness.repo.findById(session.id))?.status;
  const failureCode = async () => (await harness.repo.findById(session.id))?.failure?.code;
  return { harness, world, jobs, signal, deliver, status, failureCode, sessionId: session.id };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

/** What a stage that did not complete must leave behind. */
function expectStageNotCommitted(p: Prepared, stage: ResearchStage, before: unknown) {
  expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(false);
  expect(committed(p.world)).toEqual(before);
}

// ---------------------------------------------------------------------------
// Provider unavailable, rate limited, or timing out at each stage
// ---------------------------------------------------------------------------

const TRANSIENT: readonly {
  readonly code: ProviderErrorCode;
  readonly failure: "provider_error" | "timeout";
}[] = [
  { code: "UNAVAILABLE", failure: "provider_error" },
  { code: "RATE_LIMITED", failure: "provider_error" },
  { code: "TIMEOUT", failure: "timeout" },
  { code: "NETWORK_ERROR", failure: "provider_error" },
];

describe("a transient provider failure at each stage", () => {
  // Most stages finish with what they have on the last attempt. Two still fail: the audit, so a
  // broken audit is never reported as a clean one, and Pain Discovery when it found nothing, so
  // a provider outage is never reported as a completed research with no findings.
  const FAILS_ON_LAST_ATTEMPT: readonly ResearchStage[] = ["evidence_audit", "pain_discovery"];
  const cases = STAGES.filter((stage) => FAILS_ON_LAST_ATTEMPT.includes(stage)).flatMap((stage) =>
    TRANSIENT.map((t) => [stage, t] as const),
  );

  it.each(cases)(
    "%s / %j: retries without completing, then fails the session",
    async (stage, t) => {
      const p = await prepare(stage, 1);
      const before = committed(p.world);
      p.world.setFault({ type: "provider", code: t.code });

      expect(await p.deliver()).toBe("retried");
      expect(await p.status()).toBe(stage);
      expect((await p.jobs.findById("job-1"))?.state).toBe("queued");
      expectStageNotCommitted(p, stage, before);

      // The last attempt is bounded: the failure is final and the session fails, never completes.
      const last = await prepare(stage, MAX_ATTEMPTS);
      const lastBefore = committed(last.world);
      last.world.setFault({ type: "provider", code: t.code });
      expect(await last.deliver()).toBe("failed");
      expect(await last.status()).toBe("failed");
      expect(await last.failureCode()).toBe(t.failure);
      expect((await last.jobs.findById("job-1"))?.state).toBe("failed");
      expectStageNotCommitted(last, stage, lastBefore);
    },
  );

  it.each(
    STAGES.filter((stage) => !FAILS_ON_LAST_ATTEMPT.includes(stage)).flatMap((stage) =>
      TRANSIENT.map((t) => [stage, t] as const),
    ),
  )("%s / %j: retries, then completes truncated on the last attempt", async (stage, t) => {
    const first = await prepare(stage, 1);
    first.world.setFault({ type: "provider", code: t.code });
    expect(await first.deliver()).toBe("retried");
    expect(await first.status()).toBe(stage);
    const last = await prepare(stage, MAX_ATTEMPTS);
    last.world.setFault({ type: "provider", code: t.code });
    expect(await last.deliver()).toBe("executed");
    // The stage ended without an error and the session moved on. A stage that had nothing to
    // save has no checkpoint row, so completion is shown by the session advancing and by the
    // limitation that tells the owner the findings are partial.
    expect(await last.status()).not.toBe("failed");
    expect(await last.status()).not.toBe(stage);
    const codes = [...last.world.data.tables.limitations.values()]
      .filter((row) => row.stage === stage)
      .map((row) => row.code);
    expect(codes).toContain("stage_truncated");
  });
  it("recovers on the next delivery once the provider answers, with the session still at the stage", async () => {
    const stage: ResearchStage = "pain_discovery";
    const p = await prepare(stage, 1);
    p.world.setFault({ type: "provider", code: "UNAVAILABLE" });
    expect(await p.deliver()).toBe("retried");
    expect(await p.status()).toBe(stage);

    p.world.setFault({ type: "none" });
    p.jobs.updateJob("job-1", { state: "queued", leaseOwner: null, leaseExpiresAt: null });
    expect(await p.deliver("worker-b")).toBe("executed");
    expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(true);
    expect(p.world.data.tables.painPoints.size).toBeGreaterThan(0);
    expect(await p.status()).toBe("pain_validation");
  });

  it("delays a rate-limited retry by at least the provider hint, up to the maximum", async () => {
    const p = await prepare("market_research", 1);
    p.world.setFault({ type: "provider", code: "RATE_LIMITED", retryAfter: 45 });
    expect(await p.deliver()).toBe("retried");
    const delay = p.jobs.requeues[0]?.delaySeconds ?? 0;
    expect(delay).toBeGreaterThanOrEqual(45);
    expect(delay).toBeLessThanOrEqual(jobSettings.job.retryMaxDelaySeconds);
  });
});

describe("a refused session budget at each stage", () => {
  // The incident this guards: Market Research was refused an extraction on its last attempt and
  // the whole research failed with `limit_exceeded`, although seven stages had finished.
  const FAULTS = ["query", "extraction", "analysis"] as const;
  // The audit judges claims with the model: a refusal leaves them unverified, never failed.
  const cases = STAGES.flatMap((stage) => FAULTS.map((counter) => [stage, counter] as const));
  it.each(cases)("%s / %s budget refused: the research never fails", async (stage, counter) => {
    for (const attempt of [1, MAX_ATTEMPTS]) {
      const p = await prepare(stage, attempt);
      p.world.setFault({ type: "budget", counter });
      const outcome = await p.deliver();
      expect(["executed", "continued", "retried"], `attempt ${attempt}`).toContain(outcome);
      expect(await p.status(), `attempt ${attempt}`).not.toBe("failed");
    }
  });
});
describe("a permanent provider failure at each stage", () => {
  const PERMANENT: readonly ProviderErrorCode[] = ["AUTHENTICATION_FAILED", "QUOTA_EXCEEDED"];
  const cases = STAGES.flatMap((stage) => PERMANENT.map((code) => [stage, code] as const));

  it.each(cases)("%s / %s: fails on the first attempt and never completes", async (stage, code) => {
    const p = await prepare(stage, 1);
    const before = committed(p.world);
    p.world.setFault({ type: "provider", code });

    expect(await p.deliver()).toBe("failed");
    expect(await p.status()).toBe("failed");
    expect(await p.failureCode()).toBe("provider_error");
    expect(p.jobs.requeues).toHaveLength(0);
    expectStageNotCommitted(p, stage, before);
  });
});

// ---------------------------------------------------------------------------
// Invalid AI response
// ---------------------------------------------------------------------------

describe("an invalid AI response at each stage", () => {
  // Every stage except the evidence audit drops a malformed answer and continues: the audience
  // research falls back to a profile built from the configuration, the others lose one unit.
  const DEGRADING: readonly ResearchStage[] = [
    "audience_research",
    "pain_discovery",
    "pain_validation",
    "market_research",
    "market_gap_analysis",
    "opportunity_generation",
    "opportunity_evaluation",
  ];
  it.each(STAGES.filter((stage) => !DEGRADING.includes(stage)).map((stage) => [stage] as const))(
    "%s: fails with invalid_output, persists nothing, and is not retried",
    async (stage) => {
      const p = await prepare(stage, 1);
      const before = committed(p.world);
      p.world.setFault({ type: "provider", code: "INVALID_OUTPUT" });

      expect(await p.deliver()).toBe("failed");
      expect(await p.status()).toBe("failed");
      expect(await p.failureCode()).toBe("invalid_output");
      expect(p.jobs.requeues).toHaveLength(0);
      expectStageNotCommitted(p, stage, before);
    },
  );

  it.each(DEGRADING.map((stage) => [stage] as const))(
    "%s: completes without the malformed answer and is not retried",
    async (stage) => {
      const p = await prepare(stage, 1);
      p.world.setFault({ type: "provider", code: "INVALID_OUTPUT" });
      expect(await p.deliver()).toBe("executed");
      expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(true);
      expect(await p.status()).not.toBe("failed");
      expect(p.jobs.requeues).toHaveLength(0);
    },
  );
  it("treats an unparseable provider response as a failure that is not retried", async () => {
    const p = await prepare("pain_discovery", 1);
    p.world.setFault({ type: "provider", code: "INVALID_RESPONSE" });
    expect(await p.deliver()).toBe("failed");
    expect(await p.status()).toBe("failed");
  });
});

// ---------------------------------------------------------------------------
// Interrupted execution through the abort signal
// ---------------------------------------------------------------------------

describe("interrupted execution through the abort signal", () => {
  it.each(STAGES.map((stage) => [stage] as const))(
    "%s: a signal already fired starts no provider call and writes nothing",
    async (stage) => {
      const p = await prepare(stage, 1);
      const before = committed(p.world);
      const callsBefore = p.world.calls.count;
      p.signal.abort();

      expect(await p.deliver()).toBe("retried");
      expect(p.world.calls.count).toBe(callsBefore);
      expect(await p.status()).toBe(stage);
      expectStageNotCommitted(p, stage, before);
    },
  );

  it.each(STAGES.map((stage) => [stage] as const))(
    "%s: an abort while the model is answering leaves no partial unit and no completion",
    async (stage) => {
      const p = await prepare(stage, 1);
      const before = committed(p.world);
      p.world.setFault({ type: "hang" });

      const delivery = p.deliver();
      // Let the stage reach its first analysis before the worker budget is spent.
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      p.signal.abort();

      expect(await delivery).toBe("retried");
      expect(await p.status()).toBe(stage);
      expectStageNotCommitted(p, stage, before);
    },
  );

  it("fails the session, not completes it, when every attempt is interrupted", async () => {
    const p = await prepare("evidence_audit", MAX_ATTEMPTS);
    p.signal.abort();
    expect(await p.deliver()).toBe("failed");
    expect(await p.status()).toBe("failed");
    expect(await p.failureCode()).toBe("timeout");
  });
});

// ---------------------------------------------------------------------------
// Store failure
// ---------------------------------------------------------------------------

const UNIT_WRITE = /^(persist|applyAuditBatch)/;

describe("a store failure while persisting at each stage", () => {
  it.each(STAGES.map((stage) => [stage] as const))(
    "%s: the failed write leaves earlier data intact, retries, and completes once the store recovers",
    async (stage) => {
      const p = await prepare(stage, 1);
      const before = committed(p.world);
      p.world.injected.before = (operation) => {
        if (UNIT_WRITE.test(operation)) throw new Error("injected store failure");
      };

      expect(await p.deliver()).toBe("retried");
      expect(await p.status()).toBe(stage);
      expectStageNotCommitted(p, stage, before);

      p.world.injected.before = undefined;
      p.jobs.updateJob("job-1", { state: "queued", leaseOwner: null, leaseExpiresAt: null });
      expect(await p.deliver("worker-b")).toBe("executed");
      expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(true);
      expect(await p.status()).not.toBe("failed");
    },
  );

  it("fails the session with internal_error, never completed, when the store stays down", async () => {
    const stage: ResearchStage = "opportunity_generation";
    const p = await prepare(stage, MAX_ATTEMPTS);
    const before = committed(p.world);
    p.world.injected.before = (operation) => {
      if (UNIT_WRITE.test(operation)) throw new Error("injected store failure");
    };

    expect(await p.deliver()).toBe("failed");
    expect(await p.status()).toBe("failed");
    expect(await p.failureCode()).toBe("internal_error");
    expectStageNotCommitted(p, stage, before);
  });

  it("does not report completion when only the completion mark fails to persist", async () => {
    const stage: ResearchStage = "pain_discovery";
    const p = await prepare(stage, 1);
    p.world.injected.before = (operation) => {
      if (operation === "markCheckpointComplete") throw new Error("injected store failure");
    };

    expect(await p.deliver()).toBe("retried");
    expect(await p.status()).toBe(stage);
    expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Duplicate delivery at the job level
// ---------------------------------------------------------------------------

describe("duplicate delivery of a finished stage job", () => {
  it.each(STAGES.map((stage) => [stage] as const))(
    "%s: a second delivery makes no provider call and changes nothing",
    async (stage) => {
      const p = await prepare(stage, 1);
      expect(await p.deliver()).toBe("executed");
      const afterFirst = committed(p.world);
      const statusAfterFirst = await p.status();
      const callsAfterFirst = p.world.calls.count;

      // The second delivery reuses the job, as a redelivered queue message would.
      p.jobs.updateJob("job-1", { state: "queued", leaseOwner: null, leaseExpiresAt: null });
      expect(await p.deliver("worker-b")).toBe("skipped");
      expect(p.world.calls.count).toBe(callsAfterFirst);
      expect(committed(p.world)).toEqual(afterFirst);
      expect(await p.status()).toBe(statusAfterFirst);
    },
  );

  it("never reaches completed through a failed stage followed by a redelivery", async () => {
    const stage: ResearchStage = "evidence_audit";
    const p = await prepare(stage, MAX_ATTEMPTS);
    p.world.setFault({ type: "provider", code: "UNAVAILABLE" });
    expect(await p.deliver()).toBe("failed");

    p.world.setFault({ type: "none" });
    // A failed job is terminal: the redelivery cannot claim it, so no stage runs again.
    const claim = await p.jobs.claimJob({
      sessionId: p.sessionId,
      stage,
      leaseOwner: "worker-b",
      leaseSeconds: 60,
      maxAttempts: MAX_ATTEMPTS,
      now: p.harness.clock.now(),
    });
    expect(claim.applied).toBe(false);
    expect(await p.status()).toBe("failed");
    expect(p.world.checkpoints.isComplete(p.world.id, stage)).toBe(false);
  });
});
