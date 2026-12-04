import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { ApplicationError } from "../errors.ts";

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApplicationError) return error.code;
    throw error;
  }
  return undefined;
}

const owner = { kind: "user", userId: "user-1" } as const;

describe("deleteResearchSession", () => {
  it.each(["completed", "failed"] as const)("deletes the owner's %s session", async (status) => {
    const h = makeTestHarness();
    const seeded = await h.seedSession({ owner, status });
    const result = await h.deleteResearchSession(seeded.id, h.userPrincipal("user-1"));
    expect(result).toEqual({ deleted: true, sessionId: seeded.id });
    expect(await h.repo.findById(seeded.id)).toBeNull();
  });

  it("a second delete of the same session is NOT_FOUND", async () => {
    const h = makeTestHarness();
    const seeded = await h.seedSession({ owner, status: "completed" });
    await h.deleteResearchSession(seeded.id, h.userPrincipal("user-1"));
    expect(await codeOf(h.deleteResearchSession(seeded.id, h.userPrincipal("user-1")))).toBe(
      "NOT_FOUND",
    );
  });

  it("another user's session is NOT_FOUND and stays", async () => {
    const h = makeTestHarness();
    const seeded = await h.seedSession({ owner, status: "completed" });
    expect(await codeOf(h.deleteResearchSession(seeded.id, h.userPrincipal("user-2")))).toBe(
      "NOT_FOUND",
    );
    expect(await h.repo.findById(seeded.id)).not.toBeNull();
  });

  it("an unknown session is NOT_FOUND", async () => {
    const h = makeTestHarness();
    expect(await codeOf(h.deleteResearchSession("missing", h.userPrincipal()))).toBe("NOT_FOUND");
  });

  it.each(["pending", "pain_discovery", "evidence_audit"] as const)(
    "a %s session is RESEARCH_NOT_COMPLETE and stays",
    async (status) => {
      const h = makeTestHarness();
      const seeded = await h.seedSession({ owner, status });
      expect(await codeOf(h.deleteResearchSession(seeded.id, h.userPrincipal("user-1")))).toBe(
        "RESEARCH_NOT_COMPLETE",
      );
      expect((await h.repo.findById(seeded.id))?.status).toBe(status);
    },
  );

  it("an anonymous principal is AUTHENTICATION_REQUIRED and an anonymous session is untouched", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    expect(await codeOf(h.deleteResearchSession(anon.sessionId, anon.principal))).toBe(
      "AUTHENTICATION_REQUIRED",
    );
    expect(await h.repo.findById(anon.sessionId)).not.toBeNull();
  });

  it("a user cannot delete an anonymous-owned session", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    expect(await codeOf(h.deleteResearchSession(anon.sessionId, h.userPrincipal("user-1")))).toBe(
      "NOT_FOUND",
    );
  });

  it("a system principal is FORBIDDEN", async () => {
    const h = makeTestHarness();
    const seeded = await h.seedSession({ owner, status: "completed" });
    expect(await codeOf(h.deleteResearchSession(seeded.id, h.systemPrincipal()))).toBe("FORBIDDEN");
    expect(await h.repo.findById(seeded.id)).not.toBeNull();
  });
});
