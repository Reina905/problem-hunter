import { describe, expect, it, vi } from "vitest";
import type { ResearchSession } from "../domain/research-session.ts";
import type { RepositoryOperationName } from "../testing/in-memory-research-session-repository.ts";
import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "../testing/test-harness.ts";
import { ApplicationError, errorMapper } from "./errors.ts";

/** Marker placed in every injected error; it must never reach an ApiError. */
const SECRET = "SECRET-internal-detail-db-password";

function injected(): Error {
  return new Error(SECRET, { cause: { SECRET } });
}

/** The use case failed with INTERNAL_ERROR, directly or via errorMapper, and leaked nothing. */
async function expectInternalError(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => ({ caught }),
  );
  expect(error, "use case should have rejected").toBeDefined();
  const caught = error?.caught;
  if (caught instanceof ApplicationError) expect(caught.code).toBe("INTERNAL_ERROR");
  const mapped = errorMapper(caught);
  expect(mapped.code).toBe("INTERNAL_ERROR");
  expect(JSON.stringify(mapped)).not.toContain(SECRET);
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (error) {
    return error instanceof ApplicationError ? error.code : "raw";
  }
}

type Armed = { readonly op: RepositoryOperationName; readonly phase: "before" | "after" } | null;

function makeInjectable() {
  let armed: Armed = null;
  const h = makeTestHarness({
    hooks: {
      before(op) {
        if (armed?.op === op && armed.phase === "before") throw injected();
      },
      after(op) {
        if (armed?.op === op && armed.phase === "after") throw injected();
      },
    },
  });
  return {
    h,
    arm(op: RepositoryOperationName, phase: "before" | "after" = "before") {
      armed = { op, phase };
    },
    disarm() {
      armed = null;
    },
  };
}

type Injectable = ReturnType<typeof makeInjectable>;

/** Committed sessions by id (read with hooks disarmed), for before/after comparison. */
async function snapshot(
  ctx: Injectable,
  ids: readonly string[],
): Promise<(ResearchSession | null)[]> {
  ctx.disarm();
  return Promise.all(ids.map((id) => ctx.h.repo.findById(id)));
}

function failNow(target: object, method: string): void {
  vi.spyOn(target as Record<string, (...args: never[]) => unknown>, method).mockImplementation(
    () => {
      throw injected();
    },
  );
}

describe("failure injection: CreateResearchSession", () => {
  it.each(["insertIfUnderActiveCap"] as const)("repo %s failure leaves no session", async (op) => {
    const ctx = makeInjectable();
    ctx.arm(op);
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal()),
    );
    ctx.disarm();
    expect(await ctx.h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
    expect(ctx.h.scheduler.requests).toEqual([]);
  });

  it("insert failing after commit propagates the error and keeps the committed pending session", async () => {
    const ctx = makeInjectable();
    ctx.arm("insertIfUnderActiveCap", "after");
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal()),
    );
    ctx.disarm();
    expect(await ctx.h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(1);
    expect(ctx.h.scheduler.requests).toEqual([]);
  });

  it.each([
    ["clock", (c: Injectable) => failNow(c.h.clock, "now")],
    ["id generator", (c: Injectable) => failNow(c.h.ids, "nextId")],
  ])("%s failure for a user raises INTERNAL_ERROR and creates nothing", async (_n, inject) => {
    const ctx = makeInjectable();
    inject(ctx);
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal()),
    );
    expect(await ctx.h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
    expect(ctx.h.anonymousRepo.all()).toEqual([]);
  });

  it.each([
    ["id generator", (c: Injectable) => failNow(c.h.ids, "nextId")],
    ["credential generator", (c: Injectable) => failNow(c.h.credentials, "generate")],
    ["hasher", (c: Injectable) => failNow(c.h.hasher, "hash")],
    ["anonymous repo create", (c: Injectable) => c.h.anonymousRepo.failCreateWith(injected())],
  ])("%s failure for a new visitor creates no session and no credential", async (_n, inject) => {
    const ctx = makeInjectable();
    inject(ctx);
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.anonymousPrincipal()),
    );
    expect(ctx.h.anonymousRepo.all()).toEqual([]);
    expect(ctx.h.scheduler.requests).toEqual([]);
  });

  it("anonymous insert failure leaves no session for the new Anonymous_Session", async () => {
    const ctx = makeInjectable();
    ctx.arm("insertIfUnderActiveCap");
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.anonymousPrincipal()),
    );
    ctx.disarm();
    const [record] = ctx.h.anonymousRepo.all();
    expect(record).toBeDefined();
    expect(
      await ctx.h.repo.countActiveForOwner({
        kind: "anonymous",
        anonymousSessionId: record?.id ?? "",
      }),
    ).toBe(0);
  });

  it.each([
    ["hasher", (c: Injectable) => failNow(c.h.hasher, "hash")],
    ["anonymous repo find", (c: Injectable) => c.h.anonymousRepo.failFindWith(injected())],
    ["clock", (c: Injectable) => failNow(c.h.clock, "now")],
  ])("%s failure for a returning visitor creates no session", async (_n, inject) => {
    const ctx = makeInjectable();
    const existing = await ctx.h.createAnonymousSession();
    await ctx.h.failResearchSession(existing.sessionId, "internal_error", ctx.h.systemPrincipal());
    const before = await snapshot(ctx, [existing.sessionId]);
    inject(ctx);
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, existing.principal),
    );
    expect(await snapshot(ctx, [existing.sessionId])).toEqual(before);
    expect(ctx.h.anonymousRepo.all()).toHaveLength(1);
  });

  it("scheduler rejection propagates, mapped to INTERNAL_ERROR; the pending session stays as committed", async () => {
    const ctx = makeInjectable();
    ctx.h.scheduler.rejectWith(injected());
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal()),
    );
    expect(await ctx.h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(1);
  });

  it("scheduler failure raises INTERNAL_ERROR and leaves the session failed with internal_error", async () => {
    const ctx = makeInjectable();
    ctx.h.scheduler.failWith(injected());
    const outcome = ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal());
    await expectInternalError(outcome);
    const sessionId = ctx.h.scheduler.requests[0]?.sessionId ?? "";
    const stored = await ctx.h.repo.findById(sessionId);
    expect(stored?.status).toBe("failed");
    expect(stored?.failure).toEqual({ code: "internal_error", failedAtStatus: "pending" });
    expect(await ctx.h.repo.countActiveForOwner({ kind: "user", userId: "user-1" })).toBe(0);
  });

  it("scheduler failure followed by a failing status update still raises a mapped INTERNAL_ERROR", async () => {
    const ctx = makeInjectable();
    ctx.h.scheduler.failWith(injected());
    ctx.arm("conditionalUpdateStatus");
    await expectInternalError(
      ctx.h.createResearchSession(VALID_CONFIGURATION_INPUT, ctx.h.userPrincipal()),
    );
    const sessionId = ctx.h.scheduler.requests[0]?.sessionId ?? "";
    expect((await snapshot(ctx, [sessionId]))[0]?.status).toBe("pending");
  });
});

describe("failure injection: GetResearchStatus", () => {
  it.each(["findById"] as const)("repo %s failure raises INTERNAL_ERROR", async (op) => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "pain_discovery" });
    const before = await snapshot(ctx, [seeded.id]);
    ctx.arm(op);
    await expectInternalError(ctx.h.getResearchStatus(seeded.id, ctx.h.userPrincipal()));
    expect(await snapshot(ctx, [seeded.id])).toEqual(before);
  });

  it.each([
    ["hasher", (c: Injectable) => failNow(c.h.hasher, "hash")],
    ["anonymous repo find", (c: Injectable) => c.h.anonymousRepo.failFindWith(injected())],
    ["clock", (c: Injectable) => failNow(c.h.clock, "now")],
  ])("%s failure for an anonymous principal raises INTERNAL_ERROR", async (_n, inject) => {
    const ctx = makeInjectable();
    const created = await ctx.h.createAnonymousSession();
    const before = await snapshot(ctx, [created.sessionId]);
    inject(ctx);
    await expectInternalError(ctx.h.getResearchStatus(created.sessionId, created.principal));
    expect(await snapshot(ctx, [created.sessionId])).toEqual(before);
  });
});

describe("failure injection: SaveResearchSession", () => {
  it.each(["findById", "setSaved"] as const)(
    "direct save: repo %s failure leaves the session unsaved",
    async (op) => {
      const ctx = makeInjectable();
      const seeded = await ctx.h.seedSession({ owner: { kind: "user", userId: "user-1" } });
      const before = await snapshot(ctx, [seeded.id]);
      ctx.arm(op);
      await expectInternalError(ctx.h.saveResearchSession(seeded.id, ctx.h.userPrincipal()));
      expect(await snapshot(ctx, [seeded.id])).toEqual(before);
    },
  );

  it("direct save: failure after the committed write keeps the session saved", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ owner: { kind: "user", userId: "user-1" } });
    ctx.arm("setSaved", "after");
    await expectInternalError(ctx.h.saveResearchSession(seeded.id, ctx.h.userPrincipal()));
    expect((await snapshot(ctx, [seeded.id]))[0]?.isSaved).toBe(true);
  });

  it("direct save: clock failure changes nothing", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ owner: { kind: "user", userId: "user-1" } });
    const before = await snapshot(ctx, [seeded.id]);
    failNow(ctx.h.clock, "now");
    await expectInternalError(ctx.h.saveResearchSession(seeded.id, ctx.h.userPrincipal()));
    expect(await snapshot(ctx, [seeded.id])).toEqual(before);
  });

  it.each([
    ["hasher", (c: Injectable) => failNow(c.h.hasher, "hash")],
    ["anonymous repo find", (c: Injectable) => c.h.anonymousRepo.failFindWith(injected())],
    ["clock", (c: Injectable) => failNow(c.h.clock, "now")],
    ["conditionalChangeOwner", (c: Injectable) => c.arm("conditionalChangeOwner")],
  ])("transfer: %s failure leaves ownership with the anonymous session", async (_n, inject) => {
    const ctx = makeInjectable();
    const created = await ctx.h.createAnonymousSession();
    const before = await snapshot(ctx, [created.sessionId]);
    inject(ctx);
    await expectInternalError(
      ctx.h.saveResearchSession(created.sessionId, ctx.h.userPrincipal(), created.credential),
    );
    expect(await snapshot(ctx, [created.sessionId])).toEqual(before);
  });

  it("transfer: setSaved failure keeps the committed ownership change and the session unsaved", async () => {
    const ctx = makeInjectable();
    const created = await ctx.h.createAnonymousSession();
    ctx.arm("setSaved");
    await expectInternalError(
      ctx.h.saveResearchSession(created.sessionId, ctx.h.userPrincipal(), created.credential),
    );
    const [stored] = await snapshot(ctx, [created.sessionId]);
    expect(stored?.owner).toEqual({ kind: "user", userId: "user-1" });
    expect(stored?.isSaved).toBe(false);
    // The owner can finish the save directly.
    const retried = await ctx.h.saveResearchSession(created.sessionId, ctx.h.userPrincipal());
    expect(retried.isSaved).toBe(true);
  });
});

describe("failure injection: AdvanceResearchSession", () => {
  it("repo conditionalUpdateStatus failure changes nothing and requests no stage", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "pending" });
    const before = await snapshot(ctx, [seeded.id]);
    ctx.arm("conditionalUpdateStatus");
    await expectInternalError(
      ctx.h.advanceResearchSession(seeded.id, "pending", ctx.h.systemPrincipal()),
    );
    expect(await snapshot(ctx, [seeded.id])).toEqual(before);
    expect(ctx.h.scheduler.requests).toEqual([]);
  });

  it("failure after the committed update keeps the advanced status", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "pending" });
    ctx.arm("conditionalUpdateStatus", "after");
    await expectInternalError(
      ctx.h.advanceResearchSession(seeded.id, "pending", ctx.h.systemPrincipal()),
    );
    expect((await snapshot(ctx, [seeded.id]))[0]?.status).toBe("audience_research");
    expect(ctx.h.scheduler.requests).toEqual([]);
  });

  it("clock failure changes nothing", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "pending" });
    const before = await snapshot(ctx, [seeded.id]);
    failNow(ctx.h.clock, "now");
    await expectInternalError(
      ctx.h.advanceResearchSession(seeded.id, "pending", ctx.h.systemPrincipal()),
    );
    expect(await snapshot(ctx, [seeded.id])).toEqual(before);
  });

  it("scheduler rejection propagates mapped to INTERNAL_ERROR and the committed status is not reverted", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "pending" });
    ctx.h.scheduler.rejectWith(injected());
    await expectInternalError(
      ctx.h.advanceResearchSession(seeded.id, "pending", ctx.h.systemPrincipal()),
    );
    expect((await snapshot(ctx, [seeded.id]))[0]?.status).toBe("audience_research");
  });
});

describe("failure injection: FailResearchSession", () => {
  it.each(["findById", "conditionalUpdateStatus"] as const)(
    "repo %s failure leaves the session active",
    async (op) => {
      const ctx = makeInjectable();
      const seeded = await ctx.h.seedSession({ status: "market_research" });
      const before = await snapshot(ctx, [seeded.id]);
      ctx.arm(op);
      await expectInternalError(
        ctx.h.failResearchSession(seeded.id, "internal_error", ctx.h.systemPrincipal()),
      );
      expect(await snapshot(ctx, [seeded.id])).toEqual(before);
    },
  );

  it("failure after the committed update keeps the failed session and its record", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "market_research" });
    ctx.arm("conditionalUpdateStatus", "after");
    await expectInternalError(
      ctx.h.failResearchSession(seeded.id, "internal_error", ctx.h.systemPrincipal()),
    );
    const [stored] = await snapshot(ctx, [seeded.id]);
    expect(stored?.status).toBe("failed");
    expect(stored?.failure).toEqual({ code: "internal_error", failedAtStatus: "market_research" });
  });

  it("clock failure leaves the session active", async () => {
    const ctx = makeInjectable();
    const seeded = await ctx.h.seedSession({ status: "market_research" });
    const before = await snapshot(ctx, [seeded.id]);
    failNow(ctx.h.clock, "now");
    await expectInternalError(
      ctx.h.failResearchSession(seeded.id, "internal_error", ctx.h.systemPrincipal()),
    );
    expect(await snapshot(ctx, [seeded.id])).toEqual(before);
  });

  it("an unrelated injected failure never turns a missing session into a different specified code", async () => {
    const ctx = makeInjectable();
    expect(
      await codeOf(
        ctx.h.failResearchSession(
          "00000000-0000-4000-8000-0000000000aa",
          "internal_error",
          ctx.h.systemPrincipal(),
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});
