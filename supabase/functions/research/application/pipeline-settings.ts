import type { BackendEnv, PipelineEnv } from "@problem-hunter/contracts";
import type { ScopeLimits, ScopeLimitsProvider } from "./ports/scope-limits-provider.ts";
import type { ResearchCoreSettings } from "./settings.ts";

/** Cache fields of the validated backend environment (`BackendEnvSchema`). */
export type CacheEnv = Pick<
  BackendEnv,
  | "CACHE_ENABLED"
  | "CACHE_REFRESH_ENABLED"
  | "CACHE_MAX_ENTRIES"
  | "SEARCH_CACHE_TTL"
  | "EXTRACTION_CACHE_TTL"
  | "AI_CACHE_TTL"
>;

/** Plain data parsed once by the composition root; not a port. Secrets stay server-side. */
export interface PipelineSettings {
  readonly job: {
    readonly leaseSeconds: number;
    readonly workerBudgetMs: number;
    readonly maxAttempts: number;
    readonly retryBaseDelaySeconds: number;
    readonly retryMaxDelaySeconds: number;
    readonly workerBatchSize: number;
    readonly sessionStallTimeoutSeconds: number;
    readonly recoverySweepBatchSize: number;
  };
  readonly cache: {
    readonly enabled: boolean;
    readonly refreshEnabled: boolean;
    readonly maxEntries: number;
    readonly searchTtlSeconds: number;
    readonly extractionTtlSeconds: number;
    readonly aiTtlSeconds: number;
    readonly categoryTtlSeconds: {
      readonly searchProblems: number;
      readonly searchGeneral: number;
      readonly searchCompetitors: number;
      readonly searchPricing: number;
      readonly searchTimeSensitive: number;
      readonly extractionCommunity: number;
      readonly extractionArticle: number;
      readonly extractionDocumentation: number;
      readonly extractionPricing: number;
    };
  };
  readonly lock: {
    readonly ttlSeconds: number;
    readonly waitTimeoutMs: number;
    readonly pollIntervalMs: number;
  };
  readonly progressMinIntervalMs: number;
  readonly secrets: {
    readonly workerSecret: string;
    readonly cacheAdminSecret: string;
  };
  readonly scopeLimits: ScopeLimits;
}

/**
 * Maps validated environment objects to camelCase settings. Holds no fallback values.
 * Scope_Limits come only from the `ScopeLimitsProvider`; `researchCoreSettings` is
 * accepted to keep the composition root's single parsed source, and its raw
 * `scopeLimits` field is deliberately not read here.
 */
export function toPipelineSettings(
  env: PipelineEnv,
  _researchCoreSettings: ResearchCoreSettings,
  cacheSettings: CacheEnv,
  scopeLimitsProvider: ScopeLimitsProvider,
): PipelineSettings {
  return {
    job: {
      leaseSeconds: env.STAGE_LEASE_SECONDS,
      workerBudgetMs: env.PIPELINE_WORKER_BUDGET_MS,
      maxAttempts: env.STAGE_MAX_ATTEMPTS,
      retryBaseDelaySeconds: env.STAGE_RETRY_BASE_DELAY_SECONDS,
      retryMaxDelaySeconds: env.STAGE_RETRY_MAX_DELAY_SECONDS,
      workerBatchSize: env.WORKER_BATCH_SIZE,
      sessionStallTimeoutSeconds: env.SESSION_STALL_TIMEOUT_SECONDS,
      recoverySweepBatchSize: env.RECOVERY_SWEEP_BATCH_SIZE,
    },
    cache: {
      enabled: cacheSettings.CACHE_ENABLED,
      refreshEnabled: cacheSettings.CACHE_REFRESH_ENABLED,
      maxEntries: cacheSettings.CACHE_MAX_ENTRIES,
      searchTtlSeconds: cacheSettings.SEARCH_CACHE_TTL,
      extractionTtlSeconds: cacheSettings.EXTRACTION_CACHE_TTL,
      aiTtlSeconds: cacheSettings.AI_CACHE_TTL,
      categoryTtlSeconds: {
        searchProblems: env.CACHE_TTL_SEARCH_PROBLEMS,
        searchGeneral: env.CACHE_TTL_SEARCH_GENERAL,
        searchCompetitors: env.CACHE_TTL_SEARCH_COMPETITORS,
        searchPricing: env.CACHE_TTL_SEARCH_PRICING,
        searchTimeSensitive: env.CACHE_TTL_SEARCH_TIME_SENSITIVE,
        extractionCommunity: env.CACHE_TTL_EXTRACTION_COMMUNITY,
        extractionArticle: env.CACHE_TTL_EXTRACTION_ARTICLE,
        extractionDocumentation: env.CACHE_TTL_EXTRACTION_DOCUMENTATION,
        extractionPricing: env.CACHE_TTL_EXTRACTION_PRICING,
      },
    },
    lock: {
      ttlSeconds: env.CACHE_LOCK_TTL_SECONDS,
      waitTimeoutMs: env.CACHE_LOCK_WAIT_TIMEOUT_MS,
      pollIntervalMs: env.CACHE_LOCK_POLL_INTERVAL_MS,
    },
    progressMinIntervalMs: env.PROGRESS_MIN_INTERVAL_MS,
    secrets: {
      workerSecret: env.PIPELINE_WORKER_SECRET,
      cacheAdminSecret: env.CACHE_ADMIN_SECRET,
    },
    scopeLimits: { ...scopeLimitsProvider.getLimits("standard") },
  };
}
