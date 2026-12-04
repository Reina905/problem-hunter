import { describe, expect, it } from "vitest";
import { makeTestHarness } from "../testing/test-harness.ts";
import { ApplicationError } from "./errors.ts";
import { makeExportOwnerResolver } from "./export-owner.ts";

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
  const resolve = makeExportOwnerResolver({
    anonymousRepo: h.anonymousRepo,
    hasher: h.hasher,
    clock: h.clock,
  });
  return { h, resolve };
}

describe("makeExportOwnerResolver", () => {
  it("returns the user identifier for a user Principal", async () => {
    const { h, resolve } = setup();
    expect(await resolve(h.userPrincipal("user-7"))).toEqual({ kind: "user", userId: "user-7" });
  });

  it("returns the Anonymous_Session found by credential hash", async () => {
    const { h, resolve } = setup();
    const anon = await h.createAnonymousSession();
    expect(await resolve(anon.principal)).toEqual({
      kind: "anonymous",
      anonymousSessionId: anon.anonymousSessionId,
    });
  });

  it("rejects an unknown credential with AUTHENTICATION_REQUIRED", async () => {
    const { h, resolve } = setup();
    expect(await codeOf(resolve(h.anonymousPrincipal("never-issued")))).toBe(
      "AUTHENTICATION_REQUIRED",
    );
  });

  it("rejects an absent credential with AUTHENTICATION_REQUIRED", async () => {
    const { h, resolve } = setup();
    expect(await codeOf(resolve(h.anonymousPrincipal()))).toBe("AUTHENTICATION_REQUIRED");
  });

  it("rejects an expired credential with AUTHENTICATION_REQUIRED", async () => {
    const { h, resolve } = setup();
    const anon = await h.createAnonymousSession();
    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds);
    expect(await codeOf(resolve(anon.principal))).toBe("AUTHENTICATION_REQUIRED");
  });

  it("refuses a system Principal with FORBIDDEN", async () => {
    const { h, resolve } = setup();
    expect(await codeOf(resolve(h.systemPrincipal()))).toBe("FORBIDDEN");
  });
});
