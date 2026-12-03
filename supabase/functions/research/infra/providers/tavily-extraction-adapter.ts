import { z } from "zod";

import { ProviderError } from "../../application/provider-error.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import {
  ExtractionRequestSchema,
  type ExtractedContent,
  type ExtractionProvider,
  type ExtractionRequest,
} from "../../application/ports/extraction-provider.ts";
import type { createGuardedHttpClient } from "./http-client.ts";
import { classifyHttpFailure } from "./http-status-classifier.ts";
import { stripControlCharacters, truncateText } from "./normalize-text.ts";
import { isAcceptableExtractionUrl } from "./url-guard.ts";

const EXTRACT_URL = "https://api.tavily.com/extract";
const OPERATION = "extract";

/**
 * Local shape of the Tavily Extract response. Only the fields this Adapter reads
 * are declared; Tavily's extra fields (images, favicon, usage, request_id) are
 * tolerated and dropped.
 */
const TavilyExtractResponseSchema = z.object({
  results: z.array(z.object({ url: z.string(), raw_content: z.string() })),
  failed_results: z.array(z.object({ url: z.string(), error: z.string().optional() })),
});

type GuardedClient = ReturnType<typeof createGuardedHttpClient>;

export interface TavilyExtractionAdapterOptions {
  /** Injectable clock for deterministic `extractedAt` values. */
  readonly now?: () => Date;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Tavily may echo a normalized form of the URL (for example a trailing slash). */
function sameUrl(requested: string, echoed: string): boolean {
  if (requested === echoed) return true;
  try {
    return new URL(requested).href === new URL(echoed).href;
  } catch {
    return false;
  }
}

/**
 * ExtractionProvider backed by Tavily Extract. The target URL is never fetched
 * by the backend: the URL_Guard judges its literal form and Tavily retrieves it.
 */
export function makeTavilyExtractionAdapter(
  config: ProviderConfiguration,
  guardedClient: GuardedClient,
  options: TavilyExtractionAdapterOptions = {},
): ExtractionProvider {
  const now = options.now ?? (() => new Date());

  return {
    async extract(request: ExtractionRequest): Promise<ExtractedContent> {
      const rawUrl: unknown = (request as { url?: unknown } | null | undefined)?.url;
      if (typeof rawUrl !== "string" || !isAcceptableExtractionUrl(rawUrl)) {
        throw new ProviderError({ code: "UNSAFE_URL", provider: "tavily", operation: OPERATION });
      }
      const parsedRequest = ExtractionRequestSchema.safeParse(request);
      if (!parsedRequest.success) {
        throw new ProviderError({
          code: "INVALID_REQUEST",
          provider: "tavily",
          operation: OPERATION,
        });
      }
      const requestedUrl = parsedRequest.data.url;
      const host = new URL(requestedUrl).hostname.toLowerCase();

      const response = await guardedClient.requestJson(
        EXTRACT_URL,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.search.apiKey}`,
          },
          body: JSON.stringify({ urls: [requestedUrl], include_images: false }),
        },
        "tavily",
        OPERATION,
      );

      if (response.status < 200 || response.status >= 300) {
        const failure = classifyHttpFailure(response.status, response.headers);
        throw new ProviderError({
          code: failure.code,
          provider: "tavily",
          operation: OPERATION,
          ...(failure.retryAfterSeconds === undefined
            ? {}
            : { retryAfterSeconds: failure.retryAfterSeconds }),
        });
      }

      const parsed = TavilyExtractResponseSchema.safeParse(response.json);
      if (!parsed.success) {
        throw new ProviderError({
          code: "INVALID_RESPONSE",
          provider: "tavily",
          operation: OPERATION,
          cause: parsed.error,
        });
      }

      const succeeded = parsed.data.results.find((entry) => sameUrl(requestedUrl, entry.url));
      if (succeeded === undefined) {
        const failed = parsed.data.failed_results.some((entry) => sameUrl(requestedUrl, entry.url));
        throw new ProviderError({
          code: failed ? "CONTENT_BLOCKED" : "INVALID_RESPONSE",
          provider: "tavily",
          operation: OPERATION,
        });
      }

      const stripped = stripControlCharacters(succeeded.raw_content);
      if (stripped.trim().length === 0) {
        throw new ProviderError({
          code: "CONTENT_BLOCKED",
          provider: "tavily",
          operation: OPERATION,
        });
      }
      const { text, truncated } = truncateText(stripped, config.extraction.maxContentChars);

      return {
        url: requestedUrl,
        host,
        text,
        contentHash: await sha256Hex(text),
        truncated,
        provider: "tavily",
        extractedAt: now().toISOString(),
      };
    },
  };
}
