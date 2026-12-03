import { describe, expect, it } from "vitest";
import type { SessionStatus } from "@problem-hunter/contracts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { InMemoryStageQueueGateway } from "../../testing/in-memory-stage-queue-gateway.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import type { JobSummary } from "../ports/job-repository.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { makeRunRecoverySweep } from "./run-recovery-sweep.ts";

const settings = {
  job: {
    leaseSeconds: 60,
    workerBudgetMs: 50_000,
    maxAttempts: 3,
    retryBaseDelaySeconds: 10,
    retryMaxDelaySeconds: 100,
    workerBatchSize: 3,
    sessionStallTimeoutSeconds: 600,
    recoverySweepBatchSize: 2,
  },
};

function job(
  id: string,
  sessionId: string,
  stage: ResearchStage,
  overrides: Partial<JobSummary> = {},
): JobSummary {
  return {
    id,
    researchSessionId: sessionId,
    stage,
    messageId: null,
    state: "queued",
    attempts: 0,
    maxAttempts: 3,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
    ...overrides,
  };
}

function setup() {
  const harness = makeTestHarness();
  const jobs = new InMemoryJobRepository();
  const queue = new InMemoryStageQueueGateway(harness.clock);
  const sweep = makeRunRecoverySweep({
    jobs,
    sessionRepo: harness.repo,
    // A real request creates the job; mirror that so a second sweep sees it.
    scheduler: {
      requestStage: async (sessionId, stage) => {
        const result = await harness.scheduler.requestStage(sessionId, stage);
        jobs.seedJob(job(`req-${sessionId}-${stage}`, sessionId, stage));
        return result;
      },
    },
    queue,
    advance: harness.advanceResearchSession,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings,
  });
  async function seed(status: SessionStatus) {
    const session = await harness.seedSession({ status });
    jobs.seedSession({ id: session.id, status, updatedAt: session.updatedAt });
    return session;
  }
  return { harness, jobs, queue, sweep, seed };
}

const ZERO = {
  expiredLeaseFailed: 0,
  staleCompletionsAdvanced: 0,
  missingStageRequestsRepaired: 0,
  stalledSessionsFailed: 0,
  orphanedJobsCancelled: 0,
};

describe("makeRunRecoverySweep", () => {
  it("fails an exhausted expired-lease job and its session with timeout", async () => {
    const t = setup();
    const s = await t.seed("pain_discovery");
    t.jobs.seedJob(
      job("j1", s.id, "pain_discovery", {
        state: "running",
        attempts: 3,
        leaseOwner: "w",
        leaseExpiresAt: new Date(t.harness.clock.now().getTime() - 1000),
      }),
    );
    const counts = await t.sweep();
    expect(counts.expiredLeaseFailed).toBe(1);
    expect(await t.jobs.findById("j1")).toMatchObject({ state: "failed", failureCode: "timeout" });
    expect((await t.harness.repo.findById(s.id))?.status).toBe("failed");
  });

  it("leaves an expired lease with attempts remaining alone", async () => {
    const t = setup();
    const s = await t.seed("pain_discovery");
    t.jobs.seedJob(
      job("j1", s.id, "pain_discovery", {
        state: "running",
        attempts: 1,
        leaseOwner: "w",
        leaseExpiresAt: new Date(t.harness.clock.now().getTime() - 1000),
      }),
    );
    expect(await t.sweep()).toEqual(ZERO);
    expect((await t.jobs.findById("j1"))?.state).toBe("running");
  });

  it("re-advances a session behind its completed job", async () => {
    const t = setup();
    const s = await t.seed("pain_discovery");
    t.jobs.seedJob(job("j1", s.id, "pain_discovery", { state: "completed", attempts: 1 }));
    const counts = await t.sweep();
    expect(counts.staleCompletionsAdvanced).toBe(1);
    expect((await t.harness.repo.findById(s.id))?.status).toBe("pain_validation");
  });

  it("requests a missing current-stage job and a stalled pending session", async () => {
    const t = setup();
    const a = await t.seed("market_research");
    const b = await t.seed("pending");
    t.harness.clock.advanceSeconds(300);
    // The pending session is younger than the stall timeout: not requested yet.
    expect((await t.sweep()).missingStageRequestsRepaired).toBe(1);
    expect(t.harness.scheduler.requests).toEqual([{ sessionId: a.id, stage: "market_research" }]);
    t.harness.clock.advanceSeconds(400);
    expect((await t.sweep()).missingStageRequestsRepaired).toBe(1);
    expect(t.harness.scheduler.requests.at(-1)).toEqual({
      sessionId: b.id,
      stage: "audience_research",
    });
  });

  it("fails a stalled session without a leased running job and spares one with a lease", async () => {
    const t = setup();
    const stalled = await t.seed("pain_validation");
    const leased = await t.seed("pain_validation");
    t.jobs.seedJob(job("q", stalled.id, "pain_validation"));
    t.jobs.seedJob(
      job("r", leased.id, "pain_validation", {
        state: "running",
        attempts: 1,
        leaseOwner: "w",
        leaseExpiresAt: new Date(t.harness.clock.now().getTime() + 2000 * 1000),
      }),
    );
    t.harness.clock.advanceSeconds(700);
    expect((await t.sweep()).stalledSessionsFailed).toBe(1);
    expect((await t.harness.repo.findById(stalled.id))?.failure?.code).toBe("timeout");
    expect((await t.harness.repo.findById(leased.id))?.status).toBe("pain_validation");
  });

  it("cancels orphaned jobs of terminal sessions and archives their messages", async () => {
    const t = setup();
    const s = await t.seed("failed");
    const messageId = t.queue.enqueue({});
    t.jobs.seedJob(job("j1", s.id, "pain_discovery", { messageId }));
    expect((await t.sweep()).orphanedJobsCancelled).toBe(1);
    expect((await t.jobs.findById("j1"))?.state).toBe("cancelled");
    expect(t.queue.archivedIds).toEqual([messageId]);
  });

  it("bounds each pass by the batch size", async () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      const s = await t.seed("completed");
      t.jobs.seedJob(job(`o${i}`, s.id, "pain_discovery"));
    }
    expect((await t.sweep()).orphanedJobsCancelled).toBe(2);
  });

  it("is idempotent: a second sweep changes nothing", async () => {
    const t = setup();
    const a = await t.seed("pain_discovery");
    await t.seed("market_research");
    const orphan = await t.seed("completed");
    t.jobs.seedJob(
      job("j1", a.id, "pain_discovery", {
        state: "running",
        attempts: 3,
        leaseOwner: "w",
        leaseExpiresAt: new Date(t.harness.clock.now().getTime() - 1000),
      }),
    );
    t.jobs.seedJob(job("o", orphan.id, "pain_discovery"));
    expect(await t.sweep()).not.toEqual(ZERO);
    // The scan table is a separate in-memory copy; mirror the repaired status.
    t.jobs.updateSession(a.id, { status: "failed" });
    expect(await t.sweep()).toEqual(ZERO);
  });
});
