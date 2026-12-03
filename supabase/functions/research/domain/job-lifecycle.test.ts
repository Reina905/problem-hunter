import { describe, expect, it } from "vitest";

import { JOB_STATES, applyJobEvent, canTransition } from "./job-lifecycle.ts";
import type { JobEvent, JobSnapshot, JobState } from "./job-lifecycle.ts";

const now = new Date("2025-01-02T00:00:00.000Z");
const LEASE_SECONDS = 60;

const queued: JobSnapshot = {
  state: "queued",
  attempts: 0,
  maxAttempts: 3,
  leaseOwner: null,
  leaseExpiresAt: null,
  finishedAt: null,
  failureCode: null,
};

function running(overrides: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    ...queued,
    state: "running",
    attempts: 1,
    leaseOwner: "w1",
    leaseExpiresAt: new Date(now.getTime() + 30_000),
    ...overrides,
  };
}

/** Copies a flat snapshot, cloning Date values so later mutation of the original is detectable. */
function cloneWithDates<T extends object>(value: T): T {
  const entries = Object.entries(value).map(([key, field]) => [
    key,
    field instanceof Date ? new Date(field.getTime()) : field,
  ]);
  return Object.fromEntries(entries) as T;
}

describe("canTransition", () => {
  // Feature: research-pipeline, Property 2: canTransition permits exactly the eight documented pairs over all 25 ordered JobState pairs
  // **Validates: Requirements 5.9**
  it("permits exactly the eight documented pairs over all 25 ordered pairs", () => {
    const permitted = new Set([
      "queued>running",
      "running>running",
      "running>completed",
      "running>queued",
      "running>failed",
      "queued>failed",
      "queued>cancelled",
      "running>cancelled",
    ]);
    let checked = 0;
    for (const from of JOB_STATES) {
      for (const to of JOB_STATES) {
        checked += 1;
        expect(canTransition(from, to), `${from}>${to}`).toBe(permitted.has(`${from}>${to}`));
      }
    }
    expect(checked).toBe(25);
  });
});

describe("applyJobEvent", () => {
  it("claim moves queued to running, increments attempts, and sets the lease", () => {
    const result = applyJobEvent(queued, { type: "claim", leaseOwner: "w1" }, now, LEASE_SECONDS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.state).toBe("running");
    expect(result.job.attempts).toBe(1);
    expect(result.job.leaseOwner).toBe("w1");
    expect(result.job.leaseExpiresAt).toEqual(new Date(now.getTime() + LEASE_SECONDS * 1000));
  });

  it("claim past max_attempts returns ATTEMPTS_EXHAUSTED", () => {
    const exhausted = { ...queued, attempts: 3, maxAttempts: 3 };
    expect(
      applyJobEvent(exhausted, { type: "claim", leaseOwner: "w1" }, now, LEASE_SECONDS),
    ).toEqual({
      ok: false,
      reason: "ATTEMPTS_EXHAUSTED",
    });
  });

  it("takeover before expiry returns LEASE_NOT_EXPIRED", () => {
    expect(
      applyJobEvent(running(), { type: "lease_takeover", leaseOwner: "w2" }, now, LEASE_SECONDS),
    ).toEqual({ ok: false, reason: "LEASE_NOT_EXPIRED" });
  });

  it("takeover after expiry increments attempts and replaces the lease", () => {
    const expired = running({ leaseExpiresAt: new Date(now.getTime() - 1) });
    const result = applyJobEvent(
      expired,
      { type: "lease_takeover", leaseOwner: "w2" },
      now,
      LEASE_SECONDS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.state).toBe("running");
    expect(result.job.attempts).toBe(2);
    expect(result.job.leaseOwner).toBe("w2");
    expect(result.job.leaseExpiresAt).toEqual(new Date(now.getTime() + LEASE_SECONDS * 1000));
  });

  it("takeover after expiry with no attempts left returns ATTEMPTS_EXHAUSTED", () => {
    const expired = running({ attempts: 3, leaseExpiresAt: new Date(now.getTime() - 1) });
    expect(
      applyJobEvent(expired, { type: "lease_takeover", leaseOwner: "w2" }, now, LEASE_SECONDS),
    ).toEqual({ ok: false, reason: "ATTEMPTS_EXHAUSTED" });
  });

  it("complete and schedule_retry only apply to running jobs", () => {
    expect(applyJobEvent(queued, { type: "complete" }, now, LEASE_SECONDS)).toEqual({
      ok: false,
      reason: "INVALID_TRANSITION",
    });
    const done = applyJobEvent(running(), { type: "complete" }, now, LEASE_SECONDS);
    expect(done.ok && done.job.state === "completed" && done.job.finishedAt).toEqual(now);
    const retry = applyJobEvent(running(), { type: "schedule_retry" }, now, LEASE_SECONDS);
    expect(retry.ok && retry.job.state === "queued" && retry.job.leaseOwner).toBeNull();
  });

  it("fail records the failure code and finish time", () => {
    const result = applyJobEvent(
      running(),
      { type: "fail", failureCode: "provider_error" },
      now,
      LEASE_SECONDS,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.state).toBe("failed");
    expect(result.job.failureCode).toBe("provider_error");
    expect(result.job.finishedAt).toEqual(now);
    expect(result.job.leaseOwner).toBeNull();
  });

  it("fail requires a code", () => {
    const untyped = { type: "fail" } as unknown as JobEvent;
    expect(applyJobEvent(running(), untyped, now, LEASE_SECONDS)).toEqual({
      ok: false,
      reason: "INVALID_TRANSITION",
    });
  });

  it("cancel applies to queued and running jobs", () => {
    for (const job of [queued, running()]) {
      const result = applyJobEvent(job, { type: "cancel" }, now, LEASE_SECONDS);
      expect(result.ok && result.job.state).toBe("cancelled");
    }
  });

  it("rejects every event from a terminal state", () => {
    const events: readonly JobEvent[] = [
      { type: "claim", leaseOwner: "w" },
      { type: "lease_takeover", leaseOwner: "w" },
      { type: "complete" },
      { type: "schedule_retry" },
      { type: "fail", failureCode: "provider_error" },
      { type: "cancel" },
    ];
    for (const state of [
      "completed",
      "failed",
      "cancelled",
    ] as const satisfies readonly JobState[]) {
      for (const event of events) {
        const job = { ...queued, state, finishedAt: now };
        expect(applyJobEvent(job, event, now, LEASE_SECONDS)).toEqual({
          ok: false,
          reason: "INVALID_TRANSITION",
        });
      }
    }
  });

  it("never mutates its inputs", () => {
    const expired = running({ leaseExpiresAt: new Date(now.getTime() - 1) });
    const events: readonly JobEvent[] = [
      { type: "claim", leaseOwner: "w" },
      { type: "lease_takeover", leaseOwner: "w" },
      { type: "complete" },
      { type: "schedule_retry" },
      { type: "fail", failureCode: "provider_error" },
      { type: "cancel" },
    ];
    for (const job of [queued, expired]) {
      for (const event of events) {
        const jobCopy = cloneWithDates(job);
        const eventCopy = { ...event };
        const nowTime = now.getTime();
        applyJobEvent(Object.freeze({ ...job }), Object.freeze({ ...event }), now, LEASE_SECONDS);
        expect(job).toEqual(jobCopy);
        expect(event).toEqual(eventCopy);
        expect(now.getTime()).toBe(nowTime);
      }
    }
  });
});
