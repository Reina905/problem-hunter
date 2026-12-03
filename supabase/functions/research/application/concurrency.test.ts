import { describe, expect, it } from "vitest";
import { makeTestHarness, VALID_CONFIGURATION_INPUT } from "../testing/test-harness.ts";
import { ApplicationError } from "./errors.ts";

describe("use case concurrency", () => {
  it("duplicate AdvanceResearchSession delivery: one advanced, one already_advanced, one stage request (Req 12.4, 12.7, 16.5)", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });

    const results = await Promise.all([
      h.advanceResearchSession(id, "pending", h.systemPrincipal()),
      h.advanceResearchSession(id, "pending", h.systemPrincipal()),
    ]);

    const outcomes = results.map((result) => result.outcome).sort();
    expect(outcomes).toEqual(["advanced", "already_advanced"]);
    expect(results[0].session).toEqual(results[1].session);
    expect(results[0].session.status).toBe("audience_research");
    expect(h.scheduler.requests).toEqual([{ sessionId: id, stage: "audience_research" }]);
  });

  it("concurrent creation at the maximum: two succeed, three LIMIT_EXCEEDED, two audience_research requests (Req 9.4, 16.5)", async () => {
    const h = makeTestHarness({ settings: { userMaxActiveSessions: 2 } });
    const principal = h.userPrincipal("user-1");

    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        h.createResearchSession(VALID_CONFIGURATION_INPUT, principal),
      ),
    );

    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const failure of rejected) {
      expect(failure.reason).toBeInstanceOf(ApplicationError);
      expect((failure.reason as ApplicationError).code).toBe("LIMIT_EXCEEDED");
    }
    expect(h.scheduler.requests).toHaveLength(2);
    expect(h.scheduler.requests.every((r) => r.stage === "audience_research")).toBe(true);
  });

  it("concurrent association by two users through one credential: one applies, other NOT_FOUND (Req 11.5, 16.5)", async () => {
    const h = makeTestHarness();
    const anon = await h.createAnonymousSession();

    const settled = await Promise.allSettled([
      h.saveResearchSession(anon.sessionId, h.userPrincipal("user-a"), anon.credential),
      h.saveResearchSession(anon.sessionId, h.userPrincipal("user-b"), anon.credential),
    ]);

    const winners = settled.flatMap((r, index) =>
      r.status === "fulfilled" ? [{ index, view: r.value }] : [],
    );
    const losers = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const [winner] = winners;
    const [loser] = losers;
    if (winner === undefined || loser === undefined) {
      throw new Error("expected exactly one winner and one loser");
    }
    expect((loser.reason as ApplicationError).code).toBe("NOT_FOUND");

    const winnerUserId = winner.index === 0 ? "user-a" : "user-b";
    const stored = await h.repo.findById(anon.sessionId);
    expect(stored?.owner).toEqual({ kind: "user", userId: winnerUserId });
    expect(stored?.isSaved).toBe(true);
    expect(winner.view.isSaved).toBe(true);
  });
});
