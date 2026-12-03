import { buildExtractionCacheKey } from "../cache/cache-key.ts";
import { defaultExtractionCategory } from "../cache/cache-category.ts";
import type { CacheManager } from "../cache/cache-manager.ts";
import type { BudgetEnforcer } from "../budget-enforcer.ts";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  type ExtractedContent,
  ExtractedContentSchema,
  type ExtractionProvider,
  type ExtractionRequest,
  ExtractionRequestSchema,
} from "../ports/extraction-provider.ts";
import type { Clock } from "../ports/clock.ts";
import type { ProgressReporter } from "../ports/progress-reporter.ts";
import type { ResearchPool } from "../ports/research-pool.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError } from "../provider-error.ts";

const EXTRACTION_PROVIDER_NAME = "tavily";

export interface ExtractionFacadeDeps {
  /** The wrapped Spec 03 provider. Its errors pass through unchanged and are never retried. */
  readonly provider: ExtractionProvider;
  readonly cacheManager: CacheManager;
  readonly budget: BudgetEnforcer;
  readonly pool: ResearchPool;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
  /** The Spec 03 URL_Guard (`isAcceptableExtractionUrl`), injected because it lives in infra. */
  readonly isAcceptableUrl: (url: string) => boolean;
  readonly clock: Clock;
  readonly sessionId: string;
  readonly scopeLimits: ScopeLimits;
  readonly stage: ResearchStage;
}

function unsafeUrl(): ProviderError {
  return new ProviderError({
    code: "UNSAFE_URL",
    provider: EXTRACTION_PROVIDER_NAME,
    operation: "extract",
  });
}

/** Host of a canonical URL (no credentials or default port by construction). */
function hostOfCanonical(canonicalUrl: string): string {
  const match = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/.exec(canonicalUrl);
  return match?.[1] ?? canonicalUrl;
}

/**
 * Extraction_Facade (Requirement 17.2): URL_Guard and canonicalizer, pooled content before any
 * cache read (14.6), cache, deduplicate, reserve an extraction unit inside the fetcher, call the
 * provider, attach the content to the pool.
 */
export function makeExtractionFacade(deps: ExtractionFacadeDeps): ExtractionProvider {
  return {
    async extract(request: ExtractionRequest): Promise<ExtractedContent> {
      const parsed = ExtractionRequestSchema.parse(request);
      // 13.10: the guard runs first; a rejected URL never reaches the pool, cache, or budget.
      if (!deps.isAcceptableUrl(parsed.url)) throw unsafeUrl();
      const canonical = canonicalizeUrl(parsed.url);
      if (!canonical.ok) throw unsafeUrl();
      const canonicalUrl = canonical.url;

      const pooled = await deps.pool.getByCanonicalUrl(deps.sessionId, canonicalUrl);
      if (pooled !== null && pooled.extractedContent !== null && pooled.contentHash !== null) {
        // The Port stores no extraction timestamp, so the pooled read reports the read time.
        return {
          url: pooled.originalUrl,
          host: hostOfCanonical(canonicalUrl),
          text: pooled.extractedContent,
          contentHash: pooled.contentHash,
          truncated: pooled.contentTruncated,
          provider: EXTRACTION_PROVIDER_NAME,
          extractedAt: deps.clock.now().toISOString(),
        };
      }

      const cacheKey = await buildExtractionCacheKey(canonicalUrl, EXTRACTION_PROVIDER_NAME);
      const { value: content, servedFromCache } = await deps.cacheManager.getOrCompute(
        "extraction",
        cacheKey,
        defaultExtractionCategory(pooled?.sourceType ?? "web"),
        { schema: ExtractedContentSchema },
        async () => {
          // Throws BudgetExceededError before any request is sent; the reservation is never released.
          await deps.budget.reserve(deps.sessionId, "extraction", deps.scopeLimits.maxExtractions);
          return deps.provider.extract(parsed);
        },
      );

      let known = pooled;
      if (known === null) {
        const added = await deps.pool.addSource(
          deps.sessionId,
          {
            canonicalUrl,
            originalUrl: parsed.url,
            sourceType: "web",
            origin: "extraction",
            provider: content.provider,
            discoveredByStage: deps.stage,
            discoveryQuery: null,
            reusedFromCache: servedFromCache,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          },
          deps.scopeLimits.maxSources,
        );
        // At the maxSources cap the content is returned but cannot be pooled (12.5).
        known = "source" in added ? added.source : null;
      }
      if (known !== null) {
        await deps.pool.attachContent(deps.sessionId, canonicalUrl, {
          text: content.text,
          contentHash: content.contentHash,
          truncated: content.truncated,
        });
      }
      try {
        await deps.progress.reportCountersChanged(deps.sessionId);
      } catch {
        // Progress publication is best-effort and must not fail a completed extraction.
      }
      return content;
    },
  };
}
