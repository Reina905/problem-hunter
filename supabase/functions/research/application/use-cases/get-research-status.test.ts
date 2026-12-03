import { SessionViewSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { makeTestHarness, VALID_CONFIGURATION } from "../../testing/test-harness.ts";
import { ApplicationError, errorMapper, SAFE_MESSAGES } from "../errors.ts";

async function codeOf(promise: Promise<unknown>): Promise<ApplicationError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApplicationError) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("GetResearchStatus", () => {
  it("returns the full view to the owning user", async () => {
    const h = makeTestHarness();
    const session = await h.seedSession({ owner: { kind: "user", userId: "user-1" } });

    const view = await h.getResearchStatus(session.id, h.userPrincipal("user-1"));

    expect(SessionViewSchema.parse(view)).toEqual(view);
    expect(view).toEqual({
      id: session.id,
      status: "pending",
      configuration: VALID_CONFIGURATION,
      scope: "standard",
      isSaved: false,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    });
  });

  it("includes failureCode for a failed session", async () => {
    const h = makeTestHarness();
    const session = await h.seedSession({ status: "failed" });
    const view = await h.getResearchStatus(session.id, h.userPrincipal("user-1"));
    expect(view.status).toBe("failed");
    expect(view.failureCode).toBe("internal_error");
  });

  it("returns the view to the owning anonymous session", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    const view = await h.getResearchStatus(anon.sessionId, anon.principal);
    expect(view.id).toBe(anon.sessionId);
    expect(JSON.stringify(view)).not.toContain(anon.credential);
  });

  it("rejects a non-UUID id with VALIDATION_FAILED", async () => {
    const h = makeTestHarness();
    for (const bad of ["not-a-uuid", "", "123", "1; DROP TABLE research_sessions"]) {
      const error = await codeOf(h.getResearchStatus(bad, h.userPrincipal()));
      expect(error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("returns an identical NOT_FOUND for another user, another anonymous session, and a missing id", async () => {
    const h = makeTestHarness();
    const userSession = await h.seedSession({ owner: { kind: "user", userId: "user-1" } });
    const anonA = await h.createAnonymousSession();
    const anonB = await h.createAnonymousSession();
    const missingId = "ffffffff-ffff-4fff-8fff-ffffffffffff";

    const errors = [
      await codeOf(h.getResearchStatus(userSession.id, h.userPrincipal("user-2"))),
      await codeOf(h.getResearchStatus(userSession.id, anonA.principal)),
      await codeOf(h.getResearchStatus(anonA.sessionId, anonB.principal)),
      await codeOf(h.getResearchStatus(anonA.sessionId, h.userPrincipal("user-1"))),
      await codeOf(h.getResearchStatus(missingId, h.userPrincipal("user-1"))),
      await codeOf(h.getResearchStatus(missingId, anonA.principal)),
    ];

    for (const error of errors) {
      expect(error.code).toBe("NOT_FOUND");
      expect(error.message).toBe(SAFE_MESSAGES.NOT_FOUND);
      expect(errorMapper(error)).toEqual(errorMapper(errors[0]));
    }
  });

  it("raises AUTHENTICATION_REQUIRED for an unknown credential", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    const error = await codeOf(
      h.getResearchStatus(anon.sessionId, h.anonymousPrincipal("unknown")),
    );
    expect(error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("raises AUTHENTICATION_REQUIRED for an anonymous principal without a credential", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    const error = await codeOf(h.getResearchStatus(anon.sessionId, h.anonymousPrincipal()));
    expect(error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("raises AUTHENTICATION_REQUIRED for an expired credential", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();
    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds);
    const error = await codeOf(h.getResearchStatus(anon.sessionId, anon.principal));
    expect(error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("raises FORBIDDEN for the system principal", async () => {
    const h = makeTestHarness();
    const session = await h.seedSession();
    const error = await codeOf(h.getResearchStatus(session.id, h.systemPrincipal()));
    expect(error.code).toBe("FORBIDDEN");
  });
});
