import { describe, expect, it } from "vitest";
import type { Owner } from "../domain/owner.ts";
import { InMemoryResearchSessionRepository } from "./in-memory-research-session-repository.ts";
import { makeTestHarness } from "./test-harness.ts";

const ATTEMPTS = 12;
const NOW = new Date("2030-01-01T00:00:00.000Z");

describe("InMemoryResearchSessionRepository Conditional_Operations under concurrency", () => {
  // Feature: research-core, Property 5: Capped insert admits exactly the permitted number of concurrent creations
  // **Validates: Requirements 9.2, 9.4, 11.5, 14.5, 15.7, 16.5**
  it.each([1, 3, 5])(
    "capped insert applies exactly maxActive of %i-capped concurrent creations",
    async (maxActive) => {
      const repo = new InMemoryResearchSessionRepository();
      const factory = makeTestHarness();
      const owner: Owner = { kind: "user", userId: "user-cap" };
      const sessions = [];
      for (let i = 0; i < ATTEMPTS; i++) {
        sessions.push(await factory.seedSession({ owner, status: "pending" }));
      }

      const results = await Promise.all(
        sessions.map((session) => repo.insertIfUnderActiveCap(session, maxActive)),
      );

      const applied = results.filter((r) => r.applied);
      const rejected = results.filter((r) => !r.applied);
      expect(applied).toHaveLength(maxActive);
      expect(rejected).toHaveLength(ATTEMPTS - maxActive);
      for (const r of rejected) {
        expect(r).toEqual({ applied: false, reason: "LIMIT_EXCEEDED" });
      }
      expect(await repo.countActiveForOwner(owner)).toBe(maxActive);
    },
  );

  // Feature: research-core, Property 6: Ownership change admits exactly one concurrent transfer
  // **Validates: Requirements 14.5, 15.7, 16.5, 16.11**
  it("conditional ownership change applies exactly once and losers carry the updated session", async () => {
    const h = makeTestHarness();
    const from: Owner = { kind: "anonymous", anonymousSessionId: "anon-1" };
    const { id } = await h.seedSession({ owner: from, status: "pending" });
    const targets: Owner[] = Array.from({ length: ATTEMPTS }, (_, i) => ({
      kind: "user",
      userId: `user-${i}`,
    }));

    const results = await Promise.all(
      targets.map((next) => h.repo.conditionalChangeOwner(id, from, next, NOW)),
    );

    const winners = results.filter((r) => r.applied);
    expect(winners).toHaveLength(1);
    const winnerSession = winners[0]?.session;
    expect(winnerSession).not.toBeNull();
    const finalSession = await h.repo.findById(id);
    expect(finalSession?.owner).toEqual(winnerSession?.owner);
    for (const r of results.filter((x) => !x.applied)) {
      expect(r.session).not.toBeNull();
      expect(r.session?.owner).toEqual(winnerSession?.owner);
      expect(r.session?.owner).not.toEqual(from);
    }
  });

  // Feature: research-core, Property 7: Status update admits exactly one concurrent transition from a given status
  // **Validates: Requirements 12.7, 15.7, 16.5, 16.11**
  it("conditional status update applies exactly once and losers carry the updated session", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });
    const attempts = Array.from({ length: ATTEMPTS }, (_, i) =>
      i % 2 === 0
        ? h.repo.conditionalUpdateStatus(
            id,
            "pending",
            { status: "audience_research", failure: null },
            NOW,
          )
        : h.repo.conditionalUpdateStatus(
            id,
            "pending",
            { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } },
            NOW,
          ),
    );

    const results = await Promise.all(attempts);

    const winners = results.filter((r) => r.applied);
    expect(winners).toHaveLength(1);
    const winnerSession = winners[0]?.session;
    expect(winnerSession?.status).not.toBe("pending");
    const finalSession = await h.repo.findById(id);
    expect(finalSession).toEqual(winnerSession);
    for (const r of results.filter((x) => !x.applied)) {
      expect(r.session).toEqual(winnerSession);
    }
  });
});
