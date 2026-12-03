export type CacheKind = "search" | "extraction" | "ai_analysis";

export type CacheMetricEvent = "hit" | "miss" | "store";

export interface CacheEntry<T = unknown> {
  readonly value: T;
  readonly category: string;
  readonly expiresAt: Date;
}

export interface CacheKindStats {
  readonly entryCount: number;
  readonly expiredCount: number;
  readonly totalHitCount: number;
}

export interface CacheDailyMetric {
  /** UTC day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly kind: CacheKind;
  readonly hits: number;
  readonly misses: number;
  readonly stores: number;
}

/** Exactly one mode per request, matching the `cache-invalidate` route. */
export type CacheInvalidation =
  | { readonly mode: "key"; readonly kind: CacheKind; readonly cacheKey: string }
  | { readonly mode: "category"; readonly kind: CacheKind; readonly category: string }
  | { readonly mode: "expired"; readonly kind: CacheKind | "all" }
  | { readonly mode: "session_analyses"; readonly scopeId: string };

/** Rows deleted per kind. Invalidation touches cache tables only, never evidence or locks of active holders. */
export type CacheInvalidationCounts = Readonly<Record<CacheKind, number>>;

/**
 * Optional provenance stored next to an entry. Only `ai_analysis` rows use it today:
 * `scopeId` ties an analysis to its research session so `session_analyses`
 * invalidation can find it. Cache keys are digests, so these values cannot be recovered
 * from the key.
 */
export interface CacheProvenance {
  /** Research session the entry belongs to (ai_analysis only). Must be a UUID in the database. */
  readonly scopeId?: string;
  readonly agentType?: string;
  readonly model?: string;
  readonly promptVersion?: string;
  readonly outputSchemaVersion?: string;
}
export interface CacheProvider {
  /** Returns null on a miss or an expired entry. Increments the hit count on a hit. */
  get(kind: CacheKind, cacheKey: string): Promise<CacheEntry | null>;
  set(
    kind: CacheKind,
    cacheKey: string,
    value: unknown,
    category: string,
    ttlSeconds: number,
    provenance?: CacheProvenance,
  ): Promise<void>;
  /** True only when the lock was acquired (absent, or expired and taken over). */
  acquireLock(cacheKey: string, lockOwner: string, ttlSeconds: number): Promise<boolean>;
  /** Deletes the lock only when both `cacheKey` and `lockOwner` match. */
  releaseLock(cacheKey: string, lockOwner: string): Promise<void>;
  recordMetric(kind: CacheKind, event: CacheMetricEvent): Promise<void>;
  invalidate(request: CacheInvalidation): Promise<CacheInvalidationCounts>;
  getStats(): Promise<Readonly<Record<CacheKind, CacheKindStats>>>;
  /** At most 90 days. */
  getDailyMetrics(from: Date, to: Date): Promise<readonly CacheDailyMetric[]>;
}
