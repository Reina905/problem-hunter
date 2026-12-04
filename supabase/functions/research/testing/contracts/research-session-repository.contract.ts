import { beforeEach, describe, expect, it } from "vitest";
import type { ResearchSessionRepository } from "../../application/ports/research-session-repository.ts";
import type { ResearchConfiguration } from "../../domain/configuration.ts";
import type { Owner } from "../../domain/owner.ts";
import { createResearchSession, type ResearchSession } from "../../domain/research-session.ts";

const configuration: ResearchConfiguration = {
  audience: "Freelance designers",
  region: "Chile",
  languages: ["es", "en"],
};
const now = new Date("2025-01-01T00:00:00.000Z");
const later = new Date("2025-01-01T01:00:00.000Z");
const alice: Owner = { kind: "user", userId: "user-alice" };
const bob: Owner = { kind: "user", userId: "user-bob" };
const visitor: Owner = { kind: "anonymous", anonymousSessionId: "anon-1" };

function build(id: string, owner: Owner): ResearchSession {
  return createResearchSession({ id, owner, configuration, now });
}

/**
 * Behavior every ResearchSessionRepository implementation must satisfy.
 * Uses only port methods, so it runs unchanged against the in-memory double
 * and a future Supabase repository.
 */
export function runResearchSessionRepositoryContractSuite(
  createRepository: () => ResearchSessionRepository | Promise<ResearchSessionRepository>,
): void {
  describe("ResearchSessionRepository contract", () => {
    let repository: ResearchSessionRepository;

    beforeEach(async () => {
      repository = await createRepository();
    });

    describe("insertIfUnderActiveCap", () => {
      it("applies while the owner is under the maximum", async () => {
        const result = await repository.insertIfUnderActiveCap(build("s1", alice), 2);
        expect(result).toEqual({ applied: true });
        expect(await repository.findById("s1")).toEqual(build("s1", alice));
      });

      it("does not apply at the maximum and stores nothing", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 1);
        const result = await repository.insertIfUnderActiveCap(build("s2", alice), 1);
        expect(result).toEqual({ applied: false, reason: "LIMIT_EXCEEDED" });
        expect(await repository.findById("s2")).toBeNull();
        expect(await repository.countActiveForOwner(alice)).toBe(1);
      });

      it("does not count completed or failed sessions", async () => {
        await repository.insertIfUnderActiveCap(build("done", alice), 5);
        await repository.insertIfUnderActiveCap(build("bad", alice), 5);
        // The repository stores statuses; it does not police the lifecycle, so any expected-status match applies.
        await repository.conditionalUpdateStatus(
          "done",
          "pending",
          { status: "completed", failure: null },
          later,
        );
        await repository.conditionalUpdateStatus(
          "bad",
          "pending",
          { status: "failed", failure: { code: "timeout", failedAtStatus: "pending" } },
          later,
        );
        expect(await repository.countActiveForOwner(alice)).toBe(0);

        const result = await repository.insertIfUnderActiveCap(build("next", alice), 1);
        expect(result).toEqual({ applied: true });
      });

      it("applies the cap per owner", async () => {
        await repository.insertIfUnderActiveCap(build("a1", alice), 1);
        const result = await repository.insertIfUnderActiveCap(build("b1", bob), 1);
        expect(result).toEqual({ applied: true });
      });
    });

    describe("findById", () => {
      it("returns the stored session", async () => {
        const session = build("s1", visitor);
        await repository.insertIfUnderActiveCap(session, 3);
        expect(await repository.findById("s1")).toEqual(session);
      });

      it("returns null for an unknown id", async () => {
        expect(await repository.findById("missing")).toBeNull();
      });
    });

    describe("countActiveForOwner", () => {
      it("counts only the given owner's non-terminal sessions", async () => {
        await repository.insertIfUnderActiveCap(build("a1", alice), 10);
        await repository.insertIfUnderActiveCap(build("a2", alice), 10);
        await repository.insertIfUnderActiveCap(build("b1", bob), 10);
        await repository.insertIfUnderActiveCap(build("v1", visitor), 10);
        expect(await repository.countActiveForOwner(alice)).toBe(2);
        expect(await repository.countActiveForOwner(bob)).toBe(1);
        expect(await repository.countActiveForOwner(visitor)).toBe(1);
        expect(await repository.countActiveForOwner({ kind: "user", userId: "nobody" })).toBe(0);
      });

      it("distinguishes owner kinds even with equal identifiers", async () => {
        await repository.insertIfUnderActiveCap(build("a1", { kind: "user", userId: "same" }), 10);
        expect(
          await repository.countActiveForOwner({ kind: "anonymous", anonymousSessionId: "same" }),
        ).toBe(0);
      });
    });

    describe("conditionalUpdateStatus", () => {
      it("applies when the expected status matches and returns the updated session", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        const result = await repository.conditionalUpdateStatus(
          "s1",
          "pending",
          { status: "audience_research", failure: null },
          later,
        );
        expect(result.applied).toBe(true);
        expect(result.session?.status).toBe("audience_research");
        expect(result.session?.updatedAt).toEqual(later);
        expect(await repository.findById("s1")).toEqual(result.session);
      });

      it("persists a failure record together with the failed status", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        const failure = { code: "provider_error", failedAtStatus: "pending" } as const;
        const result = await repository.conditionalUpdateStatus(
          "s1",
          "pending",
          { status: "failed", failure },
          later,
        );
        expect(result.applied).toBe(true);
        expect((await repository.findById("s1"))?.failure).toEqual(failure);
      });

      it("returns not-applied with the current session on a status mismatch, without throwing", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        await repository.conditionalUpdateStatus(
          "s1",
          "pending",
          { status: "audience_research", failure: null },
          later,
        );
        const result = await repository.conditionalUpdateStatus(
          "s1",
          "pending",
          { status: "audience_research", failure: null },
          later,
        );
        expect(result.applied).toBe(false);
        expect(result.session?.status).toBe("audience_research");
      });

      it("returns not-applied with a null session for an unknown id", async () => {
        const result = await repository.conditionalUpdateStatus(
          "missing",
          "pending",
          { status: "audience_research", failure: null },
          later,
        );
        expect(result).toEqual({ applied: false, session: null });
      });
    });

    describe("conditionalChangeOwner", () => {
      it("applies when the expected owner matches", async () => {
        await repository.insertIfUnderActiveCap(build("s1", visitor), 3);
        const result = await repository.conditionalChangeOwner("s1", visitor, alice, later);
        expect(result.applied).toBe(true);
        expect(result.session?.owner).toEqual(alice);
        expect((await repository.findById("s1"))?.owner).toEqual(alice);
        expect(await repository.countActiveForOwner(alice)).toBe(1);
        expect(await repository.countActiveForOwner(visitor)).toBe(0);
      });

      it("returns not-applied with the current session when the owner differs, leaving it unchanged", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        const result = await repository.conditionalChangeOwner("s1", visitor, bob, later);
        expect(result.applied).toBe(false);
        expect(result.session?.owner).toEqual(alice);
        expect((await repository.findById("s1"))?.owner).toEqual(alice);
      });

      it("returns not-applied with a null session for an unknown id", async () => {
        const result = await repository.conditionalChangeOwner("missing", visitor, alice, later);
        expect(result).toEqual({ applied: false, session: null });
      });
    });

    describe("setSaved", () => {
      it("sets and clears the saved flag and returns the updated session", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        const saved = await repository.setSaved("s1", true, later);
        expect(saved?.isSaved).toBe(true);
        expect(saved?.updatedAt).toEqual(later);
        expect((await repository.findById("s1"))?.isSaved).toBe(true);
        expect((await repository.setSaved("s1", false, later))?.isSaved).toBe(false);
      });

      it("returns null for an unknown id", async () => {
        expect(await repository.setSaved("missing", true, later)).toBeNull();
      });
    });

    describe("deleteTerminalForUser", () => {
      async function finish(id: string, status: "completed" | "failed"): Promise<void> {
        await repository.conditionalUpdateStatus(
          id,
          "pending",
          status === "completed"
            ? { status, failure: null }
            : { status, failure: { code: "internal_error", failedAtStatus: "pending" } },
          later,
        );
      }
      it.each(["completed", "failed"] as const)(
        "deletes the owner's %s session",
        async (status) => {
          await repository.insertIfUnderActiveCap(build("s1", alice), 3);
          await finish("s1", status);
          expect(await repository.deleteTerminalForUser("s1", "user-alice")).toBe("deleted");
          expect(await repository.findById("s1")).toBeNull();
        },
      );
      it("refuses a running session and keeps it", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        expect(await repository.deleteTerminalForUser("s1", "user-alice")).toBe("active");
        expect(await repository.findById("s1")).not.toBeNull();
      });
      it("answers not_found for another user's session and keeps it", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        await finish("s1", "completed");
        expect(await repository.deleteTerminalForUser("s1", "user-bob")).toBe("not_found");
        expect(await repository.findById("s1")).not.toBeNull();
      });
      it("answers not_found for an anonymous session and for an unknown id", async () => {
        await repository.insertIfUnderActiveCap(build("v1", visitor), 3);
        await finish("v1", "completed");
        expect(await repository.deleteTerminalForUser("v1", "anon-1")).toBe("not_found");
        expect(await repository.findById("v1")).not.toBeNull();
        expect(await repository.deleteTerminalForUser("missing", "user-alice")).toBe("not_found");
      });
    });
    describe("concurrent Conditional_Operations", () => {
      const concurrent = 8;

      it("capped insert admits exactly maxActive of N concurrent creations", async () => {
        const maxActive = 3;
        const results = await Promise.all(
          Array.from({ length: concurrent }, (_, index) =>
            repository.insertIfUnderActiveCap(build(`s${index}`, alice), maxActive),
          ),
        );
        expect(results.filter((result) => result.applied)).toHaveLength(maxActive);
        expect(
          results.filter((result) => !result.applied && result.reason === "LIMIT_EXCEEDED"),
        ).toHaveLength(concurrent - maxActive);
        expect(await repository.countActiveForOwner(alice)).toBe(maxActive);
      });

      it("status update admits exactly one of N concurrent transitions from the same status", async () => {
        await repository.insertIfUnderActiveCap(build("s1", alice), 3);
        const results = await Promise.all(
          Array.from({ length: concurrent }, () =>
            repository.conditionalUpdateStatus(
              "s1",
              "pending",
              { status: "audience_research", failure: null },
              later,
            ),
          ),
        );
        expect(results.filter((result) => result.applied)).toHaveLength(1);
        for (const result of results.filter((entry) => !entry.applied)) {
          expect(result.session?.status).toBe("audience_research");
        }
        expect((await repository.findById("s1"))?.status).toBe("audience_research");
      });

      it("ownership change admits exactly one of N concurrent transfers from the same owner", async () => {
        await repository.insertIfUnderActiveCap(build("s1", visitor), 3);
        const targets: Owner[] = Array.from({ length: concurrent }, (_, index) => ({
          kind: "user",
          userId: `user-${index}`,
        }));
        const results = await Promise.all(
          targets.map((target) => repository.conditionalChangeOwner("s1", visitor, target, later)),
        );
        const applied = results.filter((result) => result.applied);
        expect(applied).toHaveLength(1);
        const finalOwner = (await repository.findById("s1"))?.owner;
        expect(applied[0]?.session?.owner).toEqual(finalOwner);
        for (const result of results.filter((entry) => !entry.applied)) {
          expect(result.session?.owner).toEqual(finalOwner);
        }
      });
    });
  });
}
