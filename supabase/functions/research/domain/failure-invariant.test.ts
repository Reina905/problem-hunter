// Feature: research-core, Property 4: The Failure_Record invariant holds for every reachable session state
import { FAILURE_CODES, SessionStatusSchema } from "@problem-hunter/contracts";
import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import type { FailureRecord } from "./failure.ts";
import { ACTIVE_STATUS_COUNT, fail, isActiveStatus, transition } from "./lifecycle.ts";
import {
  assertFailureInvariant,
  createResearchSession,
  restoreResearchSession,
} from "./research-session.ts";
import type { ResearchSession } from "./research-session.ts";

/** Validates: Requirements 5.6, 5.7, 16.2 */

const statuses: readonly SessionStatus[] = SessionStatusSchema.options;
const now = new Date("2025-01-02T00:00:00.000Z");

const pending = createResearchSession({
  id: "s1",
  owner: { kind: "user", userId: "u1" },
  configuration: { audience: "Freelance designers", region: "Chile", languages: ["es"] },
  now: new Date("2025-01-01T00:00:00.000Z"),
});

interface Reached {
  readonly session: ResearchSession;
  /** Status held immediately before the last transition; null for the start. */
  readonly previous: SessionStatus | null;
  readonly path: string;
}

/**
 * Explores every session reachable from `pending` by permitted transitions:
 * advance chains of every length, and a failure (with every failure code)
 * applied at each Active_Status along the chain.
 */
function enumerateReachable(): Reached[] {
  const reached: Reached[] = [{ session: pending, previous: null, path: "pending" }];
  let frontier: Reached[] = [...reached];
  while (frontier.length > 0) {
    const next: Reached[] = [];
    for (const node of frontier) {
      const advanced = transition(node.session, now);
      if (advanced.ok) {
        next.push({
          session: advanced.session,
          previous: node.session.status,
          path: `${node.path} > ${advanced.session.status}`,
        });
      }
      for (const code of FAILURE_CODES) {
        const failed = fail(node.session, code, now);
        if (failed.ok) {
          next.push({
            session: failed.session,
            previous: node.session.status,
            path: `${node.path} > failed(${code})`,
          });
        }
      }
    }
    reached.push(...next);
    frontier = next;
  }
  return reached;
}

const reachable = enumerateReachable();

const sampleFailure: FailureRecord = { code: "timeout", failedAtStatus: "pain_discovery" };

describe("Failure_Record invariant over every reachable session", () => {
  it("enumerates the expected number of reachable sessions", () => {
    // 9 active statuses (pending + 8 stages) + completed + one failed per (active status, code).
    expect(reachable).toHaveLength(
      ACTIVE_STATUS_COUNT + 1 + ACTIVE_STATUS_COUNT * FAILURE_CODES.length,
    );
    const failedStatuses = new Set(
      reachable.filter((r) => r.session.status === "failed").map((r) => r.previous),
    );
    expect(failedStatuses.size).toBe(ACTIVE_STATUS_COUNT);
  });

  it.each(reachable.map((r) => [r.path, r] as const))(
    "holds the invariant for %s",
    (_path, { session, previous }) => {
      if (session.status === "failed") {
        expect(session.failure).not.toBeNull();
        expect(session.failure?.failedAtStatus).toBe(previous);
        expect(previous !== null && isActiveStatus(previous)).toBe(true);
      } else {
        expect(session.failure).toBeNull();
      }
      expect(() => assertFailureInvariant(session.status, session.failure)).not.toThrow();
      expect(() => restoreResearchSession({ ...session })).not.toThrow();
    },
  );
});

describe("Failure_Record invariant rejects violating shapes", () => {
  const nonFailed = statuses.filter((status) => status !== "failed");

  it("rejects a failed status without a Failure_Record", () => {
    expect(() => assertFailureInvariant("failed", null)).toThrow();
    expect(() => restoreResearchSession({ ...pending, status: "failed", failure: null })).toThrow();
  });

  it.each(nonFailed)("rejects a Failure_Record on a %s session", (status) => {
    expect(() => assertFailureInvariant(status, sampleFailure)).toThrow();
    expect(() => restoreResearchSession({ ...pending, status, failure: sampleFailure })).toThrow();
  });
});
