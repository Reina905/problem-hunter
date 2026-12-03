import { FAILURE_CODES } from "@problem-hunter/contracts";
import * as fc from "fast-check";
import type { JobEvent, JobSnapshot } from "../../domain/job-lifecycle.ts";

/** One step of a generated sequence: an event applied `advanceSeconds` after the previous step. */
export interface JobStep {
  readonly event: JobEvent;
  readonly advanceSeconds: number;
}

const leaseOwner = fc.constantFrom("worker-a", "worker-b", "worker-c");

export const jobEventArbitrary: fc.Arbitrary<JobEvent> = fc.oneof(
  leaseOwner.map((owner): JobEvent => ({ type: "claim", leaseOwner: owner })),
  leaseOwner.map((owner): JobEvent => ({ type: "lease_takeover", leaseOwner: owner })),
  fc.constant<JobEvent>({ type: "complete" }),
  fc.constant<JobEvent>({ type: "schedule_retry" }),
  fc.constantFrom(...FAILURE_CODES).map((failureCode): JobEvent => ({ type: "fail", failureCode })),
  fc.constant<JobEvent>({ type: "cancel" }),
);

export const jobStepArbitrary: fc.Arbitrary<JobStep> = fc.record({
  event: jobEventArbitrary,
  // Spans below and above the lease length so takeovers are both rejected and accepted.
  advanceSeconds: fc.integer({ min: 0, max: 120 }),
});

export const jobStepSequenceArbitrary: fc.Arbitrary<readonly JobStep[]> = fc.array(
  jobStepArbitrary,
  { minLength: 0, maxLength: 40 },
);

/** A fresh queued job; `maxAttempts` is small so exhaustion is reached often. */
export const initialJobArbitrary: fc.Arbitrary<JobSnapshot> = fc
  .integer({ min: 1, max: 4 })
  .map((maxAttempts) => ({
    state: "queued",
    attempts: 0,
    maxAttempts,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
  }));
