import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import { buildEconomicDataCacheKey } from "../cache/cache-key.ts";
import type { CacheManager } from "../cache/cache-manager.ts";
import type {
  EconomicDataProvider,
  IndicatorObservation,
} from "../ports/economic-data-provider.ts";
import type { ProgressReporter } from "../ports/progress-reporter.ts";
import type { ResearchPool } from "../ports/research-pool.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";

export interface EconomicDataFacadeDeps {
  readonly provider: EconomicDataProvider;
  readonly cacheManager: CacheManager;
  readonly pool: ResearchPool;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
  readonly sessionId: string;
  readonly scopeLimits: ScopeLimits;
  readonly providerConfigVersion: string;
  readonly stage: ResearchStage;
}

/**
 * Economic_Data_Facade (Requirement 17.4, INT-8, Decision D19). Results are stored in
 * `search_cache` under the `world_bank` provider (the key has no Source_Type component) with
 * the `extraction_documentation` ("official documentation") category, whose TTL setting is
 * the 30-day value. Every observation becomes an `official_statistics` Pool_Source.
 * World Bank requests are keyless public reads and consume no query budget.
 */
export function makeEconomicDataFacade(deps: EconomicDataFacadeDeps): EconomicDataProvider {
  return {
    async getIndicator(request) {
      const cacheKey = await buildEconomicDataCacheKey({
        indicatorCode: request.indicatorCode,
        codes: request.codes,
        startYear: request.startYear,
        endYear: request.endYear,
        providerConfigVersion: deps.providerConfigVersion,
      });
      const { value: observations, servedFromCache } = await deps.cacheManager.getOrCompute<
        IndicatorObservation[]
      >(
        "search",
        cacheKey,
        "extraction_documentation",
        { isComplete: (value) => value.length > 0 },
        // Provider errors propagate unchanged and are never cached (Requirement 17.6).
        () => deps.provider.getIndicator(request),
      );
      for (const observation of observations) {
        const canonical = canonicalizeUrl(observation.sourceUrl);
        if (!canonical.ok) continue;
        await deps.pool.addSource(
          deps.sessionId,
          {
            canonicalUrl: canonical.url,
            originalUrl: observation.sourceUrl,
            sourceType: "official_statistics",
            origin: "economic_data",
            provider: "world_bank",
            discoveredByStage: deps.stage,
            discoveryQuery: request.indicatorCode,
            reusedFromCache: servedFromCache,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          },
          deps.scopeLimits.maxSources,
        );
      }
      if (servedFromCache) await deps.progress.reportCountersChanged(deps.sessionId);
      return observations;
    },
  };
}
