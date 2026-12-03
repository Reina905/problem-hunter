import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";

const ACTIVE: readonly SessionStatus[] = ["pending", ...RESEARCH_STAGES];

describe("FailResearchSession", () => {
  it.each(ACTIVE)("records the code and failedAtStatus from active status %s", async (status) => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status });
    const result = await h.failResearchSession(id, "provider_error", h.systemPrincipal());
    expect(result.outcome).toBe("failed");
    expect(result.session.status).toBe("failed");
    expect(result.session.failureCode).toBe("provider_error");
    const stored = await h.repo.findById(id);
    expect(stored?.status).toBe("failed");
    expect(stored?.failure).toEqual({ code: "provider_error", failedAtStatus: status });
    expect(h.scheduler.requests).toEqual([]);
  });

  it.each(["completed", "failed"] as const)(
    "returns already_terminal for %s and changes nothing",
    async (status) => {
      const h = makeTestHarness();
      const { id } = await h.seedSession({ status });
      const before = await h.repo.findById(id);
      const result = await h.failResearchSession(id, "timeout", h.systemPrincipal());
      expect(result.outcome).toBe("already_terminal");
      expect(result.session.status).toBe(status);
      expect(await h.repo.findById(id)).toEqual(before);
    },
  );

  it("raises NOT_FOUND for a missing session", async () => {
    const h = makeTestHarness();
    await expect(
      h.failResearchSession("missing", "timeout", h.systemPrincipal()),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("raises VALIDATION_FAILED for an unknown failure code and changes nothing", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "pending" });
    const before = await h.repo.findById(id);
    await expect(
      h.failResearchSession(id, "bogus" as never, h.systemPrincipal()),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await h.repo.findById(id)).toEqual(before);
  });

  it("raises FORBIDDEN for user, anonymous and unknown principals and changes nothing", async () => {
    const h = makeTestHarness();
    const { id } = await h.seedSession({ status: "market_research" });
    const before = await h.repo.findById(id);
    const unknown = { kind: "service" } as unknown as ReturnType<typeof h.userPrincipal>;
    for (const principal of [h.userPrincipal(), h.anonymousPrincipal("c"), unknown]) {
      await expect(h.failResearchSession(id, "timeout", principal)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await h.repo.findById(id)).toEqual(before);
  });
});
