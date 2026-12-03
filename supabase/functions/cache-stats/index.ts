import { z } from "zod";
import {
  isInternalSecretValid,
  makePipelineComposition,
  type CacheDailyMetric,
  type CacheKind,
  type PipelineComposition,
} from "../research/mod.ts";

/** The slice of the pipeline composition this route uses. */
export type CacheStatsComposition = Pick<PipelineComposition, "cache"> & {
  readonly settings: {
    readonly secrets: Pick<PipelineComposition["settings"]["secrets"], "cacheAdminSecret">;
  };
};

/** Identifiers and kinds only; never a secret, a header, or error text. */
export interface CacheStatsLogEntry {
  readonly event: "cache_stats_failed";
}

export interface CacheStatsHandlerOptions {
  readonly now?: () => Date;
  readonly log?: (entry: CacheStatsLogEntry) => void;
}

const CACHE_KINDS: readonly CacheKind[] = ["search", "extraction", "ai_analysis"];
const MAX_RANGE_DAYS = 90;
const DEFAULT_RANGE_DAYS = 30;
const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const RESPONSE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

// No CORS header is ever sent: browsers are not callers of this route (21.7).
function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...RESPONSE_HEADERS, ...extra },
  });
}

function defaultLog(entry: CacheStatsLogEntry): void {
  console.error(JSON.stringify(entry));
}

const DaySchema = z
  .string()
  .regex(DAY_PATTERN)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
  });

/** Only `from` and `to` (UTC days) are accepted; anything else is rejected. */
const QuerySchema = z.strictObject({ from: DaySchema.optional(), to: DaySchema.optional() });

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Resolves the requested range, defaulting to the last 30 days ending today (UTC).
 * Returns null when the range is malformed, inverted, or longer than 90 days (18.2).
 */
function resolveRange(url: URL, now: Date): { from: Date; to: Date } | null {
  const params: Record<string, string> = {};
  for (const [name, value] of url.searchParams) {
    if (name in params) return null;
    params[name] = value;
  }
  const parsed = QuerySchema.safeParse(params);
  if (!parsed.success) return null;
  const to = new Date(`${parsed.data.to ?? utcDay(now)}T00:00:00.000Z`);
  const from =
    parsed.data.from === undefined
      ? new Date(to.getTime() - DEFAULT_RANGE_DAYS * DAY_MS)
      : new Date(`${parsed.data.from}T00:00:00.000Z`);
  const spanMs = to.getTime() - from.getTime();
  if (spanMs < 0 || spanMs > MAX_RANGE_DAYS * DAY_MS) return null;
  return { from, to };
}

function sumHitsByKind(metrics: readonly CacheDailyMetric[]): Record<CacheKind, number> {
  const hits: Record<CacheKind, number> = { search: 0, extraction: 0, ai_analysis: 0 };
  for (const metric of metrics) hits[metric.kind] += metric.hits;
  return hits;
}

/**
 * `cache-stats`: GET only, authorized solely by the cache administration Internal_Secret
 * (Requirement 21.2). A user JWT, anonymous credential, or publishable key grants nothing:
 * no Authorization header is ever read.
 */
export function makeCacheStatsHandler(
  composition: CacheStatsComposition,
  options: CacheStatsHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? defaultLog;
  const { cache, settings } = composition;
  return async (req) => {
    try {
      // Authorization precedes the method check, the query, and every table read (21.2).
      if (
        !isInternalSecretValid(req.headers.get("x-admin-secret"), settings.secrets.cacheAdminSecret)
      ) {
        return json({ code: "FORBIDDEN", message: "Forbidden." }, 403);
      }
      if (req.method !== "GET") {
        return json({ code: "METHOD_NOT_ALLOWED", message: "Only GET is supported." }, 405, {
          Allow: "GET",
        });
      }
      const range = resolveRange(new URL(req.url), now());
      if (range === null) {
        return json(
          { code: "VALIDATION_FAILED", message: "The request could not be validated." },
          400,
        );
      }
      const [stats, daily] = await Promise.all([
        cache.getStats(),
        cache.getDailyMetrics(range.from, range.to),
      ]);
      return json(
        {
          range: { from: utcDay(range.from), to: utcDay(range.to) },
          kinds: CACHE_KINDS.map((kind) => ({
            kind,
            entryCount: stats[kind].entryCount,
            expiredCount: stats[kind].expiredCount,
            totalHitCount: stats[kind].totalHitCount,
          })),
          daily: daily.map((metric) => ({
            day: metric.day,
            kind: metric.kind,
            hits: metric.hits,
            misses: metric.misses,
            stores: metric.stores,
          })),
          // An estimate of external requests that cache hits avoided; never a monetary value (18.3).
          estimatedSavings: {
            isEstimate: true,
            unit: "avoided_external_requests",
            note: "Estimate: each cache hit is counted as one avoided external request.",
            byKind: sumHitsByKind(daily),
          },
        },
        200,
      );
    } catch {
      log({ event: "cache_stats_failed" });
      return json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500);
    }
  };
}

if (import.meta.main) {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  Deno.serve((req) => {
    try {
      handler ??= makeCacheStatsHandler(
        makePipelineComposition(Deno.env.toObject(), (url, init) => fetch(url, init)),
      );
    } catch {
      // Misconfiguration is reported without detail; names are logged by the composition root.
      return Promise.resolve(
        json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500),
      );
    }
    return handler(req);
  });
}
