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
import { FixedClock } from "./fixed-clock.ts";

export type CacheOperationName =
  | "get"
  | "set"
  | "acquireLock"
  | "releaseLock"
  | "recordMetric"
  | "invalidate"
  | "getStats"
  | "getDailyMetrics";

/**
 * Failure injection points. `before` is synchronous and runs strictly before an
 * operation's read; `after` runs strictly after its write and may delay or throw.
 */
export interface CacheFailureHooks {
  before(operation: CacheOperationName): void;
  after(operation: CacheOperationName): Promise<void> | void;
}

const noopHooks: CacheFailureHooks = { before: () => {}, after: () => {} };

const KINDS: readonly CacheKind[] = ["search", "extraction", "ai_analysis"];
const MAX_METRIC_RANGE_DAYS = 90;
const DAY_MS = 86_400_000;

interface CacheRow {
  value: unknown;
  category: string;
  expiresAtMs: number;
  hitCount: number;
  /** Only meaningful for `ai_analysis`; set through `tagAnalysisScope`. */
  scopeId: string | null;
}

interface LockRow {
  lockOwner: string;
  expiresAtMs: number;
}

interface MetricCounters {
  hits: number;
  misses: number;
  stores: number;
}

/**
 * In-memory cache with a controllable clock. Every conditional operation (hit
 * count, lock acquisition, release) is one synchronous block. CACHE_MAX_ENTRIES
 * is not modeled: the store never evicts.
 */
export class InMemoryCacheProvider implements CacheProvider {
  readonly #entries: Record<CacheKind, Map<string, CacheRow>> = {
    search: new Map(),
    extraction: new Map(),
    ai_analysis: new Map(),
  };
  readonly #locks = new Map<string, LockRow>();
  /** `${day}|${kind}` -> counters. */
  readonly #metrics = new Map<string, MetricCounters>();
  readonly #clock: FixedClock;
  readonly #hooks: CacheFailureHooks;

  constructor(clock: FixedClock = new FixedClock(), hooks: CacheFailureHooks = noopHooks) {
    this.#clock = clock;
    this.#hooks = hooks;
  }

  /** Test-side: associates an AI-analysis entry with a session scope (the `scope_id` column). */
  tagAnalysisScope(cacheKey: string, scopeId: string): void {
    const row = this.#entries.ai_analysis.get(cacheKey);
    if (row === undefined) throw new Error("Unknown ai_analysis cache key");
    row.scopeId = scopeId;
  }

  /** Test-side: the live lock holder for a key, or null when absent or expired. */
  lockHolder(cacheKey: string): string | null {
    const lock = this.#locks.get(cacheKey);
    return lock !== undefined && lock.expiresAtMs > this.#nowMs() ? lock.lockOwner : null;
  }

  async get(kind: CacheKind, cacheKey: string): Promise<CacheEntry | null> {
    this.#hooks.before("get");

    // --- synchronous read-modify-write ---
    const row = this.#entries[kind].get(cacheKey);
    let result: CacheEntry | null = null;
    if (row !== undefined && row.expiresAtMs > this.#nowMs()) {
      row.hitCount += 1;
      result = { value: row.value, category: row.category, expiresAt: new Date(row.expiresAtMs) };
    }
    // --- end synchronous block ---

    await this.#hooks.after("get");
    return result;
  }

  async set(
    kind: CacheKind,
    cacheKey: string,
    value: unknown,
    category: string,
    ttlSeconds: number,
    provenance?: CacheProvenance,
  ): Promise<void> {
    this.#hooks.before("set");
    const previous = this.#entries[kind].get(cacheKey);
    this.#entries[kind].set(cacheKey, {
      value,
      category,
      expiresAtMs: this.#nowMs() + ttlSeconds * 1000,
      hitCount: previous?.hitCount ?? 0,
      scopeId: provenance?.scopeId ?? previous?.scopeId ?? null,
    });
    await this.#hooks.after("set");
  }

  async acquireLock(cacheKey: string, lockOwner: string, ttlSeconds: number): Promise<boolean> {
    this.#hooks.before("acquireLock");

    // --- synchronous compare-and-swap ---
    const nowMs = this.#nowMs();
    const current = this.#locks.get(cacheKey);
    let acquired = false;
    if (current === undefined || current.expiresAtMs <= nowMs) {
      this.#locks.set(cacheKey, { lockOwner, expiresAtMs: nowMs + ttlSeconds * 1000 });
      acquired = true;
    }
    // --- end synchronous block ---

    await this.#hooks.after("acquireLock");
    return acquired;
  }

  async releaseLock(cacheKey: string, lockOwner: string): Promise<void> {
    this.#hooks.before("releaseLock");

    // --- synchronous compare-and-swap ---
    const current = this.#locks.get(cacheKey);
    if (current !== undefined && current.lockOwner === lockOwner) this.#locks.delete(cacheKey);
    // --- end synchronous block ---

    await this.#hooks.after("releaseLock");
  }

  async recordMetric(kind: CacheKind, event: CacheMetricEvent): Promise<void> {
    this.#hooks.before("recordMetric");
    const key = `${this.#today()}|${kind}`;
    const counters = this.#metrics.get(key) ?? { hits: 0, misses: 0, stores: 0 };
    if (event === "hit") counters.hits += 1;
    else if (event === "miss") counters.misses += 1;
    else counters.stores += 1;
    this.#metrics.set(key, counters);
    await this.#hooks.after("recordMetric");
  }

  /** Deletes cache rows only. Locks and anything outside the cache are never touched. */
  async invalidate(request: CacheInvalidation): Promise<CacheInvalidationCounts> {
    this.#hooks.before("invalidate");

    // --- synchronous delete ---
    const counts: Record<CacheKind, number> = { search: 0, extraction: 0, ai_analysis: 0 };
    const nowMs = this.#nowMs();
    const remove = (kind: CacheKind, matches: (key: string, row: CacheRow) => boolean): void => {
      for (const [key, row] of [...this.#entries[kind]]) {
        if (matches(key, row)) {
          this.#entries[kind].delete(key);
          counts[kind] += 1;
        }
      }
    };
    switch (request.mode) {
      case "key":
        remove(request.kind, (key) => key === request.cacheKey);
        break;
      case "category":
        remove(request.kind, (_key, row) => row.category === request.category);
        break;
      case "expired":
        for (const kind of request.kind === "all" ? KINDS : [request.kind]) {
          remove(kind, (_key, row) => row.expiresAtMs <= nowMs);
        }
        break;
      case "session_analyses":
        remove("ai_analysis", (_key, row) => row.scopeId === request.scopeId);
        break;
    }
    // --- end synchronous block ---

    await this.#hooks.after("invalidate");
    return counts;
  }

  async getStats(): Promise<Readonly<Record<CacheKind, CacheKindStats>>> {
    this.#hooks.before("getStats");
    const nowMs = this.#nowMs();
    const stats = {} as Record<CacheKind, CacheKindStats>;
    for (const kind of KINDS) {
      let expiredCount = 0;
      let totalHitCount = 0;
      for (const row of this.#entries[kind].values()) {
        if (row.expiresAtMs <= nowMs) expiredCount += 1;
        totalHitCount += row.hitCount;
      }
      stats[kind] = { entryCount: this.#entries[kind].size, expiredCount, totalHitCount };
    }
    await this.#hooks.after("getStats");
    return stats;
  }

  async getDailyMetrics(from: Date, to: Date): Promise<readonly CacheDailyMetric[]> {
    this.#hooks.before("getDailyMetrics");
    if (to.getTime() - from.getTime() > MAX_METRIC_RANGE_DAYS * DAY_MS) {
      throw new RangeError("Metric range exceeds 90 days");
    }
    const fromDay = from.toISOString().slice(0, 10);
    const toDay = to.toISOString().slice(0, 10);
    const rows: CacheDailyMetric[] = [];
    for (const [key, counters] of this.#metrics) {
      const [day, kind] = key.split("|") as [string, CacheKind];
      if (day >= fromDay && day <= toDay) rows.push({ day, kind, ...counters });
    }
    rows.sort((a, b) =>
      a.day === b.day ? a.kind.localeCompare(b.kind) : a.day.localeCompare(b.day),
    );
    await this.#hooks.after("getDailyMetrics");
    return rows;
  }

  #nowMs(): number {
    return this.#clock.now().getTime();
  }

  #today(): string {
    return this.#clock.now().toISOString().slice(0, 10);
  }
}

/** Harness shape required by the CacheProvider contract suite. */
export function createInMemoryCacheProviderHarness(hooks?: CacheFailureHooks): {
  readonly provider: InMemoryCacheProvider;
  readonly clock: FixedClock;
  advanceSeconds(seconds: number): Promise<void>;
} {
  const clock = new FixedClock();
  return {
    provider: new InMemoryCacheProvider(clock, hooks),
    clock,
    advanceSeconds: (seconds) => {
      clock.advanceSeconds(seconds);
      return Promise.resolve();
    },
  };
}
