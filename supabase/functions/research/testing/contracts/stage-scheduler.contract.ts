import { describe, expect, it } from "vitest";
import type { ResearchStage, StageScheduler } from "../../application/ports/stage-scheduler.ts";
/** Contract suite for any `StageScheduler` implementation. */
export function runStageSchedulerContractSuite(
  createScheduler: () => StageScheduler | Promise<StageScheduler>,
): void {
  describe("StageScheduler contract", () => {
    it("returns an ok result for a session id and stage", async () => {
      const scheduler = await createScheduler();
      const result = await scheduler.requestStage(
        "7f0c1f2e-3b4a-4c5d-8e9f-0a1b2c3d4e5f",
        "audience_research",
      );
      expect(result).toEqual({ ok: true });
    });
    it("exposes no provider-specific value on the result", async () => {
      const scheduler = await createScheduler();
      const stage: ResearchStage = "evidence_audit";
      const result = await scheduler.requestStage("7f0c1f2e-3b4a-4c5d-8e9f-0a1b2c3d4e5f", stage);
      expect(Object.keys(result)).toEqual(["ok"]);
    });
  });
}
