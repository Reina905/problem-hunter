import { z } from "zod";
import type {
  CacheDailyMetric,
  CacheEntry,
  CacheInvalidation,
  CacheInvalidationCounts,
  CacheKind,
  CacheKindStats,
  CacheMetricEvent,
  CacheProvenance,
  CacheProvider,
} from "../application/ports/cache-provider.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const KINDS: readonly CacheKind[] = ["search", "extraction", "ai_analysis"];
const MAX_METRIC_RANGE_DAYS = 90;
const DAY_MS = 86_400_000;

/**
 * Defaults for columns the Port's `set` cannot always fill. Cache keys are digests, so
 * the original query and URL provider are not recoverable; analysis metadata comes from
 * the optional `CacheProvenance`.
 */
const SEARCH_ROW_PROVIDER = "cache";
const EXTRACTION_ROW_PROVIDER = "default";
const UNKNOWN = "unknown";

const SearchRowSchema = z.object({
  response: z.unknown(),
  category: z.string().nullable(),
  expires_at: z.string(),
});
const ExtractionRowSchema = z.object({
  extracted_content: z.string(),
  category: z.string().nullable(),
  expires_at: z.string(),
});
const AnalysisRowSchema = z.object({
  result: z.unknown(),
  category: z.string().nullable(),
  expires_at: z.string(),
});
const CountsSchema = z.object({
  search: z.number().int().nonnegative(),
  extraction: z.number().int().nonnegative(),
  ai_analysis: z.number().int().nonnegative(),
});
const StatsRowsSchema = z.array(
  z.object({
    kind: z.enum(["search", "extraction", "ai_analysis"]),
    entry_count: z.coerce.number().int().nonnegative(),
    expired_count: z.coerce.number().int().nonnegative(),
    total_hit_count: z.coerce.number().int().nonnegative(),
  }),
);
const DailyRowsSchema = z.array(
  z.object({
    day: z.string(),
    kind: z.enum(["search", "extraction", "ai_analysis"]),
    hits: z.number().int().nonnegative(),
    misses: z.number().int().nonnegative(),
    stores: z.number().int().nonnegative(),
  }),
);

export interface SupabaseCacheProviderOptions {
  /** `CACHE_MAX_ENTRIES`; eviction runs inside the same database function as the write. */
  readonly maxEntries: number;
}

/**
 * CacheProvider over the cache_* database functions (Decision ID6). Every call is one
 * parameterized function invocation touching cache tables only. Failures surface as
 * DatabaseError; row contents never appear in an error.
 */
export class SupabaseCacheProvider implements CacheProvider {
  readonly #client: RpcClient;
  readonly #maxEntries: number;

  constructor(client: RpcClient, options: SupabaseCacheProviderOptions) {
    if (!Number.isInteger(options.maxEntries) || options.maxEntries < 1) {
      throw new RangeError("maxEntries must be a positive integer");
    }
    this.#client = client;
    this.#maxEntries = options.maxEntries;
  }

  async get(kind: CacheKind, cacheKey: string): Promise<CacheEntry | null> {
    switch (kind) {
      case "search": {
        const row = this.#firstRow(
          "cache_get_search",
          SearchRowSchema,
          await callRpc(this.#client, "cache_get_search", { p_cache_key: cacheKey }),
        );
        return row === null ? null : this.#entry("cache_get_search", row.response, row);
      }
      case "extraction": {
        const row = this.#firstRow(
          "cache_get_extraction",
          ExtractionRowSchema,
          await callRpc(this.#client, "cache_get_extraction", {
            p_canonical_url: cacheKey,
            p_provider: EXTRACTION_ROW_PROVIDER,
          }),
        );
        if (row === null) return null;
        let value: unknown;
        try {
          value = JSON.parse(row.extracted_content);
        } catch {
          throw new DatabaseError("cache_get_extraction", null);
        }
        return this.#entry("cache_get_extraction", value, row);
      }
      case "ai_analysis": {
        const row = this.#firstRow(
          "cache_get_analysis",
          AnalysisRowSchema,
          await callRpc(this.#client, "cache_get_analysis", { p_cache_key: cacheKey }),
        );
        return row === null ? null : this.#entry("cache_get_analysis", row.result, row);
      }
    }
  }

  async set(
    kind: CacheKind,
    cacheKey: string,
    value: unknown,
    category: string,
    ttlSeconds: number,
    provenance?: CacheProvenance,
  ): Promise<void> {
    switch (kind) {
      case "search":
        await callRpc(this.#client, "cache_set_search", {
          p_cache_key: cacheKey,
          p_query: cacheKey,
          p_provider: SEARCH_ROW_PROVIDER,
          p_response: value,
          p_category: category,
          p_source_type: null,
          p_ttl_seconds: ttlSeconds,
          p_max_entries: this.#maxEntries,
        });
        return;
      case "extraction": {
        const serialized = JSON.stringify(value);
        const extracted = value as { contentHash?: unknown; url?: unknown } | null;
        await callRpc(this.#client, "cache_set_extraction", {
          p_canonical_url: cacheKey,
          p_provider: EXTRACTION_ROW_PROVIDER,
          p_extracted_content: serialized,
          p_content_hash:
            typeof extracted?.contentHash === "string"
              ? extracted.contentHash
              : await sha256Hex(serialized),
          p_original_url: typeof extracted?.url === "string" ? extracted.url : null,
          p_metadata: {},
          p_category: category,
          p_ttl_seconds: ttlSeconds,
          p_max_entries: this.#maxEntries,
        });
        return;
      }
      case "ai_analysis": {
        const analysis = value as { model?: unknown } | null;
        await callRpc(this.#client, "cache_set_analysis", {
          p_cache_key: cacheKey,
          p_agent_type: provenance?.agentType ?? category,
          p_model:
            provenance?.model ?? (typeof analysis?.model === "string" ? analysis.model : UNKNOWN),
          p_prompt_version: provenance?.promptVersion ?? UNKNOWN,
          p_output_schema_version: provenance?.outputSchemaVersion ?? null,
          p_scope_id: provenance?.scopeId ?? null,
          p_result: value,
          p_ttl_seconds: ttlSeconds,
          p_max_entries: this.#maxEntries,
        });
        return;
      }
    }
  }

  async acquireLock(cacheKey: string, lockOwner: string, ttlSeconds: number): Promise<boolean> {
    const data = await callRpc(this.#client, "acquire_cache_lock", {
      p_cache_key: cacheKey,
      p_lock_owner: lockOwner,
      p_ttl_seconds: ttlSeconds,
    });
    if (typeof data !== "boolean") throw new DatabaseError("acquire_cache_lock", null);
    return data;
  }

  async releaseLock(cacheKey: string, lockOwner: string): Promise<void> {
    await callRpc(this.#client, "release_cache_lock", {
      p_cache_key: cacheKey,
      p_lock_owner: lockOwner,
    });
  }

  async recordMetric(kind: CacheKind, event: CacheMetricEvent): Promise<void> {
    await callRpc(this.#client, "record_cache_metric", { p_kind: kind, p_event: event });
  }

  async invalidate(request: CacheInvalidation): Promise<CacheInvalidationCounts> {
    let name: string;
    let args: Record<string, unknown>;
    switch (request.mode) {
      case "key":
        name = "invalidate_cache_by_key";
        args = { p_kind: request.kind, p_cache_key: request.cacheKey };
        break;
      case "category":
        name = "invalidate_cache_by_category";
        args = { p_kind: request.kind, p_category: request.category };
        break;
      case "expired":
        name = "invalidate_cache_expired";
        args = { p_kind: request.kind };
        break;
      case "session_analyses":
        name = "invalidate_cache_by_session";
        args = { p_scope_id: request.scopeId };
        break;
    }
    const parsed = CountsSchema.safeParse(await callRpc(this.#client, name, args));
    if (!parsed.success) throw new DatabaseError(name, null);
    return parsed.data;
  }

  async getStats(): Promise<Readonly<Record<CacheKind, CacheKindStats>>> {
    const parsed = StatsRowsSchema.safeParse(await callRpc(this.#client, "cache_stats", {}));
    if (!parsed.success) throw new DatabaseError("cache_stats", null);
    const stats = {} as Record<CacheKind, CacheKindStats>;
    for (const kind of KINDS) {
      stats[kind] = { entryCount: 0, expiredCount: 0, totalHitCount: 0 };
    }
    for (const row of parsed.data) {
      stats[row.kind] = {
        entryCount: row.entry_count,
        expiredCount: row.expired_count,
        totalHitCount: row.total_hit_count,
      };
    }
    return stats;
  }

  async getDailyMetrics(from: Date, to: Date): Promise<readonly CacheDailyMetric[]> {
    if (to.getTime() - from.getTime() > MAX_METRIC_RANGE_DAYS * DAY_MS) {
      throw new RangeError("Metric range exceeds 90 days");
    }
    const parsed = DailyRowsSchema.safeParse(
      await callRpc(this.#client, "cache_daily_metrics", {
        p_from: from.toISOString().slice(0, 10),
        p_to: to.toISOString().slice(0, 10),
      }),
    );
    if (!parsed.success) throw new DatabaseError("cache_daily_metrics", null);
    return parsed.data.map((row) => ({
      day: row.day,
      kind: row.kind,
      hits: row.hits,
      misses: row.misses,
      stores: row.stores,
    }));
  }

  /** TABLE-returning functions yield an array; an empty array is a miss. */
  #firstRow<S extends z.ZodType>(operation: string, schema: S, data: unknown): z.infer<S> | null {
    if (!Array.isArray(data)) throw new DatabaseError(operation, null);
    if (data.length === 0) return null;
    const parsed = schema.safeParse(data[0]);
    if (!parsed.success) throw new DatabaseError(operation, null);
    return parsed.data;
  }

  #entry(
    operation: string,
    value: unknown,
    row: { readonly category: string | null; readonly expires_at: string },
  ): CacheEntry {
    const expiresAt = new Date(row.expires_at);
    if (row.category === null || Number.isNaN(expiresAt.getTime())) {
      throw new DatabaseError(operation, null);
    }
    return { value, category: row.category, expiresAt };
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
