import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { SessionStatus } from "@problem-hunter/contracts";
import { makeAnalysisFacade } from "./application/facades/analysis-facade.ts";
import { makeEconomicDataFacade } from "./application/facades/economic-data-facade.ts";
import { makeSearchFacade } from "./application/facades/search-facade.ts";
import { makeBudgetEnforcer } from "./application/budget-enforcer.ts";
import { defaultSearchCategory } from "./application/cache/cache-category.ts";
import {
  CacheWaitTimeoutError,
  makeCacheManager,
  type CacheLogEntry,
} from "./application/cache/cache-manager.ts";
import type { PipelineSettings } from "./application/pipeline-settings.ts";
import type { HandlerRegistry } from "./application/handler-registry.ts";
import type { PoolSource } from "./application/ports/research-pool.ts";
import type { StageAbortSignal, StageHandler } from "./application/ports/stage-handler.ts";
import type { ResearchStage } from "./application/ports/stage-scheduler.ts";
import type { ProviderErrorCode } from "./application/provider-error.ts";
import { ApplicationError } from "./application/errors.ts";
import { makeAdvanceResearchSession } from "./application/use-cases/advance-research-session.ts";
import { makeCreateResearchSession } from "./application/use-cases/create-research-session.ts";
import { makeRunRecoverySweep } from "./application/use-cases/run-recovery-sweep.ts";
import {
  makeRunStageJob,
  type RunStageJobInput,
  type RunStageJobResult,
  type StageRunLogEntry,
} from "./application/use-cases/run-stage-job.ts";
import { QueueStageScheduler } from "./infra/queue-stage-scheduler.ts";
import type { RpcClient } from "./infra/supabase-client.ts";
import { InMemoryAgentRunRepository } from "./testing/in-memory-agent-run-repository.ts";
import {
  type CacheFailureHooks,
  type CacheOperationName,
  InMemoryCacheProvider,
} from "./testing/in-memory-cache-provider.ts";
import { InMemoryEconomicDataProvider } from "./testing/in-memory-economic-data-provider.ts";
import {
  InMemoryJobRepository,
  type JobRepositoryFailureHooks,
  type JobRepositoryOperationName,
} from "./testing/in-memory-job-repository.ts";
import { InMemoryLLMProvider } from "./testing/in-memory-llm-provider.ts";
import { InMemoryProgressCounter } from "./testing/in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "./testing/in-memory-progress-reporter.ts";
import {
  InMemoryResearchPool,
  type ResearchPoolFailureHooks,
  type ResearchPoolOperationName,
} from "./testing/in-memory-research-pool.ts";
import { InMemorySearchProvider } from "./testing/in-memory-search-provider.ts";
import { InMemoryStageQueueGateway } from "./testing/in-memory-stage-queue-gateway.ts";
import type { RepositoryOperationName } from "./testing/in-memory-research-session-repository.ts";
import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "./testing/test-harness.ts";
import {
  makeNoopHandler,
  makePartialPersistenceHandler,
  makeSlowHandler,
} from "./testing/test-stage-handlers.ts";

// Feature: research-pipeline, task 15.3 (reliability failure tests)
// **Validates: Requirements 6.6, 15.17, 22.9, 23.4, 23.7**
// Every test runs over the Spec 03 In_Memory_Provider_Doubles and the Spec 04 doubles.
// No network, no real adapter. Failures are injected through the doubles' own hooks.

const WORKER = "worker-a";
const STAGE: ResearchStage = "pain_discovery";
const MAX_ATTEMPTS = 3;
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
const SCOPE_LIMITS = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
} as const;
const LOCK_TTL_SECONDS = 30;

const PIPELINE_SETTINGS = {
  cache: {
    enabled: true,
    refreshEnabled: false,
    maxEntries: 100,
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
  lock: { ttlSeconds: LOCK_TTL_SECONDS, waitTimeoutMs: 1000, pollIntervalMs: 100 },
} as unknown as PipelineSettings;

const SEARCH_REQUEST = {
  query: "late client payments",
  sourceType: "community",
  searchDepth: "basic",
  maxResults: 10,
} as const;
const INDICATOR_REQUEST = {
  indicatorCode: "NY.GDP.PCAP.CD",
  codes: ["CL"] as string[],
  startYear: 2020,
  endYear: 2022,
} as const;
const OUTPUT_SCHEMA = z.object({ summary: z.string() });
const LLM_REQUEST = {
  systemInstruction: "Summarize the supplied pain points.",
  untrustedContent: ["posted text"],
  outputSchema: OUTPUT_SCHEMA,
};
const DESCRIPTOR = {
  agentType: "pain_hunter",
  promptVersion: "p1",
  outputSchemaVersion: "o1",
} as const;

function searchResult(url: string) {
  return {
    url,
    host: "example.com",
    title: "t",
    snippet: "s",
    sourceType: "community",
    provider: "tavily",
    retrievedAt: "2025-01-01T00:00:00.000Z",
  };
}

function observation() {
  return {
    indicatorCode: "NY.GDP.PCAP.CD",
    indicatorName: "GDP per capita",
    code: "CL",
    name: "Chile",
    year: 2021,
    value: 16000,
    sourceType: "official_statistics",
    sourceUrl: "https://data.worldbank.org/indicator/NY.GDP.PCAP.CD?locations=CL",
    retrievedAt: "2025-01-01T00:00:00.000Z",
  };
}

function committedSource(url = "https://example.com/committed"): Omit<PoolSource, "id"> {
  return {
    canonicalUrl: url,
    originalUrl: url,
    sourceType: "community",
    origin: "search",
    provider: "tavily",
    discoveredByStage: "audience_research",
    discoveryQuery: "committed before the failure",
    reusedFromCache: false,
    extractedContent: null,
    contentHash: null,
    contentTruncated: false,
  };
}

/** Hooks whose failure is armed per operation; `before` fails ahead of the write, `after` behind it. */
function armable<Op extends string>() {
  const armed = new Map<Op, "before" | "after">();
  const boom = (): never => {
    throw new Error("SECRET-injected-storage-failure");
  };
  return {
    arm(op: Op, phase: "before" | "after" = "before") {
      armed.set(op, phase);
    },
    disarm() {
      armed.clear();
    },
    hooks: {
      before(op: Op) {
        if (armed.get(op) === "before") boom();
      },
      after(op: Op) {
        if (armed.get(op) === "after") boom();
      },
    },
  };
}

interface WorldOptions {
  readonly sessionStatus?: SessionStatus;
  readonly stage?: ResearchStage;
  /** Attempt number of the claim (1-based). */
  readonly attempt?: number;
}

/** One session, one claimed job, and every double a stage handler can reach through Facades. */
async function makeWorld(options: WorldOptions = {}) {
  const stage = options.stage ?? STAGE;
  const sessionHooks = armable<RepositoryOperationName>();
  const jobHooks = armable<JobRepositoryOperationName>();
  const poolHooks = armable<ResearchPoolOperationName>();
  const cacheHooks = armable<CacheOperationName>();

  const harness = makeTestHarness({ hooks: sessionHooks.hooks });
  const session = await harness.seedSession({ status: options.sessionStatus ?? stage });
  const jobs = new InMemoryJobRepository(jobHooks.hooks as JobRepositoryFailureHooks);
  const agentRuns = new InMemoryAgentRunRepository();
  const queue = new InMemoryStageQueueGateway(harness.clock);
  const pool = new InMemoryResearchPool(poolHooks.hooks as ResearchPoolFailureHooks);
  pool.createSession(session.id);
  const counters = new InMemoryProgressCounter();
  counters.createSession(session.id);
  const progress = new InMemoryProgressReporter();
  const cache = new InMemoryCacheProvider(harness.clock, cacheHooks.hooks as CacheFailureHooks);
  const cacheLogs: CacheLogEntry[] = [];
  const cacheManager = makeCacheManager({
    cache,
    clock: harness.clock,
    ids: harness.ids,
    settings: PIPELINE_SETTINGS,
    sleep: (ms) => {
      harness.clock.advanceMs(ms);
      return Promise.resolve();
    },
    log: (entry) => cacheLogs.push(entry),
  });

  const searchProvider = new InMemorySearchProvider();
  const economicProvider = new InMemoryEconomicDataProvider();
  const llmProvider = new InMemoryLLMProvider();
  const budget = makeBudgetEnforcer(counters);
  const search = makeSearchFacade({
    provider: searchProvider,
    cacheManager,
    budget,
    pool,
    progress,
    sessionId: session.id,
    region: "CL",
    languages: ["es"],
    scopeLimits: SCOPE_LIMITS,
    providerConfigVersion: "v1",
    stage,
  });
  const economic = makeEconomicDataFacade({
    provider: economicProvider,
    cacheManager,
    pool,
    progress,
    sessionId: session.id,
    scopeLimits: SCOPE_LIMITS,
    providerConfigVersion: "v1",
    stage,
  });
  const analyze = makeAnalysisFacade({
    provider: llmProvider,
    cacheManager,
    budget,
    progress,
    sessionId: session.id,
    scopeLimits: SCOPE_LIMITS,
    model: "in-memory-model",
  });

  jobs.seedJob({
    id: "job-1",
    researchSessionId: session.id,
    stage,
    messageId: "7",
    state: "queued",
    attempts: (options.attempt ?? 1) - 1,
    maxAttempts: MAX_ATTEMPTS,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
  });
  jobs.seedSession({ id: session.id, status: session.status, updatedAt: session.updatedAt });
  const claim = await jobs.claimJob({
    sessionId: session.id,
    stage,
    leaseOwner: WORKER,
    leaseSeconds: JOB_SETTINGS.leaseSeconds,
    maxAttempts: MAX_ATTEMPTS,
    now: harness.clock.now(),
  });
  if (!claim.applied) throw new Error("makeWorld: claim not applied");

  // Committed before the failing attempt; every failure test checks it is still there.
  await pool.addSource(session.id, committedSource(), SCOPE_LIMITS.maxSources);

  const logs: StageRunLogEntry[] = [];
  const abort = makeAbortSignal();
  const input: RunStageJobInput = {
    jobId: "job-1",
    sessionId: session.id,
    stage,
    messageId: "7",
    leaseOwner: WORKER,
    attempt: claim.job.attempts,
    abortSignal: abort.signal,
  };

  function makeRunner(advance = harness.advanceResearchSession, handler?: StageHandler | null) {
    const registry: HandlerRegistry = {
      get: (requested) =>
        handler === undefined || handler === null
          ? null
          : requested === handler.stage
            ? handler
            : null,
    };
    return makeRunStageJob({
      sessionRepo: harness.repo,
      jobs,
      agentRuns,
      handlers: registry,
      servicesFactory: () => ({}) as never,
      advance,
      fail: harness.failResearchSession,
      clock: harness.clock,
      settings: { job: JOB_SETTINGS, scopeLimits: SCOPE_LIMITS },
      log: (entry) => logs.push(entry),
    });
  }

  /** Runs `handler` for the claimed job through the real Stage_Runner. */
  async function run(
    handler: StageHandler,
    advance = harness.advanceResearchSession,
  ): Promise<RunStageJobResult> {
    return makeRunner(advance, handler)(input);
  }

  /** A handler whose body is `body`; it succeeds when `body` resolves. */
  function handlerOf(body: () => Promise<unknown>): StageHandler {
    return {
      stage,
      agentType: "pain_hunter",
      execute: async () => {
        await body();
        return "completed";
      },
    };
  }

  async function sources() {
    return pool.listSources(session.id);
  }

  return {
    stage,
    harness,
    session,
    jobs,
    agentRuns,
    queue,
    pool,
    cache,
    cacheManager,
    cacheLogs,
    searchProvider,
    economicProvider,
    llmProvider,
    search,
    economic,
    analyze,
    counters,
    sessionHooks,
    jobHooks,
    poolHooks,
    cacheHooks,
    abort,
    input,
    logs,
    run,
    makeRunner,
    handlerOf,
    sources,
    statusOf: async () => (await harness.repo.findById(session.id))?.status,
  };
}

type World = Awaited<ReturnType<typeof makeWorld>>;

function makeAbortSignal() {
  let aborted = false;
  const listeners = new Set<() => void>();
  const signal: StageAbortSignal = {
    get aborted() {
      return aborted;
    },
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return {
    signal,
    abort() {
      aborted = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** The data committed before the failure is still exactly what it was. */
async function expectCommittedIntact(w: World, expectedStatus: SessionStatus = w.stage) {
  const sources = await w.sources();
  expect(sources).toHaveLength(1);
  expect(sources[0]).toMatchObject({ canonicalUrl: "https://example.com/committed" });
  expect(await w.statusOf()).toBe(expectedStatus);
}

describe("provider unavailable or rate limited: retried with the computed delay", () => {
  type Call = (w: World) => Promise<unknown>;
  const providers: readonly {
    name: string;
    inject: (w: World, c: ProviderErrorCode, s?: number) => void;
    call: Call;
  }[] = [
    {
      name: "Tavily search",
      inject: (w, code, retryAfterSeconds) =>
        void w.searchProvider.failWith(
          code,
          retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
        ),
      call: (w) => w.search.search(SEARCH_REQUEST),
    },
    {
      name: "World Bank",
      inject: (w, code, retryAfterSeconds) =>
        void w.economicProvider.failWith(
          code,
          retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
        ),
      call: (w) => w.economic.getIndicator(INDICATOR_REQUEST),
    },
    {
      name: "Gemini",
      inject: (w, code, retryAfterSeconds) =>
        void w.llmProvider.failNext(
          code,
          retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
        ),
      call: (w) => w.analyze(LLM_REQUEST, DESCRIPTOR),
    },
  ];

  describe.each(providers)("$name", ({ inject, call }) => {
    it.each([
      ["UNAVAILABLE", undefined, 10, "STAGE_PROVIDER_ERROR"],
      ["NETWORK_ERROR", undefined, 10, "STAGE_PROVIDER_ERROR"],
      ["TIMEOUT", undefined, 10, "STAGE_TIMEOUT"],
      ["RATE_LIMITED", undefined, 10, "STAGE_PROVIDER_ERROR"],
      // A Retry-After hint raises the backoff, up to the configured maximum.
      ["RATE_LIMITED", 45, 45, "STAGE_PROVIDER_ERROR"],
      ["RATE_LIMITED", 5000, 100, "STAGE_PROVIDER_ERROR"],
    ] as const)(
      "%s (retry-after %s) re-queues with delay %s",
      async (code, hint, delay, errorCode) => {
        const w = await makeWorld();
        inject(w, code, hint);

        expect(await w.run(w.handlerOf(() => call(w)))).toBe("retried");

        expect(w.jobs.requeues).toEqual([{ jobId: "job-1", messageId: "7", delaySeconds: delay }]);
        expect(await w.jobs.findById("job-1")).toMatchObject({
          state: "queued",
          leaseOwner: null,
          errorCode,
        });
        expect(w.agentRuns.rows).toMatchObject([{ status: "failed", errorCode }]);
        await expectCommittedIntact(w);
      },
    );

    it("doubles the delay on the second attempt and does not cache the failure", async () => {
      const w = await makeWorld({ attempt: 2 });
      inject(w, "UNAVAILABLE");
      expect(await w.run(w.handlerOf(() => call(w)))).toBe("retried");
      expect(w.jobs.requeues[0]?.delaySeconds).toBe(20);
      await expectCommittedIntact(w);
      // The provider recovers: the next attempt performs a real call, not a cached failure.
      w.searchProvider.clearFailure().setDefault([searchResult("https://example.com/a")]);
      w.economicProvider.clearFailure().setDefault([observation()]);
      w.llmProvider.script({ summary: "ok" });
      await expect(call(w)).resolves.toBeDefined();
    });

    it("fails the job and the session once attempts are exhausted", async () => {
      const w = await makeWorld({ attempt: MAX_ATTEMPTS });
      inject(w, "UNAVAILABLE");

      expect(await w.run(w.handlerOf(() => call(w)))).toBe("failed");

      expect(await w.jobs.findById("job-1")).toMatchObject({
        state: "failed",
        failureCode: "provider_error",
      });
      const failed = await w.harness.repo.findById(w.session.id);
      expect(failed?.status).toBe("failed");
      expect(failed?.failure).toEqual({ code: "provider_error", failedAtStatus: w.stage });
      expect(w.jobs.requeues).toEqual([]);
      expect(await w.sources()).toHaveLength(1);
    });
  });
});

describe("non-retryable provider failure fails the session", () => {
  const cases: readonly [string, ProviderErrorCode, string, string][] = [
    ["authentication rejected", "AUTHENTICATION_FAILED", "provider_error", "STAGE_PROVIDER_ERROR"],
    ["quota exhausted", "QUOTA_EXCEEDED", "provider_error", "STAGE_PROVIDER_ERROR"],
    ["oversized response", "RESPONSE_TOO_LARGE", "provider_error", "STAGE_PROVIDER_ERROR"],
    ["malformed response", "INVALID_RESPONSE", "provider_error", "STAGE_PROVIDER_ERROR"],
    ["blocked content", "CONTENT_BLOCKED", "provider_error", "STAGE_PROVIDER_ERROR"],
    ["invalid AI output", "INVALID_OUTPUT", "invalid_output", "STAGE_INVALID_OUTPUT"],
  ];

  it.each(cases)(
    "%s on the first attempt fails at once, with no retry",
    async (_n, code, failure, errorCode) => {
      const w = await makeWorld();
      w.searchProvider.failWith(code);

      expect(await w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).toBe("failed");

      expect(w.jobs.requeues).toEqual([]);
      expect(await w.jobs.findById("job-1")).toMatchObject({
        state: "failed",
        failureCode: failure,
      });
      expect(w.agentRuns.rows).toMatchObject([{ status: "failed", errorCode }]);
      const stored = await w.harness.repo.findById(w.session.id);
      expect(stored?.failure).toEqual({ code: failure, failedAtStatus: w.stage });
      expect(await w.sources()).toHaveLength(1);
    },
  );

  it("a malformed Tavily payload is rejected, pools nothing, and is not cached", async () => {
    const w = await makeWorld();
    w.searchProvider.enqueue([{ url: 42 }]);
    expect(await w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).toBe("failed");
    expect(await w.sources()).toHaveLength(1);
    expect(w.cacheLogs.filter((entry) => entry.operation === "set")).toEqual([]);
  });

  it("an invalid Gemini response (wrong type, missing field, empty) fails closed and is never cached", async () => {
    for (const bad of [{ summary: 7 }, {}, null, ""]) {
      const w = await makeWorld();
      w.llmProvider.script(bad);
      expect(await w.run(w.handlerOf(() => w.analyze(LLM_REQUEST, DESCRIPTOR)))).toBe("failed");
      expect(await w.jobs.findById("job-1")).toMatchObject({ failureCode: "invalid_output" });
      // The scripted bad output was consumed and nothing was stored: a second run calls the provider again.
      w.llmProvider.script({ summary: "valid" });
      await expect(w.analyze(LLM_REQUEST, DESCRIPTOR)).resolves.toMatchObject({
        value: { summary: "valid" },
      });
      expect(w.llmProvider.calls).toHaveLength(2);
    }
  });

  it("a valid Gemini response is cached once and reused without a second provider call", async () => {
    const w = await makeWorld();
    w.llmProvider.script({ summary: "valid" });
    await w.analyze(LLM_REQUEST, DESCRIPTOR);
    await w.analyze(LLM_REQUEST, DESCRIPTOR);
    expect(w.llmProvider.calls).toHaveLength(1);
  });
});

describe("cache storage failure is treated as a miss", () => {
  const operations: readonly CacheOperationName[] = ["get", "set", "acquireLock", "recordMetric"];

  it.each(operations)("%s failing still returns the provider result and pools it", async (op) => {
    const w = await makeWorld();
    w.searchProvider.setDefault([searchResult("https://example.com/new")]);
    w.cacheHooks.arm(op);

    const results = await w.search.search(SEARCH_REQUEST);

    expect(results).toHaveLength(1);
    expect(w.searchProvider.calls).toHaveLength(1);
    expect(w.cacheLogs.some((entry) => entry.event === "cache_storage_error")).toBe(true);
    // Committed data is untouched and the new source was added next to it.
    expect((await w.sources()).map((s) => s.canonicalUrl).sort()).toEqual([
      "https://example.com/committed",
      "https://example.com/new",
    ]);
    // No secret from the injected error reaches the log entries.
    expect(JSON.stringify(w.cacheLogs)).not.toContain("SECRET");
  });

  it("releaseLock failing never masks the fetched value; the lock expires by itself", async () => {
    const w = await makeWorld();
    w.searchProvider.setDefault([searchResult("https://example.com/new")]);
    w.cacheHooks.arm("releaseLock");
    await expect(w.search.search(SEARCH_REQUEST)).resolves.toHaveLength(1);
    expect(w.cacheLogs.some((entry) => entry.event === "cache_release_failed")).toBe(true);
    w.cacheHooks.disarm();
    w.harness.clock.advanceSeconds(LOCK_TTL_SECONDS + 1);
    // Cache is still usable after the lock expired: the stored value is served.
    await expect(w.search.search(SEARCH_REQUEST)).resolves.toHaveLength(1);
    expect(w.searchProvider.calls).toHaveLength(1);
  });

  it("a cache failure never fails the stage", async () => {
    const w = await makeWorld();
    w.searchProvider.setDefault([searchResult("https://example.com/new")]);
    w.cacheHooks.arm("get");
    w.cacheHooks.arm("set");
    expect(await w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).toBe("executed");
    expect(await w.statusOf()).toBe("pain_validation");
  });
});

describe("queue publication failure", () => {
  function rpcClient(respond: () => ReturnType<RpcClient["rpc"]> | never): {
    client: RpcClient;
    calls: string[];
  } {
    const calls: string[] = [];
    return {
      calls,
      client: {
        rpc: (name) => {
          calls.push(name);
          return respond();
        },
      },
    };
  }

  const failures: readonly [string, () => ReturnType<RpcClient["rpc"]>][] = [
    ["database error", () => Promise.resolve({ data: null, error: { code: "08006" } })],
    [
      "connection failure",
      () => {
        throw new Error("SECRET-connection-string");
      },
    ],
    ["rejected call", () => Promise.reject(new Error("SECRET-network-down"))],
    ["malformed result", () => Promise.resolve({ data: [{ applied: "yes" }], error: null })],
    ["empty result", () => Promise.resolve({ data: [], error: null })],
    [
      "missing session",
      () =>
        Promise.resolve({
          data: [{ applied: false, job_id: null, message_id: null }],
          error: null,
        }),
    ],
  ];

  it.each(failures)("%s returns { ok: false } and never throws", async (_name, respond) => {
    const { client } = rpcClient(respond);
    const result = await new QueueStageScheduler(client, MAX_ATTEMPTS).requestStage(
      "session-1",
      "audience_research",
    );
    expect(result.ok).toBe(false);
  });

  it("a repeated request that finds the existing job is still ok", async () => {
    const { client } = rpcClient(() =>
      Promise.resolve({
        data: [{ applied: false, job_id: "job-1", message_id: null }],
        error: null,
      }),
    );
    expect(await new QueueStageScheduler(client, MAX_ATTEMPTS).requestStage("s", STAGE)).toEqual({
      ok: true,
    });
  });

  it.each(failures)(
    "%s at session creation fails the new session through the Spec 02 use case and leaves other sessions unchanged",
    async (_name, respond) => {
      const h = makeTestHarness();
      const other = await h.seedSession({
        status: "pain_discovery",
        owner: { kind: "user", userId: "user-2" },
      });
      const before = await h.repo.findById(other.id);
      const { client } = rpcClient(respond);
      const create = makeCreateResearchSession({
        repo: h.repo,
        anonymousRepo: h.anonymousRepo,
        scheduler: new QueueStageScheduler(client, MAX_ATTEMPTS),
        clock: h.clock,
        ids: h.ids,
        credentials: h.credentials,
        hasher: h.hasher,
        settings: h.settings,
      });

      const error = await create(VALID_CONFIGURATION_INPUT, h.userPrincipal()).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ApplicationError);
      expect((error as ApplicationError).code).toBe("INTERNAL_ERROR");
      expect(JSON.stringify(error)).not.toContain("SECRET");
      const created = (await h.repo.countActiveForOwner({
        kind: "user",
        userId: "user-1",
      })) as number;
      expect(created).toBe(0); // the new session is failed, so it holds no active slot
      expect(await h.repo.findById(other.id)).toEqual(before);
    },
  );

  it("a failed request for the next stage after an advance keeps the committed status", async () => {
    const w = await makeWorld();
    w.harness.scheduler.failWith(new Error("queue down"));
    const outcome = await w.harness.advanceResearchSession(w.session.id, w.stage, {
      kind: "system",
    });
    expect(outcome.outcome).toBe("advanced");
    expect(await w.statusOf()).toBe("pain_validation");
    expect(await w.sources()).toHaveLength(1);
  });
});

describe("duplicate job delivery", () => {
  it("a second delivery of a running or finished job is not claimed", async () => {
    const w = await makeWorld();
    const duplicate = {
      sessionId: w.session.id,
      stage: w.stage,
      leaseOwner: "worker-b",
      leaseSeconds: JOB_SETTINGS.leaseSeconds,
      maxAttempts: MAX_ATTEMPTS,
      now: w.harness.clock.now(),
    };
    expect((await w.jobs.claimJob(duplicate)).applied).toBe(false);

    expect(await w.run(makeNoopHandler(w.stage))).toBe("executed");
    expect((await w.jobs.claimJob(duplicate)).applied).toBe(false);
  });

  it("running the same claimed job twice executes the handler and the advance once", async () => {
    const w = await makeWorld();
    let executions = 0;
    const handler = w.handlerOf(() => {
      executions += 1;
      return Promise.resolve();
    });
    expect(await w.run(handler)).toBe("executed");
    expect(await w.run(handler)).toBe("skipped");
    expect(executions).toBe(1);
    expect(await w.statusOf()).toBe("pain_validation");
    expect(w.harness.scheduler.requests.filter((r) => r.stage === "pain_validation")).toHaveLength(
      1,
    );
    expect(await w.sources()).toHaveLength(1);
  });
});

describe("interrupted execution", () => {
  it("an aborted worker budget is classified as a timeout and retried, leaving committed data in place", async () => {
    const w = await makeWorld();
    const running = w.run(makeSlowHandler(w.stage, 60_000));
    w.abort.abort();
    expect(await running).toBe("retried");
    expect(await w.jobs.findById("job-1")).toMatchObject({
      state: "queued",
      errorCode: "STAGE_TIMEOUT",
    });
    expect(w.jobs.requeues[0]?.delaySeconds).toBe(10);
    await expectCommittedIntact(w);
  });

  it("a worker killed while holding the lease with attempts spent is failed by the sweep as a timeout", async () => {
    const w = await makeWorld({ attempt: MAX_ATTEMPTS });
    // The worker died: nothing ran after the claim, and the lease runs out.
    w.harness.clock.advanceSeconds(JOB_SETTINGS.leaseSeconds + 1);
    const sweep = makeRunRecoverySweep({
      jobs: w.jobs,
      sessionRepo: w.harness.repo,
      scheduler: w.harness.scheduler,
      queue: w.queue,
      advance: w.harness.advanceResearchSession,
      fail: w.harness.failResearchSession,
      clock: w.harness.clock,
      settings: { job: JOB_SETTINGS },
    });
    expect(await sweep()).toMatchObject({ expiredLeaseFailed: 1 });
    expect(await w.jobs.findById("job-1")).toMatchObject({
      state: "failed",
      failureCode: "timeout",
    });
    expect((await w.harness.repo.findById(w.session.id))?.failure?.code).toBe("timeout");
    expect(await w.sources()).toHaveLength(1);
  });
});

describe("worker crash between job completion and advance", () => {
  async function crashed(makeFailure: (w: World) => () => Promise<never>) {
    const w = await makeWorld();
    // The sweep sees a job store whose session copy follows the session, as one database would.
    const scheduler = {
      requestStage: async (sessionId: string, stage: ResearchStage) => {
        const result = await w.harness.scheduler.requestStage(sessionId, stage);
        if (result.ok) {
          w.jobs.updateSession(sessionId, { status: stage });
          if ((await w.jobs.findBySessionAndStage(sessionId, stage)) === null) {
            w.jobs.seedJob({
              id: `requested-${stage}`,
              researchSessionId: sessionId,
              stage,
              messageId: null,
              state: "queued",
              attempts: 0,
              maxAttempts: MAX_ATTEMPTS,
              leaseOwner: null,
              leaseExpiresAt: null,
              finishedAt: null,
              failureCode: null,
            });
          }
        }
        return result;
      },
    };
    const advance = makeAdvanceResearchSession({
      repo: w.harness.repo,
      scheduler,
      clock: w.harness.clock,
    });
    const sweep = makeRunRecoverySweep({
      jobs: w.jobs,
      sessionRepo: w.harness.repo,
      scheduler,
      queue: w.queue,
      advance,
      fail: w.harness.failResearchSession,
      clock: w.harness.clock,
      settings: { job: JOB_SETTINGS },
    });
    await expect(
      w.run(
        w.handlerOf(() => Promise.resolve()),
        makeFailure(w),
      ),
    ).rejects.toThrow();
    return { w, sweep };
  }

  const ZERO_BUT = {
    expiredLeaseFailed: 0,
    staleCompletionsAdvanced: 0,
    missingStageRequestsRepaired: 0,
    stalledSessionsFailed: 0,
    orphanedJobsCancelled: 0,
  };

  it("the advance throwing leaves the job completed and the session in place until the sweep advances it", async () => {
    const { w, sweep } = await crashed(() => () => Promise.reject(new Error("worker died")));
    expect((await w.jobs.findById("job-1"))?.state).toBe("completed");
    await expectCommittedIntact(w);

    expect(await sweep()).toEqual({ ...ZERO_BUT, staleCompletionsAdvanced: 1 });

    expect(await w.statusOf()).toBe("pain_validation");
    expect(w.harness.scheduler.requests.filter((r) => r.stage === "pain_validation")).toHaveLength(
      1,
    );
    expect(await w.sources()).toHaveLength(1);
    // Repair is idempotent.
    expect(await sweep()).toEqual(ZERO_BUT);
    expect(await w.statusOf()).toBe("pain_validation");
  });

  it("a database failure on the status update behaves the same way and is repaired", async () => {
    const w = await makeWorld();
    w.sessionHooks.arm("conditionalUpdateStatus");
    await expect(w.run(w.handlerOf(() => Promise.resolve()))).rejects.toThrow();
    w.sessionHooks.disarm();
    expect((await w.jobs.findById("job-1"))?.state).toBe("completed");
    expect(await w.statusOf()).toBe(w.stage);

    const sweep = makeRunRecoverySweep({
      jobs: w.jobs,
      sessionRepo: w.harness.repo,
      scheduler: w.harness.scheduler,
      queue: w.queue,
      advance: w.harness.advanceResearchSession,
      fail: w.harness.failResearchSession,
      clock: w.harness.clock,
      settings: { job: JOB_SETTINGS },
    });
    expect(await sweep()).toMatchObject({ staleCompletionsAdvanced: 1 });
    expect(await w.statusOf()).toBe("pain_validation");
    expect(await w.sources()).toHaveLength(1);
  });
});

describe("database failure injection in the doubles", () => {
  it("a session read failure before any handler runs changes nothing and runs no handler", async () => {
    const w = await makeWorld();
    let executed = false;
    w.sessionHooks.arm("findById");
    await expect(
      w.run(
        w.handlerOf(() => {
          executed = true;
          return Promise.resolve();
        }),
      ),
    ).rejects.toThrow();
    w.sessionHooks.disarm();
    expect(executed).toBe(false);
    expect((await w.jobs.findById("job-1"))?.state).toBe("running");
    await expectCommittedIntact(w);
  });

  it("a job completion failure advances nothing; the lease still protects the job until it expires", async () => {
    const w = await makeWorld();
    w.jobHooks.arm("completeJob");
    await expect(w.run(w.handlerOf(() => Promise.resolve()))).rejects.toThrow();
    w.jobHooks.disarm();
    expect((await w.jobs.findById("job-1"))?.state).toBe("running");
    expect(w.harness.scheduler.requests).toEqual([]);
    await expectCommittedIntact(w);
  });

  it("a failure while failing the session leaves the failed job recorded and the session active for the sweep", async () => {
    const w = await makeWorld({ attempt: MAX_ATTEMPTS });
    w.searchProvider.failWith("AUTHENTICATION_FAILED");
    w.sessionHooks.arm("conditionalUpdateStatus");
    await expect(w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).rejects.toThrow();
    w.sessionHooks.disarm();
    expect((await w.jobs.findById("job-1"))?.state).toBe("failed");
    expect(await w.statusOf()).toBe(w.stage);
    expect(await w.sources()).toHaveLength(1);
  });

  it("a failing agent-run record never changes the stage outcome", async () => {
    const w = await makeWorld();
    w.agentRuns.failFinishWith(true);
    expect(await w.run(makeNoopHandler(w.stage))).toBe("executed");
    expect(w.logs).toMatchObject([{ event: "agent_run_record_failed", operation: "finish" }]);
    expect(await w.statusOf()).toBe("pain_validation");
  });
});

describe("partial persistence failure", () => {
  it("a handler that pooled a source and then failed keeps the source, and the retry adds no duplicate", async () => {
    const w = await makeWorld();
    const handler = makePartialPersistenceHandler(w.stage, w.pool, {
      url: "https://example.com/partial",
    });
    expect(await w.run(handler)).toBe("retried");
    expect((await w.sources()).map((s) => s.canonicalUrl).sort()).toEqual([
      "https://example.com/committed",
      "https://example.com/partial",
    ]);
    expect(await w.statusOf()).toBe(w.stage);

    // The retry repeats the same insert: idempotent per session and canonical URL.
    const again = await w.pool.addSource(
      w.session.id,
      committedSource("https://example.com/partial"),
      SCOPE_LIMITS.maxSources,
    );
    expect("source" in again && again.isNew).toBe(false);
    expect(await w.sources()).toHaveLength(2);
  });

  it("a pool write that committed and then reported failure is retried without losing or doubling the source", async () => {
    const w = await makeWorld();
    w.searchProvider.setDefault([searchResult("https://example.com/new")]);
    w.poolHooks.arm("addSource", "after");
    expect(await w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).toBe("retried");
    w.poolHooks.disarm();
    expect(await w.statusOf()).toBe(w.stage);
    expect(await w.sources()).toHaveLength(2);

    // The search result was stored in the cache before pooling failed: the retry reuses it.
    const results = await w.search.search(SEARCH_REQUEST);
    expect(results).toHaveLength(1);
    expect(w.searchProvider.calls).toHaveLength(1);
    expect(await w.sources()).toHaveLength(2);
  });

  it("a pool write that did not commit leaves the earlier sources untouched", async () => {
    const w = await makeWorld();
    w.searchProvider.setDefault([searchResult("https://example.com/new")]);
    w.poolHooks.arm("addSource");
    expect(await w.run(w.handlerOf(() => w.search.search(SEARCH_REQUEST)))).toBe("retried");
    w.poolHooks.disarm();
    await expectCommittedIntact(w);
  });

  it("a stage that fails on attempt exhaustion still keeps its pooled sources as evidence input", async () => {
    const w = await makeWorld({ attempt: MAX_ATTEMPTS });
    const handler = makePartialPersistenceHandler(w.stage, w.pool, {
      url: "https://example.com/partial",
    });
    expect(await w.run(handler)).toBe("failed");
    expect((await w.harness.repo.findById(w.session.id))?.status).toBe("failed");
    expect(await w.sources()).toHaveLength(2);
  });
});

describe("cache lock expiration", () => {
  const KEY = "reliability-key";
  const lockedByCrashedHolder = async (w: World) => {
    expect(await w.cache.acquireLock(KEY, "crashed-holder", LOCK_TTL_SECONDS)).toBe(true);
  };
  const compute = (w: World, fetcher: () => Promise<string[]>) =>
    w.cacheManager.getOrCompute("search", KEY, defaultSearchCategory(), {}, fetcher);

  it("a waiter gives up with CacheWaitTimeoutError before the lock expires, without calling the fetcher", async () => {
    const w = await makeWorld();
    await lockedByCrashedHolder(w);
    let fetched = 0;
    await expect(
      compute(w, () => {
        fetched += 1;
        return Promise.resolve(["x"]);
      }),
    ).rejects.toBeInstanceOf(CacheWaitTimeoutError);
    expect(fetched).toBe(0);
  });

  it("the timeout is a retryable stage timeout; once the lock expires the retry fetches exactly once", async () => {
    const w = await makeWorld();
    await lockedByCrashedHolder(w);
    let fetched = 0;
    const fetcher = () => {
      fetched += 1;
      return Promise.resolve(["x"]);
    };
    expect(await w.run(w.handlerOf(() => compute(w, fetcher)))).toBe("retried");
    expect(await w.jobs.findById("job-1")).toMatchObject({
      state: "queued",
      errorCode: "STAGE_TIMEOUT",
    });
    await expectCommittedIntact(w);

    w.harness.clock.advanceSeconds(LOCK_TTL_SECONDS + 1);
    const [first, second] = await Promise.all([compute(w, fetcher), compute(w, fetcher)]);
    expect(fetched).toBe(1);
    expect([first.value, second.value]).toEqual([["x"], ["x"]]);
    expect(w.cache.lockHolder(KEY)).toBeNull();
  });

  it("a waiter with a long enough wait recovers the expired lock of a crashed holder", async () => {
    const w = await makeWorld();
    const patient = makeCacheManager({
      cache: w.cache,
      clock: w.harness.clock,
      ids: w.harness.ids,
      settings: {
        ...PIPELINE_SETTINGS,
        lock: { ttlSeconds: LOCK_TTL_SECONDS, waitTimeoutMs: 120_000, pollIntervalMs: 5000 },
      } as PipelineSettings,
      sleep: (ms) => {
        w.harness.clock.advanceMs(ms);
        return Promise.resolve();
      },
      log: () => undefined,
    });
    await lockedByCrashedHolder(w);
    const out = await patient.getOrCompute("search", KEY, defaultSearchCategory(), {}, () =>
      Promise.resolve(["recovered"]),
    );
    expect(out).toEqual({ value: ["recovered"], servedFromCache: false });
  });

  it("a failed fetch releases its lock, stores nothing, and the next caller fetches", async () => {
    const w = await makeWorld();
    await expect(compute(w, () => Promise.reject(new Error("fetch failed")))).rejects.toThrow(
      "fetch failed",
    );
    expect(w.cache.lockHolder(KEY)).toBeNull();
    const out = await compute(w, () => Promise.resolve(["fresh"]));
    expect(out).toEqual({ value: ["fresh"], servedFromCache: false });
  });
});
