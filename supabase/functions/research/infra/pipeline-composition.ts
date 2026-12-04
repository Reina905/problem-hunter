import {
  type ProgressView,
  parseAgentEnv,
  parseBackendEnv,
  parsePipelineEnv,
  parseProviderEnv,
  parseResearchCoreEnv,
} from "@problem-hunter/contracts";
import { z } from "zod";
import { makeAgentHandlers } from "../application/agents/agent-handlers.ts";
import { toAgentSettings } from "../application/agents/agent-settings.ts";
import { setDiscardLogSink } from "../application/agents/shared/agent-runtime.ts";
import { makeSupabaseAgentRunRecorder } from "./supabase-agent-run-recorder.ts";
import { makeSupabaseCheckpointStore } from "./supabase-checkpoint-store.ts";
import { makeSupabaseEvidenceStore } from "./supabase-evidence-store.ts";
import { makeSupabaseFindingsStore } from "./supabase-findings-store.ts";
import { makeBudgetEnforcer } from "../application/budget-enforcer.ts";
import { type CacheLogEntry, makeCacheManager } from "../application/cache/cache-manager.ts";
import { makeConcurrencyLimiter } from "../application/concurrency-limiter.ts";
import { makeAnalysisFacade } from "../application/facades/analysis-facade.ts";
import { makeEconomicDataFacade } from "../application/facades/economic-data-facade.ts";
import { makeExtractionFacade } from "../application/facades/extraction-facade.ts";
import { makeSearchFacade } from "../application/facades/search-facade.ts";
import { type HandlerRegistry, makeHandlerRegistry } from "../application/handler-registry.ts";
import { buildProgressView } from "../application/progress-view.ts";
import { type PipelineSettings, toPipelineSettings } from "../application/pipeline-settings.ts";
import type { Clock } from "../application/ports/clock.ts";
import type { JobRepository } from "../application/ports/job-repository.ts";
import type { ProgressReporter } from "../application/ports/progress-reporter.ts";
import type { ResearchSessionRepository } from "../application/ports/research-session-repository.ts";
import type { SearchProvider } from "../application/ports/search-provider.ts";
import type { StageQueueGateway } from "../application/ports/stage-queue-gateway.ts";
import type { StageHandler, StageServices } from "../application/ports/stage-handler.ts";
import type { ResearchStage, StageAgentType } from "../application/ports/stage-scheduler.ts";
import type { CacheProvider } from "../application/ports/cache-provider.ts";
import { makeProgressReporter, type ProgressLogEntry } from "../application/progress-reporter.ts";
import {
  type ProviderConfiguration,
  toProviderConfiguration,
} from "../application/provider-settings.ts";
import { type ResearchCoreSettings, toResearchCoreSettings } from "../application/settings.ts";
import { makeAdvanceResearchSession } from "../application/use-cases/advance-research-session.ts";
import { makeCreateResearchSession } from "../application/use-cases/create-research-session.ts";
import { makeCancelResearchSession } from "../application/use-cases/cancel-research-session.ts";
import { makeFailResearchSession } from "../application/use-cases/fail-research-session.ts";
import { makeGetResearchStatus } from "../application/use-cases/get-research-status.ts";
import {
  makeRunRecoverySweep,
  type RecoverySweepLogEntry,
} from "../application/use-cases/run-recovery-sweep.ts";
import { makeRunStageJob, type StageRunLogEntry } from "../application/use-cases/run-stage-job.ts";
import { makeSaveResearchSession } from "../application/use-cases/save-research-session.ts";
import { cryptoCredentialGenerator } from "./crypto-credential-generator.ts";
import { cryptoIdGenerator } from "./crypto-id-generator.ts";
import type { HttpClient } from "./providers/http-client.ts";
import type { FallbackEvent } from "./providers/fallback-llm-provider.ts";
import { makeProviderFactory } from "./providers/provider-factory.ts";
import { isAcceptableExtractionUrl } from "./providers/url-guard.ts";
import { makeQueueStageScheduler } from "./queue-stage-scheduler.ts";
import { makeStaticScopeLimitsProvider } from "./static-scope-limits-provider.ts";
import { subtleCredentialHasher } from "./subtle-credential-hasher.ts";
import { makeSupabaseAgentRunRepository } from "./supabase-agent-run-repository.ts";
import { makeSupabaseAnonymousSessionRepository } from "./supabase-anonymous-session-repository.ts";
import { makeSupabaseProgressCounter } from "./supabase-budget-counter.ts";
import { SupabaseCacheProvider } from "./supabase-cache-provider.ts";
import { makeServiceRoleClient, type RpcClient } from "./supabase-client.ts";
import { makeSupabaseJobRepository } from "./supabase-job-repository.ts";
import {
  makeSupabaseProgressPublisher,
  makeSupabaseProgressStateReader,
} from "./supabase-progress-adapters.ts";
import { makeSupabaseResearchPool } from "./supabase-research-pool.ts";
import { makeSupabaseResearchSessionRepository } from "./supabase-research-session-repository.ts";
import { makeSupabaseStageQueueGateway } from "./supabase-stage-queue-gateway.ts";
import { systemClock } from "./system-clock.ts";

/**
 * Version of the provider configuration folded into search and economic-data cache keys.
 * Bump it when an adapter change makes previously cached provider results incompatible.
 */
/** Bumped to 2 when search results started to carry page text, so older cached results are not reused. */
export const PROVIDER_CONFIG_VERSION = "2";

/** Every structured log entry the pipeline emits: identifiers and kinds only, never values. */
export type PipelineLogEntry =
  CacheLogEntry | ProgressLogEntry | StageRunLogEntry | RecoverySweepLogEntry | FallbackEvent;

/** Overrides for tests and for roots that already own a client or a clock. */
export interface PipelineCompositionOptions {
  /** Replaces the service-role client built from SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. */
  readonly client?: RpcClient;
  readonly clock?: Clock;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (entry: PipelineLogEntry) => void;
  /**
   * Stage handlers registered by the intelligence layer (Spec 05). When omitted the
   * registry is empty and fails closed: a stage with no handler fails its job and session.
   */
  readonly handlers?: readonly StageHandler[];
  /**
   * Builds the eight Spec 05 Agent_Handlers from the Supabase stores when `handlers` is not
   * given. The deployed research-worker sets this; tests that want the fail-closed empty
   * registry leave it unset.
   */
  readonly withAgentHandlers?: boolean;
}

export interface PipelineUseCases {
  readonly createResearchSession: ReturnType<typeof makeCreateResearchSession>;
  readonly getResearchStatus: ReturnType<typeof makeGetResearchStatus>;
  readonly saveResearchSession: ReturnType<typeof makeSaveResearchSession>;
  readonly advanceResearchSession: ReturnType<typeof makeAdvanceResearchSession>;
  readonly failResearchSession: ReturnType<typeof makeFailResearchSession>;
  readonly cancelResearchSession: ReturnType<typeof makeCancelResearchSession>;
}

export interface PipelineComposition {
  readonly settings: PipelineSettings;
  readonly researchCoreSettings: ResearchCoreSettings;
  readonly providerConfiguration: ProviderConfiguration;
  readonly useCases: PipelineUseCases;
  readonly sessions: ResearchSessionRepository;
  readonly jobs: JobRepository;
  readonly queue: StageQueueGateway;
  readonly cache: CacheProvider;
  readonly handlers: HandlerRegistry;
  readonly progress: ProgressReporter;
  /** The public Progress_View of a stored session, or null when it does not exist. */
  readonly readProgressView: (sessionId: string) => Promise<ProgressView | null>;
  readonly runStageJob: ReturnType<typeof makeRunStageJob>;
  readonly runRecoverySweep: ReturnType<typeof makeRunRecoverySweep>;
}

const SupabaseEnvSchema = z.object({
  SUPABASE_URL: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

/** Fail-closed registry: no stage has a handler, so the Stage_Runner fails the job (9.4). */
const EMPTY_HANDLER_REGISTRY: HandlerRegistry = { get: () => null };

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Names only: neither the attempted values nor any secret ever appear in the message. */
function defaultLog(entry: PipelineLogEntry): void {
  console.error(JSON.stringify(entry));
}

/**
 * Requirement 2.6: a lock must outlive the slowest provider call it protects, or a second
 * caller could take the lock over while the first is still waiting on the provider.
 */
function assertLockOutlivesProviders(
  lockTtlSeconds: number,
  timeouts: Readonly<Record<string, number>>,
): void {
  let largestName = "";
  let largestMs = 0;
  for (const [name, value] of Object.entries(timeouts)) {
    if (value > largestMs) {
      largestName = name;
      largestMs = value;
    }
  }
  if (lockTtlSeconds * 1000 <= largestMs) {
    throw new Error(
      `Invalid pipeline configuration: CACHE_LOCK_TTL_SECONDS * 1000 must exceed ${largestName}, the largest provider timeout`,
    );
  }
}

function supabaseEnv(raw: Record<string, string | undefined>): z.infer<typeof SupabaseEnvSchema> {
  const result = SupabaseEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid Supabase environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}

/**
 * The pipeline composition root. Reads no environment itself: `env` is the raw variable
 * map. Validates it once, refuses to start when the lock TTL does not outlive the slowest
 * provider timeout, then wires repositories, scheduler, cache, facades, budget, limiter,
 * registry, Stage_Runner, Recovery_Sweep, and the Research Core use cases.
 */
export function makePipelineComposition(
  env: Record<string, string | undefined>,
  httpClient: HttpClient,
  options: PipelineCompositionOptions = {},
): PipelineComposition {
  const pipelineEnv = parsePipelineEnv(env);
  const backendEnv = parseBackendEnv(env);
  const providerEnv = parseProviderEnv(env);
  const researchCoreSettings = toResearchCoreSettings(parseResearchCoreEnv(env));
  assertLockOutlivesProviders(pipelineEnv.CACHE_LOCK_TTL_SECONDS, {
    LLM_TIMEOUT_MS: providerEnv.LLM_TIMEOUT_MS,
    SEARCH_TIMEOUT_MS: providerEnv.SEARCH_TIMEOUT_MS,
    EXTRACTION_TIMEOUT_MS: providerEnv.EXTRACTION_TIMEOUT_MS,
    ECONOMIC_DATA_TIMEOUT_MS: providerEnv.ECONOMIC_DATA_TIMEOUT_MS,
  });
  const settings = toPipelineSettings(
    pipelineEnv,
    researchCoreSettings,
    backendEnv,
    makeStaticScopeLimitsProvider(researchCoreSettings),
  );
  const providerConfiguration = toProviderConfiguration(providerEnv);
  const client =
    options.client ??
    (() => {
      const supabase = supabaseEnv(env);
      return makeServiceRoleClient(supabase.SUPABASE_URL, supabase.SUPABASE_SERVICE_ROLE_KEY);
    })();
  const clock = options.clock ?? systemClock;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? defaultLog;
  const providers = makeProviderFactory(providerConfiguration, httpClient, log);

  const sessions = makeSupabaseResearchSessionRepository(client);
  const anonymousRepo = makeSupabaseAnonymousSessionRepository(client);
  const jobs = makeSupabaseJobRepository(client);
  const agentRuns = makeSupabaseAgentRunRepository(client);
  const queue = makeSupabaseStageQueueGateway(client);
  const pool = makeSupabaseResearchPool(client);
  const scheduler = makeQueueStageScheduler(client, settings.job.maxAttempts);
  const cache = new SupabaseCacheProvider(client, { maxEntries: settings.cache.maxEntries });
  const cacheManager = makeCacheManager({
    cache,
    clock,
    ids: cryptoIdGenerator,
    settings,
    sleep,
    log,
  });
  const budget = makeBudgetEnforcer(makeSupabaseProgressCounter(client));

  const stageHandlers: readonly StageHandler[] | undefined =
    options.handlers ??
    (options.withAgentHandlers === true
      ? (setDiscardLogSink((entry) => console.error(JSON.stringify(entry))),
        makeAgentHandlers({
          settings: toAgentSettings(parseAgentEnv(env), providerConfiguration, settings),
          checkpoints: makeSupabaseCheckpointStore(client),
          findings: makeSupabaseFindingsStore(client),
          evidence: makeSupabaseEvidenceStore(client),
          runs: makeSupabaseAgentRunRecorder(client),
          clock,
        }))
      : undefined);
  const handlers =
    stageHandlers === undefined ? EMPTY_HANDLER_REGISTRY : makeHandlerRegistry(stageHandlers);
  const agentByStage: Partial<Record<string, StageAgentType>> = {};
  for (const handler of stageHandlers ?? []) agentByStage[handler.stage] = handler.agentType;
  const progressReader = makeSupabaseProgressStateReader({ client, sessions, agentByStage });
  const progress = makeProgressReporter({
    reader: progressReader,
    publisher: makeSupabaseProgressPublisher(client),
    clock,
    minIntervalMs: settings.progressMinIntervalMs,
    log,
  });

  const baseUseCases = {
    createResearchSession: makeCreateResearchSession({
      repo: sessions,
      anonymousRepo,
      scheduler,
      clock,
      ids: cryptoIdGenerator,
      credentials: cryptoCredentialGenerator,
      hasher: subtleCredentialHasher,
      settings: researchCoreSettings,
    }),
    getResearchStatus: makeGetResearchStatus({
      repo: sessions,
      anonymousRepo,
      clock,
      hasher: subtleCredentialHasher,
    }),
    saveResearchSession: makeSaveResearchSession({
      repo: sessions,
      anonymousRepo,
      hasher: subtleCredentialHasher,
      clock,
    }),
    advanceResearchSession: makeAdvanceResearchSession({ repo: sessions, scheduler, clock }),
    failResearchSession: makeFailResearchSession({ repo: sessions, clock }),
  };
  const useCases: PipelineUseCases = {
    ...baseUseCases,
    cancelResearchSession: makeCancelResearchSession({
      getResearchStatus: baseUseCases.getResearchStatus,
      failResearchSession: baseUseCases.failResearchSession,
    }),
  };

  /**
   * The Search_Facade needs the session's region and languages, which the Stage_Runner's
   * services factory does not carry. They are read from the stored session on first use,
   * so a handler that never searches costs no read.
   */
  function lazySearch(sessionId: string, stage: ResearchStage): SearchProvider {
    let facade: Promise<SearchProvider> | null = null;
    const build = async (): Promise<SearchProvider> => {
      const session = await sessions.findById(sessionId);
      if (session === null) throw new Error("Research session not found for search facade");
      return makeSearchFacade({
        provider: providers.search,
        cacheManager,
        budget,
        pool,
        progress,
        sessionId,
        region: session.configuration.region,
        languages: session.configuration.languages,
        scopeLimits: settings.scopeLimits,
        providerConfigVersion: PROVIDER_CONFIG_VERSION,
        stage,
      });
    };
    return {
      async search(request) {
        facade ??= build();
        try {
          return await (await facade).search(request);
        } catch (error) {
          facade = null;
          throw error;
        }
      },
    };
  }

  function servicesFactory(sessionId: string, stage: ResearchStage): StageServices {
    return {
      search: lazySearch(sessionId, stage),
      extraction: makeExtractionFacade({
        provider: providers.extraction,
        cacheManager,
        budget,
        pool,
        progress,
        isAcceptableUrl: isAcceptableExtractionUrl,
        clock,
        sessionId,
        scopeLimits: settings.scopeLimits,
        stage,
      }),
      analyze: makeAnalysisFacade({
        provider: providers.llm,
        cacheManager,
        budget,
        progress,
        sessionId,
        scopeLimits: settings.scopeLimits,
        model: providerConfiguration.llm.model,
      }),
      economicData: makeEconomicDataFacade({
        provider: providers.economicData,
        cacheManager,
        pool,
        progress,
        sessionId,
        scopeLimits: settings.scopeLimits,
        providerConfigVersion: PROVIDER_CONFIG_VERSION,
        stage,
      }),
      researchPool: pool,
      concurrencyLimiter: makeConcurrencyLimiter(settings.scopeLimits.maxConcurrency),
      progress,
    };
  }

  const runStageJob = makeRunStageJob({
    sessionRepo: sessions,
    jobs,
    agentRuns,
    handlers,
    servicesFactory,
    advance: useCases.advanceResearchSession,
    fail: useCases.failResearchSession,
    clock,
    settings,
    log,
  });
  const runRecoverySweep = makeRunRecoverySweep({
    jobs,
    sessionRepo: sessions,
    scheduler,
    queue,
    advance: useCases.advanceResearchSession,
    fail: useCases.failResearchSession,
    clock,
    settings,
    log,
  });

  return {
    settings,
    researchCoreSettings,
    providerConfiguration,
    useCases,
    sessions,
    jobs,
    queue,
    cache,
    handlers,
    progress,
    async readProgressView(sessionId) {
      const state = await progressReader.read(sessionId);
      return state === null ? null : buildProgressView(state);
    },
    runStageJob,
    runRecoverySweep,
  };
}
