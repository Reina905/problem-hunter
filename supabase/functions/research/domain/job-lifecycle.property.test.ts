// Feature: research-pipeline, Property 1: The Job_Lifecycle's invariants hold for every generated event sequence
// Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6, 5.7, 5.8, 23.2
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  JOB_STATES,
  applyJobEvent,
  isTerminalJobState,
  type JobSnapshot,
} from "./job-lifecycle.ts";
import {
  initialJobArbitrary,
  jobStepSequenceArbitrary,
} from "../testing/arbitraries/job-state.arbitrary.ts";

const LEASE_SECONDS = 30;
const START = Date.UTC(2025, 0, 1);

function expectStateInvariants(job: JobSnapshot): void {
  expect(JOB_STATES).toContain(job.state);
  expect(job.attempts).toBeGreaterThanOrEqual(0);
  expect(job.attempts).toBeLessThanOrEqual(job.maxAttempts);
  expect(job.finishedAt !== null).toBe(isTerminalJobState(job.state));
  const running = job.state === "running";
  expect(job.leaseOwner !== null).toBe(running);
  expect(job.leaseExpiresAt !== null).toBe(running);
}

describe("Job_Lifecycle property", () => {
  it("holds its invariants for every generated event sequence", () => {
    fc.assert(
      fc.property(initialJobArbitrary, jobStepSequenceArbitrary, (initial, steps) => {
        let job = initial;
        let clock = START;
        expectStateInvariants(job);
        for (const step of steps) {
          clock += step.advanceSeconds * 1000;
          const now = new Date(clock);
          const before = job;
          const frozen = JSON.stringify(before);
          const result = applyJobEvent(before, step.event, now, LEASE_SECONDS);
          expect(JSON.stringify(before)).toBe(frozen);

          let next: JobSnapshot;
          if (result.ok) {
            next = result.job;
          } else {
            // A rejection never changes the job.
            next = before;
            if (result.reason === "ATTEMPTS_EXHAUSTED") {
              // The caller applies `fail` (Requirement 5.4).
              const failed = applyJobEvent(
                before,
                { type: "fail", failureCode: "limit_exceeded" },
                now,
                LEASE_SECONDS,
              );
              expect(failed.ok).toBe(true);
              if (failed.ok) next = failed.job;
            }
          }

          if (isTerminalJobState(before.state)) {
            // Terminal states are absorbing.
            expect(result.ok).toBe(false);
            expect(next).toEqual(before);
          }
          expect(next.attempts).toBeGreaterThanOrEqual(before.attempts);
          if (next.state === "completed" && before.state !== "completed") {
            expect(before.state).toBe("running");
          }
          expectStateInvariants(next);
          job = next;
        }
      }),
      { numRuns: 500 },
    );
  });
});
