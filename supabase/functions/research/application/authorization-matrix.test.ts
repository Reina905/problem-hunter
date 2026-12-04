import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import type { Principal } from "../domain/principal.ts";
import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "../testing/test-harness.ts";
import { ApplicationError, errorMapper } from "./errors.ts";

// Feature: research-core, Property 10: Ownership gates every read and write, indistinguishably from absence
// **Validates: Requirements 8.1, 8.2, 8.3, 8.5, 16.3**

const MISSING_ID = "00000000-0000-4000-8000-0000000000ff";
const UNKNOWN_CREDENTIAL = "credential-that-was-never-issued";

/** Runs `action`, returning the mapped API error it raises (fails if it does not raise). */
async function rejection(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(ApplicationError);
    return errorMapper(error);
  }
  throw new Error("expected the action to be rejected");
}

async function setup() {
  const h = makeTestHarness();
  const owner = h.userPrincipal("owner-user");
  const otherUser = h.userPrincipal("other-user");
  const ownedByUser = await h.seedSession({ owner: { kind: "user", userId: "owner-user" } });
  const ownerAnon = await h.createAnonymousSession();
  const otherAnon = await h.createAnonymousSession();

  /** Everything observable about stored state, for no-change assertions. */
  const snapshot = async () => ({
    user: await h.repo.findById(ownedByUser.id),
    anon: await h.repo.findById(ownerAnon.sessionId),
    requests: [...h.scheduler.requests],
    anonymousRecords: h.anonymousRepo.all(),
  });
  return { h, owner, otherUser, ownedByUser, ownerAnon, otherAnon, snapshot };
}

describe("GetResearchStatus authorization matrix", () => {
  it("lets the owner read (user and anonymous)", async () => {
    const { h, owner, ownedByUser, ownerAnon } = await setup();
    expect((await h.getResearchStatus(ownedByUser.id, owner)).id).toBe(ownedByUser.id);
    expect((await h.getResearchStatus(ownerAnon.sessionId, ownerAnon.principal)).id).toBe(
      ownerAnon.sessionId,
    );
  });

  it("answers non-owners exactly as it answers a missing session, without changing state", async () => {
    const { h, owner, otherUser, ownedByUser, ownerAnon, otherAnon, snapshot } = await setup();
    const before = await snapshot();

    const missingForUser = await rejection(() => h.getResearchStatus(MISSING_ID, otherUser));
    const missingForAnon = await rejection(() =>
      h.getResearchStatus(MISSING_ID, otherAnon.principal),
    );
    expect(missingForUser.code).toBe("NOT_FOUND");

    // Another registered user, and another anonymous session, on both owner kinds.
    expect(await rejection(() => h.getResearchStatus(ownedByUser.id, otherUser))).toEqual(
      missingForUser,
    );
    expect(await rejection(() => h.getResearchStatus(ownerAnon.sessionId, otherUser))).toEqual(
      missingForUser,
    );
    expect(await rejection(() => h.getResearchStatus(ownedByUser.id, otherAnon.principal))).toEqual(
      missingForAnon,
    );
    expect(
      await rejection(() => h.getResearchStatus(ownerAnon.sessionId, otherAnon.principal)),
    ).toEqual(missingForAnon);
    // The owner of one session cannot read the other kind's session either.
    expect(await rejection(() => h.getResearchStatus(ownedByUser.id, ownerAnon.principal))).toEqual(
      missingForAnon,
    );
    expect(await rejection(() => h.getResearchStatus(ownerAnon.sessionId, owner))).toEqual(
      missingForUser,
    );

    expect(await snapshot()).toEqual(before);
  });

  it("treats an expired anonymous session like an unknown credential, for existing and missing ids", async () => {
    const { h, ownedByUser, ownerAnon, snapshot } = await setup();
    const unknown = await rejection(() =>
      h.getResearchStatus(ownerAnon.sessionId, h.anonymousPrincipal(UNKNOWN_CREDENTIAL)),
    );
    expect(unknown.code).toBe("AUTHENTICATION_REQUIRED");

    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1);
    const before = await snapshot();
    for (const id of [ownerAnon.sessionId, ownedByUser.id, MISSING_ID]) {
      expect(await rejection(() => h.getResearchStatus(id, ownerAnon.principal))).toEqual(unknown);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("rejects a wrong-type principal identically for existing and missing sessions", async () => {
    const { h, ownedByUser, snapshot } = await setup();
    const before = await snapshot();
    const onMissing = await rejection(() => h.getResearchStatus(MISSING_ID, h.systemPrincipal()));
    expect(onMissing.code).toBe("FORBIDDEN");
    expect(await rejection(() => h.getResearchStatus(ownedByUser.id, h.systemPrincipal()))).toEqual(
      onMissing,
    );
    expect(await snapshot()).toEqual(before);
  });
});

describe("SaveResearchSession authorization matrix", () => {
  it("lets the owner save once, and a repeat is rejected with ALREADY_SAVED", async () => {
    const { h, owner, ownedByUser } = await setup();
    const first = await h.saveResearchSession(ownedByUser.id, owner);
    expect(first.isSaved).toBe(true);
    expect((await rejection(() => h.saveResearchSession(ownedByUser.id, owner))).code).toBe(
      "ALREADY_SAVED",
    );
  });

  it("lets the credential's anonymous owner transfer the session to the saving user", async () => {
    const { h, otherUser, ownerAnon } = await setup();
    const saved = await h.saveResearchSession(ownerAnon.sessionId, otherUser, ownerAnon.credential);
    expect(saved.isSaved).toBe(true);
    expect((await h.repo.findById(ownerAnon.sessionId))?.owner).toEqual({
      kind: "user",
      userId: "other-user",
    });
  });

  it("answers a non-owning user exactly as it answers a missing session, without changing state", async () => {
    const { h, otherUser, ownedByUser, ownerAnon, snapshot } = await setup();
    const before = await snapshot();
    const missing = await rejection(() => h.saveResearchSession(MISSING_ID, otherUser));
    expect(missing.code).toBe("NOT_FOUND");
    expect(await rejection(() => h.saveResearchSession(ownedByUser.id, otherUser))).toEqual(
      missing,
    );
    // A user cannot save an anonymous-owned session without the credential.
    expect(await rejection(() => h.saveResearchSession(ownerAnon.sessionId, otherUser))).toEqual(
      missing,
    );
    expect(await snapshot()).toEqual(before);
  });

  it("answers a transfer with another anonymous session's credential as a missing session, without changing state", async () => {
    const { h, otherUser, ownedByUser, ownerAnon, otherAnon, snapshot } = await setup();
    const before = await snapshot();
    const missing = await rejection(() =>
      h.saveResearchSession(MISSING_ID, otherUser, otherAnon.credential),
    );
    expect(missing.code).toBe("NOT_FOUND");
    expect(
      await rejection(() =>
        h.saveResearchSession(ownerAnon.sessionId, otherUser, otherAnon.credential),
      ),
    ).toEqual(missing);
    expect(
      await rejection(() => h.saveResearchSession(ownedByUser.id, otherUser, otherAnon.credential)),
    ).toEqual(missing);
    expect(await snapshot()).toEqual(before);
  });

  it("treats an expired anonymous credential like an unknown one, without changing state", async () => {
    const { h, otherUser, ownerAnon, snapshot } = await setup();
    const unknown = await rejection(() =>
      h.saveResearchSession(ownerAnon.sessionId, otherUser, UNKNOWN_CREDENTIAL),
    );
    expect(unknown.code).toBe("AUTHENTICATION_REQUIRED");

    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1);
    const before = await snapshot();
    for (const id of [ownerAnon.sessionId, MISSING_ID]) {
      expect(
        await rejection(() => h.saveResearchSession(id, otherUser, ownerAnon.credential)),
      ).toEqual(unknown);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("rejects wrong-type principals identically for existing and missing sessions", async () => {
    const { h, ownedByUser, ownerAnon, snapshot } = await setup();
    const before = await snapshot();
    for (const [principal, code] of [
      [h.systemPrincipal(), "FORBIDDEN"],
      [ownerAnon.principal, "AUTHENTICATION_REQUIRED"],
      [h.anonymousPrincipal(), "AUTHENTICATION_REQUIRED"],
    ] as const) {
      const onMissing = await rejection(() => h.saveResearchSession(MISSING_ID, principal));
      expect(onMissing.code).toBe(code);
      for (const id of [ownedByUser.id, ownerAnon.sessionId]) {
        expect(await rejection(() => h.saveResearchSession(id, principal))).toEqual(onMissing);
      }
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("Engine entry points (Advance, Fail) authorization matrix", () => {
  const nonSystemPrincipals = (h: Awaited<ReturnType<typeof setup>>["h"], anonymous: Principal) =>
    [
      ["owner user", h.userPrincipal("owner-user")],
      ["another registered user", h.userPrincipal("other-user")],
      ["anonymous session", anonymous],
      ["anonymous without credential", h.anonymousPrincipal()],
    ] as const;

  it("lets the system principal advance and fail", async () => {
    const { h, ownedByUser, ownerAnon } = await setup();
    const advanced = await h.advanceResearchSession(ownedByUser.id, "pending", h.systemPrincipal());
    expect(advanced.outcome).toBe("advanced");
    const failed = await h.failResearchSession(
      ownerAnon.sessionId,
      "internal_error",
      h.systemPrincipal(),
    );
    expect(failed.outcome).toBe("failed");
  });

  it.each(["pending", "audience_research", "failed"] as const)(
    "advance rejects every non-system principal as FORBIDDEN, same as for a missing session (status %s)",
    async (status: SessionStatus) => {
      const { h, otherAnon } = await setup();
      const seeded = await h.seedSession({ status });
      const before = await h.repo.findById(seeded.id);
      const requestsBefore = h.scheduler.requests.length;

      h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1); // expired anonymous
      for (const [, principal] of nonSystemPrincipals(h, otherAnon.principal)) {
        const onMissing = await rejection(() =>
          h.advanceResearchSession(MISSING_ID, status, principal),
        );
        expect(onMissing.code).toBe("FORBIDDEN");
        expect(
          await rejection(() => h.advanceResearchSession(seeded.id, status, principal)),
        ).toEqual(onMissing);
      }
      expect(await h.repo.findById(seeded.id)).toEqual(before);
      expect(h.scheduler.requests.length).toBe(requestsBefore);
    },
  );

  it.each(["pending", "audience_research", "completed"] as const)(
    "fail rejects every non-system principal as FORBIDDEN, same as for a missing session (status %s)",
    async (status: SessionStatus) => {
      const { h, otherAnon } = await setup();
      const seeded = await h.seedSession({ status });
      const before = await h.repo.findById(seeded.id);

      h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1);
      for (const [, principal] of nonSystemPrincipals(h, otherAnon.principal)) {
        const onMissing = await rejection(() =>
          h.failResearchSession(MISSING_ID, "internal_error", principal),
        );
        expect(onMissing.code).toBe("FORBIDDEN");
        expect(
          await rejection(() => h.failResearchSession(seeded.id, "internal_error", principal)),
        ).toEqual(onMissing);
      }
      expect(await h.repo.findById(seeded.id)).toEqual(before);
    },
  );
});

describe("CreateResearchSession authorization matrix", () => {
  it("creates for a registered user and for a valid anonymous credential, each owning only its own session", async () => {
    const { h, ownerAnon } = await setup();
    const forUser = await h.createResearchSession(
      VALID_CONFIGURATION_INPUT,
      h.userPrincipal("fresh-user"),
    );
    expect((await h.repo.findById(forUser.session.id))?.owner).toEqual({
      kind: "user",
      userId: "fresh-user",
    });
    // The new session is invisible to every other principal.
    const hidden = await rejection(() =>
      h.getResearchStatus(forUser.session.id, h.userPrincipal("other-user")),
    );
    expect(hidden).toEqual(
      await rejection(() => h.getResearchStatus(MISSING_ID, h.userPrincipal("other-user"))),
    );
    expect(await h.getResearchStatus(forUser.session.id, h.userPrincipal("fresh-user"))).toEqual(
      forUser.session,
    );
    expect(ownerAnon.credential.length).toBeGreaterThan(0);
  });

  it("rejects an expired or unknown anonymous credential identically, creating nothing", async () => {
    const { h, ownerAnon, snapshot } = await setup();
    const unknown = await rejection(() =>
      h.createResearchSession(VALID_CONFIGURATION_INPUT, h.anonymousPrincipal(UNKNOWN_CREDENTIAL)),
    );
    expect(unknown.code).toBe("AUTHENTICATION_REQUIRED");

    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds + 1);
    const before = await snapshot();
    expect(
      await rejection(() =>
        h.createResearchSession(VALID_CONFIGURATION_INPUT, ownerAnon.principal),
      ),
    ).toEqual(unknown);
    expect(await snapshot()).toEqual(before);
  });

  it("rejects a system principal as FORBIDDEN, creating nothing", async () => {
    const { h, snapshot } = await setup();
    const before = await snapshot();
    const error = await rejection(() =>
      h.createResearchSession(VALID_CONFIGURATION_INPUT, h.systemPrincipal()),
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(await snapshot()).toEqual(before);
  });
});
