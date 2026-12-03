import type {
  CacheEntry,
  CacheKind,
  CacheProvenance,
  CacheProvider,
} from "../ports/cache-provider.ts";
import type { Clock } from "../ports/clock.ts";
import type { IdGenerator } from "../ports/id-generator.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import { type CacheCategory, ttlSecondsFor } from "./cache-category.ts";

/** A structured log entry. Carries identifiers and kinds only, never cached or fetched values. */
export interface CacheLogEntry {
  readonly event: "cache_storage_error" | "cache_stale_shape" | "cache_release_failed";
  readonly operation:
    "get" | "set" | "acquire_lock" | "release_lock" | "record_metric" | "validate";
  readonly kind: CacheKind;
  readonly cacheKey: string;
}

/** Structural subset of a Zod schema, so the application layer needs no schema library import. */
export interface CacheValueSchema<T> {
  safeParse(
    value: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false };
}

export interface CacheManagerDeps {
  readonly cache: CacheProvider;
  readonly clock: Clock;
  /** Supplies lock owner tokens. */
  readonly ids: IdGenerator;
  readonly settings: PipelineSettings;
  /** Injected so tests run without real timers. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly log: (entry: CacheLogEntry) => void;
}

export interface GetOrComputeOptions<T> {
  /** Honored only when `CACHE_REFRESH_ENABLED` is true. */
  readonly refresh?: boolean;
  /** A cached value failing this schema is treated as a miss. */
  readonly schema?: CacheValueSchema<T>;
  /** A fetched value for which this returns false is returned but never stored. */
  readonly isComplete?: (value: T) => boolean;
  /** Stored with the entry (for example the session scope of an AI analysis). */
  readonly provenance?: CacheProvenance;
}

export interface CacheManager {
  /**
   * Miss -> try lock -> double-checked read -> poll on lost race -> fetcher -> store -> release.
   * `fetcher` runs at most once per logical miss and never inside a transaction opened by the
   * Cache_Manager (each CacheProvider call is its own statement; INT-7). Throws
   * `CacheWaitTimeoutError` after `CACHE_LOCK_WAIT_TIMEOUT_MS` without calling `fetcher`.
   */
  getOrCompute<T>(
    kind: CacheKind,
    cacheKey: string,
    category: CacheCategory,
    options: GetOrComputeOptions<T>,
    fetcher: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly servedFromCache: boolean }>;
}

export class CacheWaitTimeoutError extends Error {
  readonly cacheKey: string;
  constructor(cacheKey: string) {
    super("Timed out waiting for another request to finish the same cache computation");
    this.name = "CacheWaitTimeoutError";
    this.cacheKey = cacheKey;
  }
}

export function makeCacheManager(deps: CacheManagerDeps): CacheManager {
  function safeLog(entry: CacheLogEntry): void {
    try {
      deps.log(entry);
    } catch {
      // Logging must never fail the caller.
    }
  }

  /** Storage error or invalid shape yields null (a miss). */
  async function readValid<T>(
    kind: CacheKind,
    cacheKey: string,
    schema: CacheValueSchema<T> | undefined,
  ): Promise<{ readonly value: T } | null> {
    let entry: CacheEntry | null;
    try {
      entry = await deps.cache.get(kind, cacheKey);
    } catch {
      safeLog({ event: "cache_storage_error", operation: "get", kind, cacheKey });
      return null;
    }
    if (entry === null) return null;
    if (schema === undefined) return { value: entry.value as T };
    const parsed = schema.safeParse(entry.value);
    if (!parsed.success) {
      safeLog({ event: "cache_stale_shape", operation: "validate", kind, cacheKey });
      return null;
    }
    return { value: parsed.data };
  }

  async function metric(
    kind: CacheKind,
    cacheKey: string,
    event: "hit" | "miss" | "store",
  ): Promise<void> {
    try {
      await deps.cache.recordMetric(kind, event);
    } catch {
      safeLog({ event: "cache_storage_error", operation: "record_metric", kind, cacheKey });
    }
  }

  async function getOrCompute<T>(
    kind: CacheKind,
    cacheKey: string,
    category: CacheCategory,
    options: GetOrComputeOptions<T>,
    fetcher: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly servedFromCache: boolean }> {
    if (!deps.settings.cache.enabled) {
      return { value: await fetcher(), servedFromCache: false };
    }
    const refreshing = deps.settings.cache.refreshEnabled && options.refresh === true;

    async function tryServe(): Promise<{ value: T; servedFromCache: true } | null> {
      if (refreshing) return null;
      const hit = await readValid(kind, cacheKey, options.schema);
      if (hit === null) return null;
      await metric(kind, cacheKey, "hit");
      return { value: hit.value, servedFromCache: true };
    }

    const first = await tryServe();
    if (first !== null) return first;

    const deadline = deps.clock.now().getTime() + deps.settings.lock.waitTimeoutMs;
    for (;;) {
      const lockOwner = deps.ids.nextId();
      let acquired: boolean;
      try {
        acquired = await deps.cache.acquireLock(cacheKey, lockOwner, deps.settings.lock.ttlSeconds);
      } catch {
        // Locking unavailable: degrade to an uncached, unlocked fetch rather than fail the stage.
        safeLog({ event: "cache_storage_error", operation: "acquire_lock", kind, cacheKey });
        await metric(kind, cacheKey, "miss");
        return { value: await fetcher(), servedFromCache: false };
      }

      if (acquired) {
        try {
          const doubleChecked = await tryServe();
          if (doubleChecked !== null) return doubleChecked;
          await metric(kind, cacheKey, "miss");
          // A thrown fetcher error propagates before any write, so failures are never stored.
          const value = await fetcher();
          if (options.isComplete === undefined || options.isComplete(value)) {
            try {
              await deps.cache.set(
                kind,
                cacheKey,
                value,
                category,
                ttlSecondsFor(category, deps.settings),
                options.provenance,
              );
              await metric(kind, cacheKey, "store");
            } catch {
              safeLog({ event: "cache_storage_error", operation: "set", kind, cacheKey });
            }
          }
          return { value, servedFromCache: false };
        } finally {
          try {
            await deps.cache.releaseLock(cacheKey, lockOwner);
          } catch {
            // The lock expires on its own; never mask the fetcher's outcome.
            safeLog({ event: "cache_release_failed", operation: "release_lock", kind, cacheKey });
          }
        }
      }

      if (deps.clock.now().getTime() >= deadline) throw new CacheWaitTimeoutError(cacheKey);
      await deps.sleep(deps.settings.lock.pollIntervalMs);
      const served = await tryServe();
      if (served !== null) return served;
    }
  }

  return { getOrCompute };
}
