import type { ResearchCoreEnv } from "@problem-hunter/contracts";
import type { ScopeLimits } from "./ports/scope-limits-provider.ts";

/** Plain data parsed once by the composition root; not a port. */
export interface ResearchCoreSettings {
  readonly anonymousSessionTtlSeconds: number;
  readonly userMaxActiveSessions: number;
  readonly anonymousMaxActiveSessions: number;
  readonly scopeLimits: ScopeLimits;
}

/** Maps validated `ResearchCoreEnvSchema` output to camelCase settings. Holds no fallback values. */
export function toResearchCoreSettings(env: ResearchCoreEnv): ResearchCoreSettings {
  return {
    anonymousSessionTtlSeconds: env.ANONYMOUS_SESSION_TTL_SECONDS,
    userMaxActiveSessions: env.USER_MAX_ACTIVE_SESSIONS,
    anonymousMaxActiveSessions: env.ANONYMOUS_MAX_ACTIVE_SESSIONS,
    scopeLimits: {
      maxSources: env.SCOPE_STANDARD_MAX_SOURCES,
      maxQueries: env.SCOPE_STANDARD_MAX_QUERIES,
      maxExtractions: env.SCOPE_STANDARD_MAX_EXTRACTIONS,
      maxAnalyses: env.SCOPE_STANDARD_MAX_ANALYSES,
      maxConcurrency: env.SCOPE_STANDARD_MAX_CONCURRENCY,
    },
  };
}
