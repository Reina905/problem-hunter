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

describe("saveResearchSession", () => {
  describe("direct save by the owning user (Req 11.1, 11.2)", () => {
    it("sets isSaved and returns the view", async () => {
      const h = makeTestHarness();
      const seeded = await h.seedSession({ owner: { kind: "user", userId: "user-1" } });

      const view = await h.saveResearchSession(seeded.id, h.userPrincipal("user-1"));

      expect(view.id).toBe(seeded.id);
      expect(view.isSaved).toBe(true);
      expect((await h.repo.findById(seeded.id))?.isSaved).toBe(true);
    });

    it("repeat save returns the same view and changes no state", async () => {
      const h = makeTestHarness();
      const seeded = await h.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const first = await h.saveResearchSession(seeded.id, h.userPrincipal("user-1"));
      const stored = await h.repo.findById(seeded.id);

      h.clock.advanceSeconds(60);
      const second = await h.saveResearchSession(seeded.id, h.userPrincipal("user-1"));

      expect(second).toEqual(first);
      expect(await h.repo.findById(seeded.id)).toEqual(stored);
    });

    it("user not owning the session gets NOT_FOUND and nothing changes", async () => {
      const h = makeTestHarness();
      const seeded = await h.seedSession({ owner: { kind: "user", userId: "user-1" } });

      expect(await codeOf(h.saveResearchSession(seeded.id, h.userPrincipal("user-2")))).toBe(
        "NOT_FOUND",
      );
      expect((await h.repo.findById(seeded.id))?.isSaved).toBe(false);
    });

    it("unknown session id gets NOT_FOUND", async () => {
      const h = makeTestHarness();
      expect(await codeOf(h.saveResearchSession("missing", h.userPrincipal()))).toBe("NOT_FOUND");
    });
  });

  describe("transfer with an anonymous credential (Req 11.3-11.6)", () => {
    it("changes owner to the user and sets isSaved", async () => {
      const h = makeTestHarness();
      const anon = await h.createAnonymousSession();

      const view = await h.saveResearchSession(
        anon.sessionId,
        h.userPrincipal("user-9"),
        anon.credential,
      );

      expect(view.isSaved).toBe(true);
      const stored = await h.repo.findById(anon.sessionId);
      expect(stored?.owner).toEqual({ kind: "user", userId: "user-9" });
      expect(stored?.isSaved).toBe(true);
    });

    it("repeating with the same credential after transfer is NOT_FOUND and changes nothing", async () => {
      const h = makeTestHarness();
      const anon = await h.createAnonymousSession();
      await h.saveResearchSession(anon.sessionId, h.userPrincipal("user-9"), anon.credential);
      const stored = await h.repo.findById(anon.sessionId);

      h.clock.advanceSeconds(60);
      const code = await codeOf(
        h.saveResearchSession(anon.sessionId, h.userPrincipal("user-9"), anon.credential),
      );

      expect(code).toBe("NOT_FOUND");
      expect(await h.repo.findById(anon.sessionId)).toEqual(stored);
    });

    it("unknown credential is AUTHENTICATION_REQUIRED and ownership is unchanged", async () => {
      const h = makeTestHarness();
      const anon = await h.createAnonymousSession();

      const code = await codeOf(
        h.saveResearchSession(anon.sessionId, h.userPrincipal("user-9"), "not-a-credential"),
      );

      expect(code).toBe("AUTHENTICATION_REQUIRED");
      const stored = await h.repo.findById(anon.sessionId);
      expect(stored?.owner).toEqual(anon.owner);
      expect(stored?.isSaved).toBe(false);
    });

    it("expired credential is AUTHENTICATION_REQUIRED and ownership is unchanged", async () => {
      const h = makeTestHarness();
      const anon = await h.createAnonymousSession();
      h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1);

      const code = await codeOf(
        h.saveResearchSession(anon.sessionId, h.userPrincipal("user-9"), anon.credential),
      );

      expect(code).toBe("AUTHENTICATION_REQUIRED");
      const stored = await h.repo.findById(anon.sessionId);
      expect(stored?.owner).toEqual(anon.owner);
      expect(stored?.isSaved).toBe(false);
    });

    it("valid credential that does not own the session is NOT_FOUND and changes nothing", async () => {
      const h = makeTestHarness();
      const a = await h.createAnonymousSession();
      const b = await h.createAnonymousSession();

      const code = await codeOf(
        h.saveResearchSession(b.sessionId, h.userPrincipal("user-9"), a.credential),
      );

      expect(code).toBe("NOT_FOUND");
      const stored = await h.repo.findById(b.sessionId);
      expect(stored?.owner).toEqual(b.owner);
      expect(stored?.isSaved).toBe(false);
    });
  });

  describe("principals (Req 11.7, 16.3)", () => {
    it("anonymous principal is AUTHENTICATION_REQUIRED", async () => {
      const h = makeTestHarness();
      const anon = await h.createAnonymousSession();

      expect(await codeOf(h.saveResearchSession(anon.sessionId, anon.principal))).toBe(
        "AUTHENTICATION_REQUIRED",
      );
      expect(await codeOf(h.saveResearchSession(anon.sessionId, h.anonymousPrincipal()))).toBe(
        "AUTHENTICATION_REQUIRED",
      );
      expect((await h.repo.findById(anon.sessionId))?.owner).toEqual(anon.owner);
    });

    it("system principal is FORBIDDEN", async () => {
      const h = makeTestHarness();
      const seeded = await h.seedSession();

      expect(await codeOf(h.saveResearchSession(seeded.id, h.systemPrincipal()))).toBe("FORBIDDEN");
      expect((await h.repo.findById(seeded.id))?.isSaved).toBe(false);
    });
  });
});
