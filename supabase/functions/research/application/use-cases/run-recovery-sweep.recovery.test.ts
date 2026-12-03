import { describe, expect, it } from "vitest";
import type { SessionStatus } from "@problem-hunter/contracts";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { InMemoryStageQueueGateway } from "../../testing/in-memory-stage-queue-gateway.ts";
import { InMemoryStageScheduler } from "../../testing/in-memory-stage-scheduler.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { makeNoopHandler } from "../../testing/test-stage-handlers.ts";
import type { HandlerRegistry } from "../handler-registry.ts";
import type { JobSummary } from "../ports/job-repository.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import type { StageAbortSignal } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { makeAdvanceResearchSession } from "./advance-research-session.ts";
import { makeFailResearchSession } from "./fail-research-session.ts";
import { makeRunRecoverySweep, type RecoverySweepCounts } from "./run-recovery-sweep.ts";
import { makeRunStageJob, type RunStageJobInput } from "./run-stage-job.ts";

const WORKER = "worker-a";
const LEASE_SECONDS = 60;
const STALL_SECONDS = 600;
const MAX_ATTEMPTS = 3;

const ZERO: RecoverySweepCounts = {
  expiredLeaseFailed: 0,
  staleCompletionsAdvanced: 0,
  missingStageRequestsRepaired: 0,
  stalledSessionsFailed: 0,
  orphanedJobsCancelled: 0,
};

const NEVER_ABORTED: StageAbortSignal = {
  aborted: false,
  addEventListener: () => {},
  removeEventListener: () => {},
};

function makeJob(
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
    maxAttempts: MAX_ATTEMPTS,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
    ...overrides,
  };
}

/**
 * One world over the in-memory doubles. The job store keeps its own copy of the session
 * columns its scans read; every write through the session repository refreshes that copy,
 * as one database would, so a sweep never scans a stale view.
 */
function setup(batchSize = 50) {
  const harness = makeTestHarness();
  const jobs = new InMemoryJobRepository();
  const queue = new InMemoryStageQueueGateway(harness.clock);
  const agentRuns = new InMemoryAgentRunRepository();
  const innerScheduler = new InMemoryStageScheduler();
  const sessionIds: string[] = [];
  let jobCounter = 0;

  async function sync(): Promise<void> {
    for (const id of sessionIds) {
      const session = await harness.repo.findById(id);
      if (session === null) continue;
      jobs.seedSession({ id, status: session.status, updatedAt: session.updatedAt });
    }
  }

  const sessionRepo = new Proxy(harness.repo, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const result: unknown = await (value as (...a: unknown[]) => unknown).apply(target, args);
        await sync();
        return result;
      };
    },
  }) as ResearchSessionRepository;

  /** A real request creates the stage job; mirror that so later scans see it. */
  const scheduler = {
    requestStage: async (sessionId: string, stage: ResearchStage) => {
      const result = await innerScheduler.requestStage(sessionId, stage);
      if (result.ok && (await jobs.findBySessionAndStage(sessionId, stage)) === null) {
        jobCounter += 1;
        jobs.seedJob(makeJob(`requested-${jobCounter}`, sessionId, stage));
      }
      return result;
    },
  };

  const advance = makeAdvanceResearchSession({
    repo: sessionRepo,
    scheduler,
    clock: harness.clock,
  });
  const fail = makeFailResearchSession({ repo: sessionRepo, clock: harness.clock });

  const sweep = makeRunRecoverySweep({
    jobs,
    sessionRepo,
    scheduler,
    queue,
    advance,
    fail,
    clock: harness.clock,
    settings: {
      job: {
        leaseSeconds: LEASE_SECONDS,
        workerBudgetMs: 50_000,
        maxAttempts: MAX_ATTEMPTS,
        retryBaseDelaySeconds: 10,
        retryMaxDelaySeconds: 100,
        workerBatchSize: 3,
        sessionStallTimeoutSeconds: STALL_SECONDS,
        recoverySweepBatchSize: batchSize,
      },
    },
  });

  function makeRunner(advanceOverride?: typeof advance) {
    const registry: HandlerRegistry = {
      get: (stage) => makeNoopHandler(stage, "market_hunter"),
    };
    return makeRunStageJob({
      sessionRepo,
      jobs,
      agentRuns,
      handlers: registry,
      servicesFactory: () => ({}) as never,
      advance: advanceOverride ?? advance,
      fail,
      clock: harness.clock,
      settings: {
        scopeLimits: harness.settings.scopeLimits,
        job: {
          leaseSeconds: LEASE_SECONDS,
          workerBudgetMs: 50_000,
          maxAttempts: MAX_ATTEMPTS,
          retryBaseDelaySeconds: 10,
          retryMaxDelaySeconds: 100,
          workerBatchSize: 3,
          sessionStallTimeoutSeconds: STALL_SECONDS,
          recoverySweepBatchSize: batchSize,
        },
      },
    });
  }

  async function seed(status: SessionStatus): Promise<string> {
    const session = await harness.seedSession({ status });
    sessionIds.push(session.id);
    await sync();
    return session.id;
  }

  /** Seeds a session and its queued job for `stage`, then claims it as `WORKER`. */
  async function seedClaimed(stage: ResearchStage): Promise<RunStageJobInput> {
    const sessionId = await seed(stage);
    jobs.seedJob(makeJob(`job-${sessionId}`, sessionId, stage, { messageId: "7" }));
    const claim = await jobs.claimJob({
      sessionId,
      stage,
      leaseOwner: WORKER,
      leaseSeconds: LEASE_SECONDS,
      maxAttempts: MAX_ATTEMPTS,
      now: harness.clock.now(),
    });
    if (!claim.applied) throw new Error("setup: claim not applied");
    return {
      jobId: claim.job.id,
      sessionId,
      stage,
      messageId: "7",
      leaseOwner: WORKER,
      attempt: claim.job.attempts,
      abortSignal: NEVER_ABORTED,
    };
  }

  const statusOf = async (id: string) => (await harness.repo.findById(id))?.status;
  const expiredLease = () => new Date(harness.clock.now().getTime() - 1000);

  return {
    harness,
    jobs,
    queue,
    innerScheduler,
    sweep,
    advance,
    makeRunner,
    seed,
    seedClaimed,
    statusOf,
    expiredLease,
  };
}

describe("Recovery_Sweep over interrupted executions", () => {
  it("crash after claim: leaves a job with attempts remaining, fails it once attempts are spent", async () => {
    const t = setup();
    const input = await t.seedClaimed("pain_discovery");
    // The worker died holding the lease; the lease runs out.
    t.harness.clock.advanceSeconds(LEASE_SECONDS + 1);

    expect(await t.sweep()).toEqual(ZERO);
    expect((await t.jobs.findById(input.jobId))?.state).toBe("running");
    expect(await t.statusOf(input.sessionId)).toBe("pain_discovery");

    // Redelivered twice, each worker dying again: attempts reach the bound.
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      const claim = await t.jobs.claimJob({
        sessionId: input.sessionId,
        stage: "pain_discovery",
        leaseOwner: `worker-${attempt}`,
        leaseSeconds: LEASE_SECONDS,
        maxAttempts: MAX_ATTEMPTS,
        now: t.harness.clock.now(),
      });
      expect(claim.applied).toBe(true);
      t.harness.clock.advanceSeconds(LEASE_SECONDS + 1);
    }

    expect(await t.sweep()).toEqual({ ...ZERO, expiredLeaseFailed: 1 });
    expect(await t.jobs.findById(input.jobId)).toMatchObject({
      state: "failed",
      failureCode: "timeout",
    });
    expect((await t.harness.repo.findById(input.sessionId))?.failure?.code).toBe("timeout");
    expect(await t.sweep()).toEqual(ZERO);
  });

  it("crash after handler completion and before advance: the sweep advances the session", async () => {
    const t = setup();
    const input = await t.seedClaimed("pain_discovery");
    const crashingRunner = t.makeRunner(async () => {
      throw new Error("worker died before advance");
    });
    await expect(crashingRunner(input)).rejects.toThrow("worker died before advance");
    expect((await t.jobs.findById(input.jobId))?.state).toBe("completed");
    expect(await t.statusOf(input.sessionId)).toBe("pain_discovery");

    expect(await t.sweep()).toEqual({ ...ZERO, staleCompletionsAdvanced: 1 });
    expect(await t.statusOf(input.sessionId)).toBe("pain_validation");
    expect(t.innerScheduler.requests.at(-1)).toEqual({
      sessionId: input.sessionId,
      stage: "pain_validation",
    });
    expect((await t.jobs.findBySessionAndStage(input.sessionId, "pain_validation"))?.state).toBe(
      "queued",
    );
    expect(await t.sweep()).toEqual(ZERO);
  });

  it("crash after advance and before the next request: the sweep requests the missing stage", async () => {
    const t = setup();
    const input = await t.seedClaimed("pain_discovery");
    t.innerScheduler.rejectWith(new Error("worker died before the next request"));
    await expect(t.makeRunner()(input)).rejects.toThrow("worker died before the next request");
    t.innerScheduler.clearInjection();
    expect(await t.statusOf(input.sessionId)).toBe("pain_validation");
    expect(await t.jobs.findBySessionAndStage(input.sessionId, "pain_validation")).toBeNull();

    expect(await t.sweep()).toEqual({ ...ZERO, missingStageRequestsRepaired: 1 });
    expect((await t.jobs.findBySessionAndStage(input.sessionId, "pain_validation"))?.state).toBe(
      "queued",
    );
    expect(await t.sweep()).toEqual(ZERO);
  });

  it("leaves a leased running job with attempts remaining alone, even in a stale session", async () => {
    const t = setup();
    const input = await t.seedClaimed("pain_discovery");
    // The lease is long, the session's last update is older than the stall timeout.
    t.jobs.updateJob(input.jobId, {
      leaseExpiresAt: new Date(t.harness.clock.now().getTime() + 5000 * 1000),
    });
    t.harness.clock.advanceSeconds(STALL_SECONDS + 100);

    expect(await t.sweep()).toEqual(ZERO);
    expect((await t.jobs.findById(input.jobId))?.state).toBe("running");
    expect(await t.statusOf(input.sessionId)).toBe("pain_discovery");
  });

  it("repairs all five passes in one sweep and a second sweep changes nothing", async () => {
    const t = setup();
    // Stalled: an old session whose queued job nobody leases.
    const stalled = await t.seed("market_research");
    t.jobs.seedJob(makeJob("stalled-job", stalled, "market_research", { messageId: "9" }));
    t.harness.clock.advanceSeconds(STALL_SECONDS + 100);

    // Everything below is fresh, so only the intended pass applies to it.
    const expired = await t.seed("pain_discovery");
    t.jobs.seedJob(
      makeJob("expired-job", expired, "pain_discovery", {
        state: "running",
        attempts: MAX_ATTEMPTS,
        leaseOwner: WORKER,
        leaseExpiresAt: t.expiredLease(),
      }),
    );
    const stale = await t.seed("pain_validation");
    t.jobs.seedJob(makeJob("stale-job", stale, "pain_validation", { state: "completed" }));
    const missing = await t.seed("market_gap_analysis");
    const orphanSession = await t.seed("completed");
    const messageId = t.queue.enqueue({});
    t.jobs.seedJob(makeJob("orphan-job", orphanSession, "evidence_audit", { messageId }));

    // The stalled session's job is orphaned the moment its session fails (pass 4),
    // so pass 5 cancels two jobs.
    expect(await t.sweep()).toEqual({
      expiredLeaseFailed: 1,
      staleCompletionsAdvanced: 1,
      missingStageRequestsRepaired: 1,
      stalledSessionsFailed: 1,
      orphanedJobsCancelled: 2,
    });
    expect(await t.statusOf(expired)).toBe("failed");
    expect(await t.statusOf(stale)).toBe("market_research");
    expect(await t.statusOf(stalled)).toBe("failed");
    expect((await t.jobs.findBySessionAndStage(missing, "market_gap_analysis"))?.state).toBe(
      "queued",
    );
    expect((await t.jobs.findById("stalled-job"))?.state).toBe("cancelled");
    expect((await t.jobs.findById("orphan-job"))?.state).toBe("cancelled");
    expect(t.queue.archivedIds).toContain(messageId);

    expect(await t.sweep()).toEqual(ZERO);
  });
});

describe("Recovery_Sweep bound per category", () => {
  const BATCH = 2;
  const ITEMS = 3;

  const categories: readonly {
    readonly field: keyof RecoverySweepCounts;
    readonly seedOne: (t: ReturnType<typeof setup>, index: number) => Promise<void>;
  }[] = [
    {
      field: "expiredLeaseFailed",
      seedOne: async (t, index) => {
        const id = await t.seed("pain_discovery");
        t.jobs.seedJob(
          makeJob(`e${index}`, id, "pain_discovery", {
            state: "running",
            attempts: MAX_ATTEMPTS,
            leaseOwner: WORKER,
            leaseExpiresAt: t.expiredLease(),
          }),
        );
      },
    },
    {
      field: "staleCompletionsAdvanced",
      seedOne: async (t, index) => {
        const id = await t.seed("pain_discovery");
        t.jobs.seedJob(makeJob(`c${index}`, id, "pain_discovery", { state: "completed" }));
      },
    },
    {
      field: "missingStageRequestsRepaired",
      seedOne: async (t) => {
        await t.seed("market_research");
      },
    },
    {
      field: "stalledSessionsFailed",
      seedOne: async (t, index) => {
        const id = await t.seed("pain_validation");
        t.jobs.seedJob(makeJob(`s${index}`, id, "pain_validation"));
      },
    },
    {
      field: "orphanedJobsCancelled",
      seedOne: async (t, index) => {
        const id = await t.seed("completed");
        t.jobs.seedJob(makeJob(`o${index}`, id, "evidence_audit"));
      },
    },
  ];

  it.each(categories)("$field repairs at most the batch size per sweep", async (category) => {
    const t = setup(BATCH);
    for (let index = 0; index < ITEMS; index++) await category.seedOne(t, index);
    // Stalled sessions need age; the others tolerate it, so age all of them equally
    // only for the stalled category.
    if (category.field === "stalledSessionsFailed") {
      t.harness.clock.advanceSeconds(STALL_SECONDS + 100);
    }

    expect((await t.sweep())[category.field]).toBe(BATCH);
    expect((await t.sweep())[category.field]).toBe(ITEMS - BATCH);
    expect((await t.sweep())[category.field]).toBe(0);
  });
});
