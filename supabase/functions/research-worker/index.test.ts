import { STAGE_MESSAGE_SCHEMA_VERSION } from "@problem-hunter/contracts";
import { describe, expect, it, vi } from "vitest";
import type { JobSummary } from "../research/application/ports/job-repository.ts";
import { FixedClock } from "../research/testing/fixed-clock.ts";
import { InMemoryJobRepository } from "../research/testing/in-memory-job-repository.ts";
import { InMemoryStageQueueGateway } from "../research/testing/in-memory-stage-queue-gateway.ts";
import { makeResearchWorkerHandler, type WorkerComposition, type WorkerLogEntry } from "./index.ts";

const SECRET = "worker-secret-value-0123456789";
const MAX_ATTEMPTS = 3;

function sessionId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function job(n: number, changes: Partial<JobSummary> = {}): JobSummary {
  return {
    id: `job-${n}`,
    researchSessionId: sessionId(n),
    stage: "audience_research",
    messageId: null,
    state: "queued",
    attempts: 0,
    maxAttempts: MAX_ATTEMPTS,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
    ...changes,
  } as JobSummary;
}

const message = (n: number, schemaVersion = STAGE_MESSAGE_SCHEMA_VERSION) => ({
  sessionId: sessionId(n),
  stage: "audience_research",
  schemaVersion,
});

type RunStageJob = WorkerComposition["runStageJob"];

function setup(
  options: {
    batchSize?: number;
    budgetMs?: number;
    runStageJob?: RunStageJob;
    runRecoverySweep?: () => Promise<unknown>;
  } = {},
) {
  const clock = new FixedClock();
  const jobs = new InMemoryJobRepository();
  const queue = new InMemoryStageQueueGateway(clock);
  const logs: WorkerLogEntry[] = [];
  const runStageJob = vi.fn<RunStageJob>(
    options.runStageJob ?? (() => Promise.resolve("executed")),
  );
  const failResearchSession = vi.fn(() => Promise.resolve({}));
  const runRecoverySweep = vi.fn(options.runRecoverySweep ?? (() => Promise.resolve({})));
  const readMessages = vi.spyOn(queue, "readMessages");
  const composition = {
    settings: {
      job: {
        leaseSeconds: 60,
        maxAttempts: MAX_ATTEMPTS,
        workerBatchSize: options.batchSize ?? 5,
        workerBudgetMs: options.budgetMs ?? 5_000,
      },
      secrets: { workerSecret: SECRET },
    },
    jobs,
    queue,
    runStageJob,
    runRecoverySweep,
    useCases: { failResearchSession },
  } as unknown as WorkerComposition;
  let owner = 0;
  const handler = makeResearchWorkerHandler(composition, {
    newLeaseOwner: () => `owner-${(owner += 1)}`,
    log: (entry) => logs.push(entry),
    now: () => clock.now(),
  });
  const call = (secret: string | null = SECRET, method = "POST") =>
    handler(
      new Request("https://example.test/research-worker", {
        method,
        headers: secret === null ? {} : { "x-worker-secret": secret },
      }),
    );
  return {
    clock,
    jobs,
    queue,
    logs,
    runStageJob,
    failResearchSession,
    runRecoverySweep,
    readMessages,
    call,
  };
}

const ZERO = { read: 0, executed: 0, retried: 0, failed: 0, skipped: 0 };

describe("research-worker authentication (7.1)", () => {
  it.each([
    ["missing", null],
    ["wrong", "nope"],
  ])("returns the same 403 for a %s secret and touches nothing", async (_name, secret) => {
    const t = setup();
    t.queue.enqueue(message(1));
    const res = await t.call(secret);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ code: "FORBIDDEN", message: "Forbidden." });
    expect(t.runRecoverySweep).not.toHaveBeenCalled();
    expect(t.readMessages).not.toHaveBeenCalled();
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("rejects non-POST methods", async () => {
    const t = setup();
    expect((await t.call(SECRET, "GET")).status).toBe(405);
    expect(t.readMessages).not.toHaveBeenCalled();
  });
});

describe("research-worker message handling (7.3-7.7)", () => {
  it("archives an invalid message without logging its body", async () => {
    const t = setup();
    const id = t.queue.enqueue({ sessionId: "'; DROP TABLE x;--", secretField: "leak-me" });
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual([id]);
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(t.logs).toEqual([
      { event: "message_archived_invalid", messageId: id, reason: "schema" },
    ]);
    expect(JSON.stringify(t.logs)).not.toContain("leak-me");
    expect(JSON.stringify(t.logs)).not.toContain("DROP");
  });

  it("archives an unknown schemaVersion without executing", async () => {
    const t = setup();
    t.jobs.seedJob(job(1));
    const id = t.queue.enqueue(message(1, STAGE_MESSAGE_SCHEMA_VERSION + 1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual([id]);
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(t.logs[0]).toMatchObject({ reason: "schema_version" });
  });

  it("archives a message whose job does not exist", async () => {
    const t = setup();
    const id = t.queue.enqueue(message(1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual([id]);
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(t.logs[0]).toMatchObject({ reason: "job_not_found" });
  });

  it("archives a message whose job is terminal", async () => {
    const t = setup();
    t.jobs.seedJob(job(1, { state: "completed", finishedAt: t.clock.now() }));
    const id = t.queue.enqueue(message(1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual([id]);
    expect(t.runStageJob).not.toHaveBeenCalled();
  });

  it("leaves a message untouched when another invocation holds the lease", async () => {
    const t = setup();
    const held = job(1, {
      state: "running",
      attempts: 1,
      leaseOwner: "other-invocation",
      leaseExpiresAt: new Date(t.clock.now().getTime() + 60_000),
    });
    t.jobs.seedJob(held);
    t.queue.enqueue(message(1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual([]);
    expect(t.queue.pendingCount).toBe(1);
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(await t.jobs.findById("job-1")).toEqual(held);
  });

  it("fails the job and session with timeout when attempts are exhausted, then archives", async () => {
    const t = setup();
    t.jobs.seedJob(job(1, { attempts: MAX_ATTEMPTS }));
    const id = t.queue.enqueue(message(1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, failed: 1 });
    expect(t.runStageJob).not.toHaveBeenCalled();
    expect(await t.jobs.findById("job-1")).toMatchObject({
      state: "failed",
      failureCode: "timeout",
      errorCode: "STAGE_TIMEOUT",
    });
    expect(t.failResearchSession).toHaveBeenCalledWith(sessionId(1), "timeout", {
      kind: "system",
    });
    expect(t.queue.archivedIds).toEqual([id]);
  });
});

describe("research-worker execution (7.4-7.9)", () => {
  it("archives after an executed job and passes the claim to the runner", async () => {
    const t = setup();
    t.jobs.seedJob(job(1));
    const id = t.queue.enqueue(message(1));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 1, executed: 1 });
    expect(t.runStageJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "job-1",
        sessionId: sessionId(1),
        messageId: id,
        leaseOwner: "owner-1",
        attempt: 1,
      }),
    );
    expect(t.queue.archivedIds).toEqual([id]);
  });

  it("archives only after the runner has returned", async () => {
    const t = setup();
    t.jobs.seedJob(job(1));
    t.queue.enqueue(message(1));
    let archivedDuringRun = -1;
    t.runStageJob.mockImplementation(() => {
      archivedDuringRun = t.queue.archivedIds.length;
      return Promise.resolve("executed");
    });
    await t.call();
    expect(archivedDuringRun).toBe(0);
    expect(t.queue.archivedIds).toHaveLength(1);
  });

  it("archives a failed job and leaves retried and skipped messages for redelivery", async () => {
    const t = setup();
    for (const n of [1, 2, 3]) {
      t.jobs.seedJob(job(n));
      t.queue.enqueue(message(n));
    }
    const results = ["failed", "retried", "skipped"] as const;
    let i = 0;
    t.runStageJob.mockImplementation(() => Promise.resolve(results[i++] as never));
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 3, failed: 1, retried: 1, skipped: 1 });
    expect(t.queue.archivedIds).toEqual(["1"]);
    expect(t.queue.pendingCount).toBe(2);
  });

  it("reads at most WORKER_BATCH_SIZE messages and runs at most that many jobs at once", async () => {
    const t = setup({ batchSize: 2 });
    let inFlight = 0;
    let peak = 0;
    t.runStageJob.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return "executed";
    });
    for (const n of [1, 2, 3, 4, 5]) {
      t.jobs.seedJob(job(n));
      t.queue.enqueue(message(n));
    }
    const res = await t.call();
    expect(t.readMessages).toHaveBeenCalledWith(2, 60);
    expect(await res.json()).toEqual({ ...ZERO, read: 2, executed: 2 });
    expect(peak).toBeLessThanOrEqual(2);
    expect(t.queue.pendingCount).toBe(3);
  });

  it("limits concurrency to the batch size when the batch is full", async () => {
    const t = setup({ batchSize: 3 });
    let inFlight = 0;
    let peak = 0;
    t.runStageJob.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return "executed";
    });
    for (const n of [1, 2, 3, 4]) {
      t.jobs.seedJob(job(n));
      t.queue.enqueue(message(n));
    }
    await t.call();
    expect(peak).toBe(3);
  });

  it("aborts the signal passed to the runner when the budget is spent", async () => {
    const t = setup({ budgetMs: 20 });
    t.jobs.seedJob(job(1));
    t.queue.enqueue(message(1));
    let abortedBefore: boolean | null = null;
    let abortedAfter: boolean | null = null;
    t.runStageJob.mockImplementation(async (input) => {
      abortedBefore = input.abortSignal.aborted;
      await new Promise<void>((resolve) => input.abortSignal.addEventListener("abort", resolve));
      abortedAfter = input.abortSignal.aborted;
      // The Stage_Runner classifies an aborted attempt as a retryable timeout.
      return "retried";
    });
    const res = await t.call();
    expect(abortedBefore).toBe(false);
    expect(abortedAfter).toBe(true);
    expect(await res.json()).toEqual({ ...ZERO, read: 1, retried: 1 });
    expect(t.queue.archivedIds).toEqual([]);
  });

  it("counts a runner that throws as failed, logs the id only, and keeps processing", async () => {
    const t = setup();
    for (const n of [1, 2]) {
      t.jobs.seedJob(job(n));
      t.queue.enqueue(message(n));
    }
    let i = 0;
    t.runStageJob.mockImplementation(() => {
      if (i++ === 0) return Promise.reject(new Error("secret-detail postgres://user:pw@host"));
      return Promise.resolve("executed");
    });
    const res = await t.call();
    expect(await res.json()).toEqual({ ...ZERO, read: 2, executed: 1, failed: 1 });
    expect(t.logs).toEqual([{ event: "message_failed", messageId: "1" }]);
    expect(JSON.stringify(t.logs)).not.toContain("secret-detail");
  });

  it("continues processing when the recovery sweep fails", async () => {
    const t = setup({ runRecoverySweep: () => Promise.reject(new Error("db down")) });
    t.jobs.seedJob(job(1));
    t.queue.enqueue(message(1));
    const res = await t.call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...ZERO, read: 1, executed: 1 });
    expect(t.logs).toEqual([{ event: "recovery_sweep_failed" }]);
  });

  it("returns counts only: no session ids, message ids, or error text", async () => {
    const t = setup();
    t.jobs.seedJob(job(1));
    t.queue.enqueue(message(1));
    t.queue.enqueue({ junk: true });
    const res = await t.call();
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["executed", "failed", "read", "retried", "skipped"]);
    for (const value of Object.values(body)) expect(typeof value).toBe("number");
    expect(JSON.stringify(body)).not.toContain(sessionId(1));
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("returns an empty summary for an empty queue", async () => {
    const t = setup();
    const res = await t.call();
    expect(await res.json()).toEqual(ZERO);
  });
});
