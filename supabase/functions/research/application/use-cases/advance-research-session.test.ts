import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";

describe("AdvanceResearchSession", () => {
  it("walks pending through all eight stages to completed, one stage request per stage", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });
    const path: SessionStatus[] = ["pending", ...RESEARCH_STAGES, "completed"];
    for (let i = 0; i < path.length - 1; i++) {
      const result = await h.advanceResearchSession(
        id,
        path[i] as SessionStatus,
        h.systemPrincipal(),
      );
      expect(result.outcome).toBe("advanced");
      expect(result.session.status).toBe(path[i + 1]);
    }
    expect(RESEARCH_STAGES).toHaveLength(8);
    // Exactly one request per stage, in order, none for completed.
    expect(h.scheduler.requests).toEqual(
      RESEARCH_STAGES.map((stage) => ({ sessionId: id, stage })),
    );
    expect((await h.repo.findById(id))?.status).toBe("completed");
  });

  it("returns already_advanced for a stale expected status without changing state or requesting a stage", async () => {
    const h = makeTestHarness();
    const seeded = await h.seedSession({ status: "pain_discovery" });
    const before = await h.repo.findById(seeded.id);
    const result = await h.advanceResearchSession(seeded.id, "pending", h.systemPrincipal());
    expect(result.outcome).toBe("already_advanced");
    expect(result.session.status).toBe("pain_discovery");
    expect(await h.repo.findById(seeded.id)).toEqual(before);
    expect(h.scheduler.requests).toEqual([]);
  });

  it("treats a duplicate delivery as already_advanced", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });
    await h.advanceResearchSession(id, "pending", h.systemPrincipal());
    const again = await h.advanceResearchSession(id, "pending", h.systemPrincipal());
    expect(again.outcome).toBe("already_advanced");
    expect(h.scheduler.requests).toHaveLength(1);
  });

  it.each(["completed", "failed"] as const)(
    "raises INVALID_TRANSITION for terminal expected status %s",
    async (status) => {
      const h = makeTestHarness();
      const { id } = await h.seedSession({ status });
      const before = await h.repo.findById(id);
      await expect(h.advanceResearchSession(id, status, h.systemPrincipal())).rejects.toMatchObject(
        { code: "INVALID_TRANSITION" },
      );
      expect(await h.repo.findById(id)).toEqual(before);
      expect(h.scheduler.requests).toEqual([]);
    },
  );

  it("raises NOT_FOUND for a missing session", async () => {
    const h = makeTestHarness();
    await expect(
      h.advanceResearchSession("missing", "pending", h.systemPrincipal()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.scheduler.requests).toEqual([]);
  });

  it("raises FORBIDDEN for user, anonymous and unknown principals and changes nothing", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });
    const before = await h.repo.findById(id);
    const unknown = { kind: "service" } as unknown as ReturnType<typeof h.userPrincipal>;
    for (const principal of [h.userPrincipal(), h.anonymousPrincipal("c"), unknown]) {
      await expect(h.advanceResearchSession(id, "pending", principal)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await h.repo.findById(id)).toEqual(before);
    expect(h.scheduler.requests).toEqual([]);
  });
});
