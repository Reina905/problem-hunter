import { describe, expect, it } from "vitest";
import type {
  LibraryPosition,
  ResearchLibraryReader,
} from "../../application/ports/research-library-reader.ts";

// Feature: application, Property 13: The library reader orders and pages without gaps or repeats
// **Validates: Requirements 24.4, 24.9**

export interface LibrarySeed {
  /** Exactly one of the two identifies the owner. */
  readonly userId?: string;
  readonly anonymousSessionId?: string;
  readonly id: string;
  readonly createdAt: Date;
  readonly isSaved: boolean;
}

export interface LibraryHarness {
  readonly reader: ResearchLibraryReader;
  seed(session: LibrarySeed): Promise<void>;
}

/** Builds a fresh, empty harness. The Supabase run supplies its own factory. */
export type LibraryHarnessFactory = () => LibraryHarness | Promise<LibraryHarness>;

const USER = "00000000-0000-4000-8000-0000000000b1";
const OTHER_USER = "00000000-0000-4000-8000-0000000000b2";
const ANONYMOUS = "00000000-0000-4000-8000-0000000000c1";

const sessionId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASE = Date.parse("2030-01-01T00:00:00.000Z");

export function runResearchLibraryReaderContractSuite(
  createImplementation: LibraryHarnessFactory,
): void {
  describe("ResearchLibraryReader contract", () => {
    /** Seeds 7 sessions of USER: ids 1..7, with a shared timestamp for 3 and 4, and 2 saved. */
    async function seedUserSessions(h: LibraryHarness): Promise<void> {
      const offsets = [0, 1000, 2000, 2000, 3000, 4000, 5000];
      for (const [index, offset] of offsets.entries()) {
        await h.seed({
          userId: USER,
          id: sessionId(index + 1),
          createdAt: new Date(BASE + offset),
          isSaved: index % 3 === 0,
        });
      }
    }

    const query = (
      overrides: { limit?: number; savedOnly?: boolean; after?: LibraryPosition | null } = {},
    ) => ({ userId: USER, limit: 100, savedOnly: false, after: null, ...overrides });

    async function readAllPages(
      reader: ResearchLibraryReader,
      limit: number,
      savedOnly = false,
    ): Promise<string[]> {
      const ids: string[] = [];
      let after: LibraryPosition | null = null;
      for (let guard = 0; guard < 50; guard++) {
        const rows = await reader.listUserSessions(query({ limit, savedOnly, after }));
        ids.push(...rows.sessions.map((s) => s.id));
        if (!rows.hasMore) return ids;
        expect(rows.last).not.toBeNull();
        after = rows.last;
      }
      throw new Error("pagination did not terminate");
    }

    it("returns an empty page without a position for a user with no sessions", async () => {
      const h = await createImplementation();
      expect(await h.reader.listUserSessions(query())).toEqual({
        sessions: [],
        last: null,
        hasMore: false,
      });
    });

    it("orders by createdAt descending, then id descending", async () => {
      const h = await createImplementation();
      await seedUserSessions(h);
      const rows = await h.reader.listUserSessions(query());
      expect(rows.sessions.map((s) => s.id)).toEqual([7, 6, 5, 4, 3, 2, 1].map(sessionId));
      expect(rows.hasMore).toBe(false);
    });

    it.each([1, 2, 3, 7, 10])(
      "concatenates pages of size %i into the full list with no gap or repeat",
      async (limit) => {
        const h = await createImplementation();
        await seedUserSessions(h);
        const full = (await h.reader.listUserSessions(query())).sessions.map((s) => s.id);
        expect(await readAllPages(h.reader, limit)).toEqual(full);
      },
    );

    it("reports hasMore and the position of the last row of a partial page", async () => {
      const h = await createImplementation();
      await seedUserSessions(h);
      const rows = await h.reader.listUserSessions(query({ limit: 3 }));
      expect(rows.sessions).toHaveLength(3);
      expect(rows.hasMore).toBe(true);
      expect(rows.last?.id).toBe(sessionId(5));
    });

    it("is not shifted by a session inserted after the first page was read", async () => {
      const h = await createImplementation();
      await seedUserSessions(h);
      const first = await h.reader.listUserSessions(query({ limit: 3 }));
      await h.seed({
        userId: USER,
        id: sessionId(20),
        createdAt: new Date(BASE + 9000),
        isSaved: false,
      });
      const second = await h.reader.listUserSessions(query({ limit: 3, after: first.last }));
      expect(second.sessions.map((s) => s.id)).toEqual([4, 3, 2].map(sessionId));
    });

    it("returns exactly the saved sessions with savedOnly, and pages through them", async () => {
      const h = await createImplementation();
      await seedUserSessions(h);
      const saved = [7, 4, 1].map(sessionId); // indexes 6, 3, 0
      const rows = await h.reader.listUserSessions(query({ savedOnly: true }));
      expect(rows.sessions.map((s) => s.id)).toEqual(saved);
      expect(rows.sessions.every((s) => s.isSaved)).toBe(true);
      expect(await readAllPages(h.reader, 2, true)).toEqual(saved);
    });

    it("never returns sessions of another user or of an anonymous session", async () => {
      const h = await createImplementation();
      await seedUserSessions(h);
      await h.seed({
        userId: OTHER_USER,
        id: sessionId(30),
        createdAt: new Date(BASE + 6000),
        isSaved: true,
      });
      await h.seed({
        anonymousSessionId: ANONYMOUS,
        id: sessionId(31),
        createdAt: new Date(BASE + 7000),
        isSaved: true,
      });
      for (const savedOnly of [false, true]) {
        const ids = await readAllPages(h.reader, 2, savedOnly);
        expect(ids).not.toContain(sessionId(30));
        expect(ids).not.toContain(sessionId(31));
      }
      const other = await h.reader.listUserSessions({ ...query(), userId: OTHER_USER });
      expect(other.sessions.map((s) => s.id)).toEqual([sessionId(30)]);
    });
  });
}
