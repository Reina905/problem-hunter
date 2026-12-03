import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { canFail, nextAdvanceStatus, RESEARCH_STAGES } from "../domain/lifecycle.ts";
import type {
  FailureHooks,
  RepositoryOperationName,
} from "../testing/in-memory-research-session-repository.ts";
import { makeTestHarness } from "../testing/test-harness.ts";

// Feature: research-core, Property 8: Failure wins every Advance/Fail interleaving
// **Validates: Requirements 12.8, 12.11, 12.12, 16.5**

/** Active statuses that have an advance: pending plus the eight stages (the last advances to completed). */
const ADVANCEABLE: readonly SessionStatus[] = ["pending", ...RESEARCH_STAGES];

/** Resolves when `signal()` is called; used to gate a hook's `after` step. */
function makeGate() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

/**
 * Hooks that delay (in `after` only, so never between a read and its write)
 * the first occurrence of one chosen operation until the test releases it.
 */
function makeGatedHooks(gatedOperation: RepositoryOperationName) {
  const reached = makeGate();
  const gate = makeGate();
  const calls: RepositoryOperationName[] = [];
  let armed = false;
  let used = false;
  const hooks: FailureHooks = {
    before: (operation) => {
      calls.push(operation);
    },
    after: async (operation) => {
      if (armed && !used && operation === gatedOperation) {
        used = true;
        reached.release();
        await gate.opened;
      }
    },
  };
  return {
    hooks,
    calls,
    arm: () => {
      armed = true;
    },
    reached: reached.opened,
    release: gate.release,
  };
}

function expectedNext(status: SessionStatus): SessionStatus {
  const move = nextAdvanceStatus(status);
  if (!move.ok) throw new Error(`no advance from ${status}`);
  return move.next;
}

describe("Property 8: Failure wins every Advance/Fail interleaving", () => {
  describe("interleaving A: advance applied first, fail loses once then retries", () => {
    // From the last stage the advance reaches `completed`, which is terminal, so a
    // later fail is a no-op (`already_terminal`); that case is covered below.
    const cases = ADVANCEABLE.filter((status) => expectedNext(status) !== "completed");

    it.each(cases)("from %s", async (start) => {
      const gated = makeGatedHooks("findById");
      const h = makeTestHarness({ hooks: gated.hooks });
      const system = h.systemPrincipal();
      const session = await h.seedSession({ status: start });
      const advancedTo = expectedNext(start);
      gated.arm();

      // Fail reads `start`, then is held after that read (never between read and write).
      const failing = h.failResearchSession(session.id, "internal_error", system);
      await gated.reached;

      // Advance wins the conditional update while fail holds the stale status.
      const advance = await h.advanceResearchSession(session.id, start, system);
      expect(advance.outcome).toBe("advanced");
      expect(advance.session.status).toBe(advancedTo);

      gated.release();
      const failed = await failing;

      expect(failed.outcome).toBe("failed");
      const final = await h.repo.findById(session.id);
      expect(final?.status).toBe("failed");
      expect(final?.failure).toEqual({ code: "internal_error", failedAtStatus: advancedTo });
      // Fail lost once (stale `start`) and applied on the retry: advance 1 + fail 2 writes.
      expect(gated.calls.filter((c) => c === "conditionalUpdateStatus")).toHaveLength(3);
      // The stage request made by the winning advance may exist; it is the only one possible.
      expect(h.scheduler.requests).toEqual([{ sessionId: session.id, stage: advancedTo }]);
      // Lifecycle permits a failure from that status.
      expect(canFail(final!.failure!.failedAtStatus)).toBe(true);
    });
  });

  it("interleaving A at the last stage: advance completes first, fail is a no-op on a terminal session", async () => {
    const gated = makeGatedHooks("findById");
    const h = makeTestHarness({ hooks: gated.hooks });
    const system = h.systemPrincipal();
    const session = await h.seedSession({ status: "evidence_audit" });
    gated.arm();

    const failing = h.failResearchSession(session.id, "internal_error", system);
    await gated.reached;
    await h.advanceResearchSession(session.id, "evidence_audit", system);
    gated.release();
    const failed = await failing;

    // Completion is a permitted terminal status and is never overwritten.
    expect(failed.outcome).toBe("already_terminal");
    const final = await h.repo.findById(session.id);
    expect(final?.status).toBe("completed");
    expect(final?.failure).toBeNull();
    expect(h.scheduler.requests).toEqual([]);
  });

  describe("interleaving B: fail applied first, advance is not applied", () => {
    it.each(ADVANCEABLE)("from %s", async (start) => {
      const gated = makeGatedHooks("conditionalUpdateStatus");
      const h = makeTestHarness({ hooks: gated.hooks });
      const system = h.systemPrincipal();
      const session = await h.seedSession({ status: start });
      gated.arm();

      // Fail commits its write, then is held in `after`.
      const failing = h.failResearchSession(session.id, "internal_error", system);
      await gated.reached;

      // Advance starts against the pre-failure status after the failure is committed.
      const advance = await h.advanceResearchSession(session.id, start, system);
      expect(advance.outcome).toBe("already_advanced");
      expect(advance.session.status).toBe("failed");

      gated.release();
      const failed = await failing;

      expect(failed.outcome).toBe("failed");
      const final = await h.repo.findById(session.id);
      expect(final?.status).toBe("failed");
      expect(final?.failure).toEqual({ code: "internal_error", failedAtStatus: start });
      // The advance lost its conditional update: no stage was requested.
      expect(h.scheduler.requests).toEqual([]);
      expect(canFail(final!.failure!.failedAtStatus)).toBe(true);
    });
  });
});
