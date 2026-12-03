import { z } from "zod";
import { buildSearchCacheKey } from "../cache/cache-key.ts";
import { defaultSearchCategory } from "../cache/cache-category.ts";
import type { CacheManager } from "../cache/cache-manager.ts";
import type { BudgetEnforcer } from "../budget-enforcer.ts";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import type { ProgressReporter } from "../ports/progress-reporter.ts";
import type { ResearchPool } from "../ports/research-pool.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import {
  type SearchProvider,
  type SearchRequest,
  SearchRequestSchema,
  type SearchResult,
  SearchResultSchema,
} from "../ports/search-provider.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";

const SEARCH_PROVIDER_NAME = "tavily";
const SearchResultListSchema = z.array(SearchResultSchema);

export interface SearchFacadeDeps {
  /** The wrapped Spec 03 provider. Its errors pass through unchanged and are never retried. */
  readonly provider: SearchProvider;
  readonly cacheManager: CacheManager;
  readonly budget: BudgetEnforcer;
  readonly pool: ResearchPool;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
  readonly sessionId: string;
  readonly region: string;
  readonly languages: readonly string[];
  readonly scopeLimits: ScopeLimits;
  readonly providerConfigVersion: string;
  readonly stage: ResearchStage;
}

/**
 * Search_Facade (Requirement 17.1): validate, cache, deduplicate, reserve a query unit inside
 * the fetcher (so cache hits and waiters spend nothing), call the provider, pool the results.
 * Only results that are Pool_Sources are returned (14.7).
 */
export function makeSearchFacade(deps: SearchFacadeDeps): SearchProvider {
  return {
    async search(request: SearchRequest): Promise<SearchResult[]> {
      // Validation errors surface before any cache, budget, or provider work.
      const parsed = SearchRequestSchema.parse(request);
      const cacheKey = await buildSearchCacheKey({
        query: parsed.query,
        region: deps.region,
        languages: deps.languages,
        searchDepth: parsed.searchDepth,
        sourceType: parsed.sourceType,
        maxResults: parsed.maxResults,
        ...(parsed.countryCode === undefined ? {} : { countryCode: parsed.countryCode }),
        provider: SEARCH_PROVIDER_NAME,
        providerConfigVersion: deps.providerConfigVersion,
      });
      const { value: results, servedFromCache } = await deps.cacheManager.getOrCompute(
        "search",
        cacheKey,
        defaultSearchCategory(),
        { schema: SearchResultListSchema },
        async () => {
          // Throws BudgetExceededError before any request is sent; the reservation is never released.
          await deps.budget.reserve(deps.sessionId, "query", deps.scopeLimits.maxQueries);
          return deps.provider.search(parsed);
        },
      );
      const pooled: SearchResult[] = [];
      for (const result of results) {
        const canonical = canonicalizeUrl(result.url);
        if (!canonical.ok) continue; // 14.8: ignored, not an error
        const added = await deps.pool.addSource(
          deps.sessionId,
          {
            canonicalUrl: canonical.url,
            originalUrl: result.url,
            sourceType: result.sourceType,
            origin: "search",
            provider: result.provider,
            discoveredByStage: deps.stage,
            discoveryQuery: parsed.query,
            reusedFromCache: servedFromCache,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          },
          deps.scopeLimits.maxSources,
        );
        if ("source" in added) pooled.push(result);
      }
      try {
        await deps.progress.reportCountersChanged(deps.sessionId);
      } catch {
        // Progress publication is best-effort and must not fail a completed search.
      }
      return pooled;
    },
  };
}
