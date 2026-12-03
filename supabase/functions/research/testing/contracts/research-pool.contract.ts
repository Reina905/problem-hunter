import { beforeEach, describe, expect, it } from "vitest";
import type { PoolSource, ResearchPool } from "../../application/ports/research-pool.ts";

/**
 * A pool implementation plus a way to obtain valid session ids. A Supabase
 * harness inserts real research sessions (foreign key); the in-memory double
 * can return any distinct string.
 */
export interface ResearchPoolHarness {
  readonly pool: ResearchPool;
  createSession(): Promise<string>;
}

type NewSource = Omit<PoolSource, "id">;

function source(url: string, overrides: Partial<NewSource> = {}): NewSource {
  return {
    canonicalUrl: url,
    originalUrl: `${url}?utm_source=x`,
    sourceType: "community",
    origin: "search",
    provider: "tavily",
    discoveredByStage: "pain_discovery",
    discoveryQuery: "freelancer invoicing pain",
    reusedFromCache: false,
    extractedContent: null,
    contentHash: null,
    contentTruncated: false,
    ...overrides,
  };
}

const content = { text: "extracted body", contentHash: "hash-1", truncated: false } as const;

/**
 * Behavior every ResearchPool implementation must satisfy (Requirements 14.1, 14.2, 14.5, 14.9, 12.5).
 * Uses only port methods plus the harness session factory.
 */
export function runResearchPoolContractSuite(
  createImplementation: () => ResearchPoolHarness | Promise<ResearchPoolHarness>,
): void {
  describe("ResearchPool contract", () => {
    let pool: ResearchPool;
    let sessionA: string;
    let sessionB: string;

    beforeEach(async () => {
      const harness = await createImplementation();
      pool = harness.pool;
      sessionA = await harness.createSession();
      sessionB = await harness.createSession();
    });

    describe("addSource", () => {
      it("inserts a new URL, marks it new, and assigns an id", async () => {
        const result = await pool.addSource(sessionA, source("https://example.com/a"), 5);
        if ("refused" in result) throw new Error("unexpected refusal");
        expect(result.isNew).toBe(true);
        expect(result.source.id).toBeTruthy();
        expect(result.source.canonicalUrl).toBe("https://example.com/a");
        expect(result.source.provider).toBe("tavily");
        expect(result.source.discoveredByStage).toBe("pain_discovery");
      });

      it("keeps the first Provenance when the same URL is added again", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        const second = await pool.addSource(
          sessionA,
          source("https://example.com/a", {
            provider: "other",
            discoveredByStage: "market_research",
            discoveryQuery: "second query",
            sourceType: "reviews",
            reusedFromCache: true,
          }),
          5,
        );
        if ("refused" in second) throw new Error("unexpected refusal");
        expect(second.isNew).toBe(false);
        expect(second.source.provider).toBe("tavily");
        expect(second.source.discoveredByStage).toBe("pain_discovery");
        expect(second.source.discoveryQuery).toBe("freelancer invoicing pain");
        expect(second.source.sourceType).toBe("community");
        expect(second.source.reusedFromCache).toBe(false);
        expect(await pool.listSources(sessionA)).toHaveLength(1);
      });

      it("keeps the reused-from-cache marker of a newly inserted source", async () => {
        const result = await pool.addSource(
          sessionA,
          source("https://example.com/a", { reusedFromCache: true }),
          5,
        );
        if ("refused" in result) throw new Error("unexpected refusal");
        expect(result.source.reusedFromCache).toBe(true);
      });

      it("refuses a new URL once the pool holds the maximum and stores nothing", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 2);
        await pool.addSource(sessionA, source("https://example.com/b"), 2);
        const result = await pool.addSource(sessionA, source("https://example.com/c"), 2);
        expect(result).toEqual({ refused: true });
        expect(await pool.getByCanonicalUrl(sessionA, "https://example.com/c")).toBeNull();
        expect(await pool.listSources(sessionA)).toHaveLength(2);
      });

      it("does not refuse an already pooled URL at the maximum", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 1);
        const again = await pool.addSource(sessionA, source("https://example.com/a"), 1);
        if ("refused" in again) throw new Error("unexpected refusal");
        expect(again.isNew).toBe(false);
      });
    });

    describe("getByCanonicalUrl and listSources", () => {
      it("returns null for an unknown URL and an empty list for an empty pool", async () => {
        expect(await pool.getByCanonicalUrl(sessionA, "https://example.com/none")).toBeNull();
        expect(await pool.listSources(sessionA)).toEqual([]);
      });

      it("returns the pooled source by canonical URL", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        const found = await pool.getByCanonicalUrl(sessionA, "https://example.com/a");
        expect(found?.originalUrl).toBe("https://example.com/a?utm_source=x");
      });
    });

    describe("attachContent", () => {
      it("attaches text, hash, and truncated flag to the source", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        await pool.attachContent(sessionA, "https://example.com/a", {
          ...content,
          truncated: true,
        });
        const found = await pool.getByCanonicalUrl(sessionA, "https://example.com/a");
        expect(found?.extractedContent).toBe("extracted body");
        expect(found?.contentHash).toBe("hash-1");
        expect(found?.contentTruncated).toBe(true);
      });

      it("attaches content once and never replaces it", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        await pool.attachContent(sessionA, "https://example.com/a", content);
        await pool.attachContent(sessionA, "https://example.com/a", {
          text: "later extraction",
          contentHash: "hash-2",
          truncated: true,
        });
        const found = await pool.getByCanonicalUrl(sessionA, "https://example.com/a");
        expect(found?.extractedContent).toBe("extracted body");
        expect(found?.contentHash).toBe("hash-1");
        expect(found?.contentTruncated).toBe(false);
      });

      it("keeps the attached content when the same URL is added again", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        await pool.attachContent(sessionA, "https://example.com/a", content);
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        const found = await pool.getByCanonicalUrl(sessionA, "https://example.com/a");
        expect(found?.extractedContent).toBe("extracted body");
      });
    });

    describe("session scoping", () => {
      it("never returns a source of another session", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        expect(await pool.getByCanonicalUrl(sessionB, "https://example.com/a")).toBeNull();
        expect(await pool.listSources(sessionB)).toEqual([]);
      });

      it("pools the same URL independently per session", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        const inB = await pool.addSource(sessionB, source("https://example.com/a"), 5);
        if ("refused" in inB) throw new Error("unexpected refusal");
        expect(inB.isNew).toBe(true);
      });

      it("counts the maximum per session", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 1);
        const inB = await pool.addSource(sessionB, source("https://example.com/b"), 1);
        expect(inB).not.toEqual({ refused: true });
      });

      it("does not attach content to a source of another session", async () => {
        await pool.addSource(sessionA, source("https://example.com/a"), 5);
        await pool.addSource(sessionB, source("https://example.com/a"), 5);
        await pool.attachContent(sessionA, "https://example.com/a", content);
        const inB = await pool.getByCanonicalUrl(sessionB, "https://example.com/a");
        expect(inB?.extractedContent).toBeNull();
      });
    });
  });
}
