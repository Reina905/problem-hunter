import type { ConfigurationInput } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "../../testing/test-harness.ts";
import { ApplicationError, type ErrorCode } from "../errors.ts";

async function codeOf(promise: Promise<unknown>): Promise<ErrorCode | "none"> {
  try {
    await promise;
    return "none";
  } catch (error) {
    return error instanceof ApplicationError ? error.code : "none";
  }
}

describe("createResearchSession", () => {
  it("persists a pending standard-scope session with normalized config and resolved owner", async () => {
    const h = makeTestHarness();
    const result = await h.createResearchSession(
      {
        audience: "  Freelance   designers ",
        region: " Latin  America",
        industry: "  ",
        languages: ["EN", "es", "en"],
      },
      h.userPrincipal("user-7"),
    );

    expect(result.anonymousCredential).toBeUndefined();
    expect(result.session).toMatchObject({
      status: "pending",
      scope: "standard",
      isSaved: false,
      configuration: {
        audience: "Freelance designers",
        region: "Latin America",
        languages: ["en", "es"],
      },
    });
    expect(result.session.configuration).not.toHaveProperty("industry");

    const stored = await h.repo.findById(result.session.id);
    expect(stored).not.toBeNull();
    expect(stored?.owner).toEqual({ kind: "user", userId: "user-7" });
    expect(stored?.status).toBe("pending");
    expect(stored?.scope).toBe("standard");
    expect(stored?.isSaved).toBe(false);
    expect(stored?.failure).toBeNull();
  });

  it("requests audience_research exactly once", async () => {
    const h = makeTestHarness();
    const { session } = await h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal());
    expect(h.scheduler.requests).toEqual([{ sessionId: session.id, stage: "audience_research" }]);
  });

  describe("anonymous principals", () => {
    it("creates a new anonymous session, returns the credential once, stores only its hash", async () => {
      const h = makeTestHarness();
      const created = h.clock.now();
      const result = await h.createResearchSession(
        VALID_CONFIGURATION_INPUT,
        h.anonymousPrincipal(),
      );

      const credential = result.anonymousCredential;
      expect(credential).toBeTypeOf("string");
      expect(JSON.stringify(result.session)).not.toContain(credential as string);

      const records = h.anonymousRepo.all();
      expect(records).toHaveLength(1);
      const [record] = records;
      expect(record?.credentialHash).toBe(await h.hasher.hash(credential as string));
      expect(JSON.stringify(record)).not.toContain(`"${credential}"`);
      expect(Object.values(record ?? {}).map(String)).not.toContain(credential);
      expect(record?.createdAt.getTime()).toBe(created.getTime());
      expect(record?.expiresAt.getTime()).toBe(
        created.getTime() + h.settings.anonymousSessionTtlSeconds * 1000,
      );

      const stored = await h.repo.findById(result.session.id);
      expect(stored?.owner).toEqual({ kind: "anonymous", anonymousSessionId: record?.id });
    });

    it("reuses a known credential without returning a new one", async () => {
      const h = makeTestHarness();
      const first = await h.createAnonymousSession();
      // Free the active slot so the cap does not interfere.
      await h.repo.conditionalUpdateStatus(
        first.sessionId,
        "pending",
        { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } },
        h.clock.now(),
      );

      const second = await h.createResearchSession(VALID_CONFIGURATION_INPUT, first.principal);
      expect(second.anonymousCredential).toBeUndefined();
      expect(h.anonymousRepo.all()).toHaveLength(1);
      const stored = await h.repo.findById(second.session.id);
      expect(stored?.owner).toEqual(first.owner);
    });

    it.each([
      ["unknown", "never-issued"],
      ["malformed", ""],
    ])(
      "rejects %s credential with AUTHENTICATION_REQUIRED and creates nothing",
      async (_n, bad) => {
        const h = makeTestHarness();
        const code = await codeOf(
          h.createResearchSession(VALID_CONFIGURATION_INPUT, h.anonymousPrincipal(bad)),
        );
        expect(code).toBe("AUTHENTICATION_REQUIRED");
        expect(h.scheduler.requests).toHaveLength(0);
        expect(h.anonymousRepo.all()).toHaveLength(0);
      },
    );

    it("rejects an expired credential with AUTHENTICATION_REQUIRED", async () => {
      const h = makeTestHarness();
      const first = await h.createAnonymousSession();
      h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds);
      const code = await codeOf(
        h.createResearchSession(VALID_CONFIGURATION_INPUT, first.principal),
      );
      expect(code).toBe("AUTHENTICATION_REQUIRED");
      expect(h.scheduler.requests).toHaveLength(1);
    });
  });

  describe("input validation", () => {
    const invalid: ReadonlyArray<readonly [string, unknown]> = [
      ["empty audience", { ...VALID_CONFIGURATION_INPUT, audience: "" }],
      ["no languages", { ...VALID_CONFIGURATION_INPUT, languages: [] }],
      ["bad language code", { ...VALID_CONFIGURATION_INPUT, languages: ["english"] }],
      ["missing region", { audience: "Designers", languages: ["en"] }],
      ["non-object", "nope"],
    ];

    it.each(invalid)(
      "rejects %s with VALIDATION_FAILED and persists nothing",
      async (_n, input) => {
        const h = makeTestHarness();
        const code = await codeOf(
          h.createResearchSession(input as ConfigurationInput, h.anonymousPrincipal()),
        );
        expect(code).toBe("VALIDATION_FAILED");
        expect(h.scheduler.requests).toHaveLength(0);
        expect(h.anonymousRepo.all()).toHaveLength(0);
        expect(await h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
      },
    );

    it.each(["owner", "userId", "ownerId", "anonymousSessionId"])(
      "rejects an input carrying %s instead of trusting it",
      async (key) => {
        const h = makeTestHarness();
        const input = { ...VALID_CONFIGURATION_INPUT, [key]: "victim" } as ConfigurationInput;
        const code = await codeOf(h.createResearchSession(input, h.userPrincipal("user-1")));
        expect(code).toBe("VALIDATION_FAILED");
        expect(h.scheduler.requests).toHaveLength(0);
        expect(await h.repo.countActiveForOwner({ kind: "user", userId: "victim" })).toBe(0);
        expect(await h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
      },
    );
  });

  describe("active session caps", () => {
    it("rejects a user over the cap with LIMIT_EXCEEDED and creates nothing", async () => {
      const h = makeTestHarness();
      const cap = h.settings.userMaxActiveSessions;
      for (let i = 0; i < cap; i += 1) {
        await h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal());
      }
      const code = await codeOf(
        h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal()),
      );
      expect(code).toBe("LIMIT_EXCEEDED");
      expect(await h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(cap);
      expect(h.scheduler.requests).toHaveLength(cap);
    });

    it("does not let another user's sessions count toward the cap", async () => {
      const h = makeTestHarness();
      for (let i = 0; i < h.settings.userMaxActiveSessions; i += 1) {
        await h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal("user-1"));
      }
      const other = await h.createResearchSession(
        VALID_CONFIGURATION_INPUT,
        h.userPrincipal("user-2"),
      );
      expect(other.session.status).toBe("pending");
    });

    it("rejects an anonymous owner over the cap with LIMIT_EXCEEDED and creates nothing", async () => {
      const h = makeTestHarness();
      const first = await h.createAnonymousSession();
      const code = await codeOf(
        h.createResearchSession(VALID_CONFIGURATION_INPUT, first.principal),
      );
      expect(code).toBe("LIMIT_EXCEEDED");
      expect(await h.repo.countActiveForOwner(first.owner)).toBe(1);
      expect(h.scheduler.requests).toHaveLength(1);
    });

    it("stops counting a session once it is terminal", async () => {
      const h = makeTestHarness();
      const first = await h.createAnonymousSession();
      await h.repo.conditionalUpdateStatus(
        first.sessionId,
        "pending",
        { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } },
        h.clock.now(),
      );
      const next = await h.createResearchSession(VALID_CONFIGURATION_INPUT, first.principal);
      expect(next.session.status).toBe("pending");

      const completedUser = makeTestHarness();
      for (let i = 0; i < completedUser.settings.userMaxActiveSessions; i += 1) {
        await completedUser.seedSession({ status: "completed" });
      }
      const created = await completedUser.createResearchSession(
        VALID_CONFIGURATION_INPUT,
        completedUser.userPrincipal(),
      );
      expect(created.session.status).toBe("pending");
    });
  });

  it("marks the session failed with internal_error and raises INTERNAL_ERROR when scheduling fails", async () => {
    const h = makeTestHarness();
    h.scheduler.failWith(new Error("queue down"));
    const code = await codeOf(
      h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal()),
    );
    expect(code).toBe("INTERNAL_ERROR");

    const id = h.scheduler.requests[0]?.sessionId as string;
    const stored = await h.repo.findById(id);
    expect(stored?.status).toBe("failed");
    expect(stored?.failure).toEqual({ code: "internal_error", failedAtStatus: "pending" });
    expect(await h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
  });

  it("rejects the system principal with FORBIDDEN and creates nothing", async () => {
    const h = makeTestHarness();
    const code = await codeOf(
      h.createResearchSession(VALID_CONFIGURATION_INPUT, h.systemPrincipal()),
    );
    expect(code).toBe("FORBIDDEN");
    expect(h.scheduler.requests).toHaveLength(0);
    expect(h.anonymousRepo.all()).toHaveLength(0);
  });
});

describe("createResearchSession anonymousExpiresAt", () => {
  it("equals creation time plus the TTL for a new Anonymous_Session", async () => {
    const h = makeTestHarness();
    const created = h.clock.now();
    const result = await h.createResearchSession(VALID_CONFIGURATION_INPUT, h.anonymousPrincipal());
    expect(result.anonymousExpiresAt?.getTime()).toBe(
      created.getTime() + h.settings.anonymousSessionTtlSeconds * 1000,
    );
  });

  it("equals creation time plus the TTL for an existing Anonymous_Session", async () => {
    const h = makeTestHarness();
    const created = h.clock.now();
    const first = await h.createAnonymousSession();
    await h.repo.conditionalUpdateStatus(
      first.sessionId,
      "pending",
      { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } },
      h.clock.now(),
    );
    h.clock.advanceSeconds(60);
    const second = await h.createResearchSession(VALID_CONFIGURATION_INPUT, first.principal);
    expect(second.anonymousCredential).toBeUndefined();
    expect(second.anonymousExpiresAt?.getTime()).toBe(
      created.getTime() + h.settings.anonymousSessionTtlSeconds * 1000,
    );
  });

  it("has no anonymousExpiresAt field for a user Principal", async () => {
    const h = makeTestHarness();
    const result = await h.createResearchSession(VALID_CONFIGURATION_INPUT, h.userPrincipal());
    expect(result).not.toHaveProperty("anonymousExpiresAt");
  });
});
