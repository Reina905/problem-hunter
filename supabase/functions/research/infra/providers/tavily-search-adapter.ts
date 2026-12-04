import { z } from "zod";
import type { Clock } from "../../application/ports/clock.ts";
import {
  type SearchProvider,
  type SearchRequest,
  SearchRequestSchema,
  type SearchResult,
} from "../../application/ports/search-provider.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import { ProviderError } from "../../application/provider-error.ts";
import { systemClock } from "../system-clock.ts";
import { TAVILY_COUNTRY_BY_CODE } from "./country-codes.ts";
import type { createGuardedHttpClient } from "./http-client.ts";
import { classifyHttpFailure } from "./http-status-classifier.ts";
import { stripControlCharacters, truncateText } from "./normalize-text.ts";
import { isUrlInSourceType, SOURCE_CATALOG } from "./source-catalog.ts";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const PROVIDER = "tavily";
const OPERATION = "search";
const MAX_TITLE_CHARS = 300;
const MAX_SNIPPET_CHARS = 2000;

/** Only the fields the Adapter reads. Unknown provider fields are ignored. */
const TavilySearchResponseSchema = z.object({
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      content: z.string(),
      raw_content: z.string().nullish(),
      score: z.number().nullish(),
      published_date: z.string().nullish(),
    }),
  ),
});

/** Tavily's summary, then as much of the page text as fits: quotes must come from what is here. */
function snippetText(item: {
  readonly content: string;
  readonly raw_content?: string | null;
}): string {
  const raw = item.raw_content?.trim() ?? "";
  if (raw === "" || raw.includes(item.content.trim())) return raw === "" ? item.content : raw;
  return `${item.content}\n${raw}`;
}

export type GuardedHttpClient = ReturnType<typeof createGuardedHttpClient>;

/**
 * SearchProvider backed by Tavily. One provider request per call: no retry, no cache,
 * no fallback on an empty result, no substitution of one Source_Type for another.
 * The Country_Code only biases Tavily's ranking; it is never reported as result origin.
 */
export function makeTavilySearchAdapter(
  config: ProviderConfiguration["search"],
  guardedClient: GuardedHttpClient,
  options: { readonly clock?: Clock } = {},
): SearchProvider {
  const clock = options.clock ?? systemClock;

  return {
    async search(input: SearchRequest): Promise<SearchResult[]> {
      const parsed = SearchRequestSchema.safeParse(input);
      if (!parsed.success) {
        throw new ProviderError({
          code: "INVALID_REQUEST",
          provider: PROVIDER,
          operation: OPERATION,
        });
      }
      const request = parsed.data;

      let country: string | undefined;
      if (request.countryCode !== undefined) {
        country = Object.hasOwn(TAVILY_COUNTRY_BY_CODE, request.countryCode)
          ? TAVILY_COUNTRY_BY_CODE[request.countryCode]
          : undefined;
        if (country === undefined) {
          throw new ProviderError({
            code: "INVALID_REQUEST",
            provider: PROVIDER,
            operation: OPERATION,
          });
        }
      }

      const domains = SOURCE_CATALOG[request.sourceType].domains;
      // The page text comes back with each result. Community pages (Reddit, Quora) often refuse a
      // separate extraction, so without it the agents only see a one-line summary and cannot quote
      // what people actually wrote. include_answer and include_images stay off.
      const body: Record<string, unknown> = {
        query: request.query,
        include_raw_content: "text",
        search_depth: request.searchDepth,
        max_results: request.maxResults,
      };
      if (domains.length > 0) body.include_domains = [...domains];
      if (country !== undefined) body.country = country;

      const response = await guardedClient.requestJson(
        TAVILY_SEARCH_URL,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify(body),
        },
        PROVIDER,
        OPERATION,
      );

      if (response.status < 200 || response.status >= 300) {
        throw new ProviderError({
          ...classifyHttpFailure(response.status, response.headers),
          provider: PROVIDER,
          operation: OPERATION,
        });
      }

      const validated = TavilySearchResponseSchema.safeParse(response.json);
      if (!validated.success) {
        throw new ProviderError({
          code: "INVALID_RESPONSE",
          provider: PROVIDER,
          operation: OPERATION,
          cause: validated.error,
        });
      }

      const retrievedAt = clock.now().toISOString();
      const seen = new Set<string>();
      const results: SearchResult[] = [];
      for (const item of validated.data.results) {
        if (results.length >= request.maxResults) break;
        let url: URL;
        try {
          url = new URL(item.url);
        } catch {
          continue;
        }
        if (!isUrlInSourceType(url, request.sourceType)) continue;
        if (seen.has(item.url)) continue;
        seen.add(item.url);

        const result: SearchResult = {
          url: item.url,
          host: url.hostname.toLowerCase(),
          title: truncateText(stripControlCharacters(item.title), MAX_TITLE_CHARS).text,
          snippet: truncateText(stripControlCharacters(snippetText(item)), MAX_SNIPPET_CHARS).text,
          sourceType: request.sourceType,
          provider: PROVIDER,
          retrievedAt,
          ...(typeof item.score === "number" ? { relevanceScore: item.score } : {}),
          ...publishedAtOf(item.published_date),
        };
        results.push(result);
      }
      return results;
    },
  };
}

/** Tavily reports an RFC 2822 style date; keep it only when it parses to a valid instant. */
function publishedAtOf(value: string | null | undefined): { publishedAt?: string } {
  if (value === null || value === undefined) return {};
  const time = Date.parse(value);
  return Number.isNaN(time) ? {} : { publishedAt: new Date(time).toISOString() };
}
