import type { SourceType } from "@problem-hunter/contracts";
import type { PipelineSettings } from "../pipeline-settings.ts";

/** Cache_Category values (Decision D10): the named expiry classes of the search and extraction caches. */
export const CACHE_CATEGORIES = [
  "search_problems",
  "search_general",
  "search_competitors",
  "search_pricing",
  "search_time_sensitive",
  "extraction_community_post",
  "extraction_article",
  "extraction_documentation",
  "extraction_pricing",
  /** AI analyses use AI_CACHE_TTL (72 hours by default). */
  "ai_analysis",
] as const;

export type CacheCategory = (typeof CACHE_CATEGORIES)[number];

/** Default category of a search when the caller supplies none. */
export function defaultSearchCategory(): CacheCategory {
  return "search_general";
}

/** Community-like Source_Types default to "community_post"; everything else to "article". */
export function defaultExtractionCategory(sourceType: SourceType): CacheCategory {
  return sourceType === "community" ||
    sourceType === "tech_community" ||
    sourceType === "developer_issues"
    ? "extraction_community_post"
    : "extraction_article";
}

/**
 * TTL in seconds for a category, read from the settings parsed from the environment.
 * Total over CACHE_CATEGORIES: the `Record` type makes a missing category a compile error.
 */
export function ttlSecondsFor(category: CacheCategory, settings: PipelineSettings): number {
  const ttl = settings.cache.categoryTtlSeconds;
  const byCategory: Readonly<Record<CacheCategory, number>> = {
    search_problems: ttl.searchProblems,
    search_general: ttl.searchGeneral,
    search_competitors: ttl.searchCompetitors,
    search_pricing: ttl.searchPricing,
    search_time_sensitive: ttl.searchTimeSensitive,
    extraction_community_post: ttl.extractionCommunity,
    extraction_article: ttl.extractionArticle,
    extraction_documentation: ttl.extractionDocumentation,
    extraction_pricing: ttl.extractionPricing,
    ai_analysis: settings.cache.aiTtlSeconds,
  };
  return byCategory[category];
}
