import { beforeEach, describe, expect, it } from "vitest";
import type { CacheProvider } from "../../application/ports/cache-provider.ts";

/**
 * A cache implementation plus the one thing a Port cannot express: moving time.
 * The in-memory double advances its controllable clock; a Supabase harness may
 * sleep for real (use short TTLs) or shift database time.
 */
export interface CacheProviderHarness {
  readonly provider: CacheProvider;
  advanceSeconds(seconds: number): Promise<void>;
}

/**
 * Behavior every CacheProvider implementation must satisfy
 * (Requirements 15.8, 16.1, 16.7). Uses only port methods plus the harness clock.
 */
export function runCacheProviderContractSuite(
  createImplementation: () => CacheProviderHarness | Promise<CacheProviderHarness>,
): void {
  describe("CacheProvider contract", () => {
    let harness: CacheProviderHarness;
    let cache: CacheProvider;

    beforeEach(async () => {
      harness = await createImplementation();
      cache = harness.provider;
    });

    describe("get and set", () => {
      it("returns null on a miss", async () => {
        expect(await cache.get("search", "missing-key")).toBeNull();
      });

      it("returns the stored value and category on a hit", async () => {
        await cache.set("search", "k1", { results: [1, 2] }, "general_search", 600);
        const entry = await cache.get("search", "k1");
        expect(entry?.value).toEqual({ results: [1, 2] });
        expect(entry?.category).toBe("general_search");
        expect(entry?.expiresAt).toBeInstanceOf(Date);
      });

      it("keeps the same key in different kinds separate", async () => {
        await cache.set("search", "shared", "from-search", "general_search", 600);
        expect(await cache.get("extraction", "shared")).toBeNull();
      });
    });

    describe("expiry", () => {
      it("returns null once the entry has expired", async () => {
        await cache.set("extraction", "k1", "value", "article", 10);
        await harness.advanceSeconds(11);
        expect(await cache.get("extraction", "k1")).toBeNull();
      });

      it("still serves the entry before it expires", async () => {
        await cache.set("extraction", "k1", "value", "article", 100);
        await harness.advanceSeconds(10);
        expect((await cache.get("extraction", "k1"))?.value).toBe("value");
      });
    });

    describe("hit count", () => {
      it("increments the total hit count on every hit and not on a miss", async () => {
        await cache.set("search", "k1", "v", "general_search", 600);
        await cache.get("search", "other");
        expect((await cache.getStats()).search.totalHitCount).toBe(0);

        await cache.get("search", "k1");
        await cache.get("search", "k1");
        const stats = await cache.getStats();
        expect(stats.search.totalHitCount).toBe(2);
        expect(stats.search.entryCount).toBe(1);
        expect(stats.extraction.totalHitCount).toBe(0);
      });
    });

    describe("locks", () => {
      it("grants a free lock to exactly one of two owners", async () => {
        expect(await cache.acquireLock("lock-1", "owner-a", 60)).toBe(true);
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(false);
      });

      it("grants exactly one of several simultaneous acquisitions", async () => {
        const results = await Promise.all(
          ["a", "b", "c", "d", "e"].map((owner) => cache.acquireLock("lock-1", owner, 60)),
        );
        expect(results.filter(Boolean)).toHaveLength(1);
      });

      it("keeps locks of different keys independent", async () => {
        expect(await cache.acquireLock("lock-1", "owner-a", 60)).toBe(true);
        expect(await cache.acquireLock("lock-2", "owner-b", 60)).toBe(true);
      });

      it("lets another owner take over a lock after it expires", async () => {
        expect(await cache.acquireLock("lock-1", "owner-a", 10)).toBe(true);
        await harness.advanceSeconds(11);
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(true);
      });

      it("does not take over a lock that has not expired", async () => {
        expect(await cache.acquireLock("lock-1", "owner-a", 100)).toBe(true);
        await harness.advanceSeconds(10);
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(false);
      });

      it("frees the lock when its owner releases it", async () => {
        await cache.acquireLock("lock-1", "owner-a", 60);
        await cache.releaseLock("lock-1", "owner-a");
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(true);
      });

      it("ignores a release from an owner that does not hold the lock", async () => {
        await cache.acquireLock("lock-1", "owner-a", 60);
        await cache.releaseLock("lock-1", "owner-b");
        expect(await cache.acquireLock("lock-1", "owner-c", 60)).toBe(false);
      });

      it("ignores a release for a different key", async () => {
        await cache.acquireLock("lock-1", "owner-a", 60);
        await cache.releaseLock("lock-2", "owner-a");
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(false);
      });

      it("does not let a stale holder release a lock another owner took over", async () => {
        await cache.acquireLock("lock-1", "owner-a", 10);
        await harness.advanceSeconds(11);
        expect(await cache.acquireLock("lock-1", "owner-b", 60)).toBe(true);

        await cache.releaseLock("lock-1", "owner-a");
        expect(await cache.acquireLock("lock-1", "owner-c", 60)).toBe(false);
      });

      it("resolves when releasing a lock that does not exist", async () => {
        await expect(cache.releaseLock("no-lock", "owner-a")).resolves.toBeUndefined();
      });
    });
  });
}
