import { beforeEach, describe, expect, it } from "vitest";
import type { ContractHarness, ContractHarnessFactory } from "./contract-harness.ts";

const details = { model: "gemini-2.5-flash", promptVersion: "pain-hunter/v1" } as const;

/**
 * Behavior every AgentRunRecorder implementation must satisfy (Requirements 14.2,
 * 21.2, 21.4, 27.8). The Port reports success as a boolean, so the suite reads the
 * recorded values back through the harness. A run is found by session, stage, and the
 * `running` state, never by an identifier the caller supplies.
 */
export function runAgentRunRecorderContractSuite(
  createImplementation: ContractHarnessFactory,
): void {
  describe("AgentRunRecorder contract", () => {
    let h: ContractHarness;
    let sessionA: string;
    let sessionB: string;

    beforeEach(async () => {
      h = await createImplementation();
      sessionA = await h.createSession();
      sessionB = await h.createSession();
    });

    describe("recordRun", () => {
      it("records the model and Prompt_Version on the running row and resolves true", async () => {
        const runId = await h.startRun(sessionA, "pain_discovery");
        expect(await h.readRun(runId)).toEqual({ model: null, promptVersion: null });
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(true);
        expect(await h.readRun(runId)).toEqual(details);
      });

      it("records the same details twice on the same row", async () => {
        const runId = await h.startRun(sessionA, "pain_discovery");
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(true);
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(true);
        expect(await h.readRun(runId)).toEqual(details);
      });

      it("resolves false and changes nothing when the stage has no running row", async () => {
        const other = await h.startRun(sessionA, "audience_research");
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(false);
        expect(await h.readRun(other)).toEqual({ model: null, promptVersion: null });
      });

      it("resolves false and changes nothing once the run has finished", async () => {
        const runId = await h.startRun(sessionA, "pain_discovery");
        await h.finishRun(runId);
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(false);
        expect(await h.readRun(runId)).toEqual({ model: null, promptVersion: null });
      });

      it("updates only the row of the given stage", async () => {
        const audience = await h.startRun(sessionA, "audience_research");
        const pain = await h.startRun(sessionA, "pain_discovery");
        await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details);
        expect(await h.readRun(pain)).toEqual(details);
        expect(await h.readRun(audience)).toEqual({ model: null, promptVersion: null });
      });

      it("never records onto a run of another session and changes nothing (rule 1)", async () => {
        const runA = await h.startRun(sessionA, "pain_discovery");
        expect(await h.agentRunRecorder.recordRun(sessionB, "pain_discovery", details)).toBe(false);
        expect(await h.readRun(runA)).toEqual({ model: null, promptVersion: null });
      });

      it("records each session's own row when both sessions run the same stage", async () => {
        const runA = await h.startRun(sessionA, "pain_discovery");
        const runB = await h.startRun(sessionB, "pain_discovery");
        const other = { model: "gemini-2.5-pro", promptVersion: "pain-hunter/v2" } as const;
        await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details);
        await h.agentRunRecorder.recordRun(sessionB, "pain_discovery", other);
        expect(await h.readRun(runA)).toEqual(details);
        expect(await h.readRun(runB)).toEqual(other);
      });
    });

    describe("session removal (rule 7)", () => {
      it("removes the runs of the session, so nothing is left to record", async () => {
        const runA = await h.startRun(sessionA, "pain_discovery");
        const runB = await h.startRun(sessionB, "pain_discovery");
        await h.removeSession(sessionA);
        expect(await h.readRun(runA)).toBeNull();
        expect(await h.agentRunRecorder.recordRun(sessionA, "pain_discovery", details)).toBe(false);
        expect(await h.readRun(runB)).toEqual({ model: null, promptVersion: null });
      });
    });
  });
}
