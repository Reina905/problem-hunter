import { LibraryPageSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { InMemoryResearchLibraryReader } from "../../testing/in-memory-research-library-reader.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { ApplicationError } from "../errors.ts";
import { encodeLibraryCursor } from "../library-cursor.ts";
import { makeListResearchLibrary } from "./list-research-library.ts";

const PAGE_MAX = 10;

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApplicationError) return error.code;
    throw error;
  }
  return undefined;
}

function setup() {
  const h = makeTestHarness();
  const reader = new InMemoryResearchLibraryReader();
  const list = makeListResearchLibrary({ reader, settings: { libraryPageSizeMax: PAGE_MAX } });
  /** Seeds into the repository and the reader, one second apart so the order is fixed. */
  async function seed(userId: string, isSaved = false) {
    h.clock.advanceSeconds(1);
    const session = await h.seedSession({ owner: { kind: "user", userId }, isSaved });
    reader.add(session);
    return session;
  }
  return { h, reader, list, seed };
}

describe("listResearchLibrary", () => {
  it("returns the user's sessions newest first as Session_Views", async () => {
    const { h, list, seed } = setup();
    const first = await seed("user-1");
    const second = await seed("user-1");

    const page = await list(h.userPrincipal("user-1"), { limit: 5 });

    expect(page.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(page.nextCursor).toBeNull();
    expect(LibraryPageSchema.safeParse(page).success).toBe(true);
  });

  it("returns an empty page for a user without sessions", async () => {
    const { h, list } = setup();
    expect(await list(h.userPrincipal("user-1"), { limit: 5 })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("pages without gaps or repeats using the returned cursor", async () => {
    const { h, list, seed } = setup();
    const ids = [(await seed("user-1")).id, (await seed("user-1")).id, (await seed("user-1")).id];

    const one = await list(h.userPrincipal("user-1"), { limit: 2 });
    expect(one.nextCursor).not.toBeNull();
    const two = await list(h.userPrincipal("user-1"), {
      limit: 2,
      cursor: one.nextCursor as string,
    });

    expect([...one.items, ...two.items].map((item) => item.id)).toEqual([...ids].reverse());
    expect(two.nextCursor).toBeNull();
  });

  it("returns only saved sessions when saved is true, all otherwise", async () => {
    const { h, list, seed } = setup();
    const kept = await seed("user-1", true);
    await seed("user-1", false);

    const savedPage = await list(h.userPrincipal("user-1"), { limit: 5, saved: true });
    const allPage = await list(h.userPrincipal("user-1"), { limit: 5 });

    expect(savedPage.items.map((item) => item.id)).toEqual([kept.id]);
    expect(allPage.items).toHaveLength(2);
  });

  it("returns no row of another user or of an Anonymous_Session", async () => {
    const { h, reader, list, seed } = setup();
    const mine = await seed("user-1");
    await seed("user-2");
    const anon = await h.createAnonymousSession();
    const anonSession = await h.repo.findById(anon.sessionId);
    if (anonSession === null) throw new Error("anonymous session missing");
    reader.add(anonSession);

    const page = await list(h.userPrincipal("user-1"), { limit: 5 });

    expect(page.items.map((item) => item.id)).toEqual([mine.id]);
  });

  it("exposes no owner, anonymous session, or credential field", async () => {
    const { h, list, seed } = setup();
    await seed("user-1");

    const page = await list(h.userPrincipal("user-1"), { limit: 5 });
    const text = JSON.stringify(page);

    expect(text).not.toMatch(/owner|userId|anonymous|credential/i);
    expect(Object.keys(page).sort()).toEqual(["items", "nextCursor"]);
  });

  it.each([
    [
      "anonymous with credential",
      (h: ReturnType<typeof makeTestHarness>) => h.anonymousPrincipal("c"),
    ],
    [
      "anonymous without credential",
      (h: ReturnType<typeof makeTestHarness>) => h.anonymousPrincipal(),
    ],
  ])("rejects %s with AUTHENTICATION_REQUIRED", async (_name, principalOf) => {
    const { h, list } = setup();
    expect(await codeOf(list(principalOf(h), { limit: 5 }))).toBe("AUTHENTICATION_REQUIRED");
  });

  it("rejects a system Principal with AUTHENTICATION_REQUIRED", async () => {
    const { h, list } = setup();
    expect(await codeOf(list(h.systemPrincipal(), { limit: 5 }))).toBe("AUTHENTICATION_REQUIRED");
  });

  it.each([0, -1, 1.5, Number.NaN, PAGE_MAX + 1])("rejects limit %s", async (limit) => {
    const { h, list } = setup();
    expect(await codeOf(list(h.userPrincipal(), { limit }))).toBe("VALIDATION_FAILED");
  });

  it("accepts the limit bounds 1 and the configured maximum", async () => {
    const { h, list } = setup();
    expect((await list(h.userPrincipal(), { limit: 1 })).items).toEqual([]);
    expect((await list(h.userPrincipal(), { limit: PAGE_MAX })).items).toEqual([]);
  });

  it("rejects malformed, altered, and over-long cursors", async () => {
    const { h, list } = setup();
    const valid = encodeLibraryCursor({ createdAt: "2025-01-01T00:00:00.000000Z", id: "abc" });
    const altered = `${valid.slice(0, -2)}${valid.endsWith("AA") ? "BB" : "AA"}`;
    for (const cursor of ["", "not a cursor!", altered, "a".repeat(201)]) {
      expect(await codeOf(list(h.userPrincipal(), { limit: 5, cursor }))).toBe("VALIDATION_FAILED");
    }
  });
});
