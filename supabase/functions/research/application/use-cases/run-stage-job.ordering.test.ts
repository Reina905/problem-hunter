import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { InMemoryResearchPool } from "../../testing/in-memory-research-pool.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { makeNoopHandler } from "../../testing/test-stage-handlers.ts";
import type { HandlerRegistry } from "../handler-registry.ts";
import type { StageContext, StageHandler, StageOutcome } from "../ports/stage-handler.ts";
import type { ResearchStage, StageScheduler } from "../ports/stage-scheduler.ts";
import { makeAdvanceResearchSession } from "./advance-research-session.ts";
import { makeRunStageJob, type RunStageJobResult } from "./run-stage-job.ts";

const MAX_ATTEMPTS = 3;
const MESSAGE_ID = "7";

const settings = {
  scopeLimits: {
    maxSources: 40,
    maxQueries: 24,
    maxExtractions: 20,
    maxAnalyses: 16,
    maxConcurrency: 3,
  },
  job: {
    leaseSeconds: 60,
    workerBudgetMs: 50_000,
    maxAttempts: MAX_ATTEMPTS,
    retryBaseDelaySeconds: 10,
    retryMaxDelaySeconds: 100,
    workerBatchSize: 3,
    sessionStallTimeoutSeconds: 600,
    recoverySweepBatchSize: 50,
  },
};

const neverAborted = {
  aborted: false,
  addEventListener: () => {},
  removeEventListener: () => {},
};

/**
 * Stands in for the queue-backed scheduler: every request is recorded, and the first
 * request for a (session, stage) creates its single job, as the unique constraint does.
 */
function makeJobCreatingScheduler(jobs: InMemoryJobRepository) {
  const requests: { sessionId: string; stage: ResearchStage }[] = [];
  let jobsCreated = 0;
  const scheduler: StageScheduler = {
    async requestStage(sessionId, stage) {
      requests.push({ sessionId, stage });
      if ((await jobs.findBySessionAndStage(sessionId, stage)) === null) {
        jobs.seedJob({
          id: `job-${stage}`,
          researchSessionId: sessionId,
          stage,
          messageId: MESSAGE_ID,
          state: "queued",
          attempts: 0,
          maxAttempts: MAX_ATTEMPTS,
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: null,
          failureCode: null,
        });
        jobsCreated += 1;
      }
      return { ok: true };
    },
  };
  return {
    scheduler,
    requests,
    requestsFor: (stage: ResearchStage) => requests.filter((request) => request.stage === stage),
    jobsCreatedCount: () => jobsCreated,
  };
}

interface SetupOptions {
  readonly status: SessionStatus;
  /** The stage the delivered message is for. */
  readonly stage: ResearchStage;
  /** Omit to register a counting no-op handler; `null` registers none. */
  readonly handler?: ((pool: InMemoryResearchPool) => StageHandler) | null;
}

async function setup(options: SetupOptions) {
  const harness = makeTestHarness();
  const session = await harness.seedSession({ status: options.status });
  const jobs = new InMemoryJobRepository();
  const agentRuns = new InMemoryAgentRunRepository();
  const pool = new InMemoryResearchPool();
  pool.createSession(session.id);
  const scheduling = makeJobCreatingScheduler(jobs);
  let executions = 0;
  const countedExecutions = (): number => executions;

  const inner: StageHandler | null =
    options.handler === null
      ? null
      : options.handler === undefined
        ? makeNoopHandler(options.stage)
        : options.handler(pool);
  const registry: HandlerRegistry = {
    get: (stage) => {
      if (inner === null || inner.stage !== stage) return null;
      return {
        stage: inner.stage,
        agentType: inner.agentType,
        execute: (context) => {
          executions += 1;
          return inner.execute(context);
        },
      };
    },
  };

  const advance = makeAdvanceResearchSession({
    repo: harness.repo,
    scheduler: scheduling.scheduler,
    clock: harness.clock,
  });
  const run = makeRunStageJob({
    sessionRepo: harness.repo,
    jobs,
    agentRuns,
    handlers: registry,
    servicesFactory: () => ({}) as never,
    advance,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings,
  });

  /** The Stage_Worker's part of one delivery: claim the job, then run it when the claim wins. */
  let workerSeq = 0;
  async function deliver(): Promise<RunStageJobResult | "not_claimed"> {
    workerSeq += 1;
    const leaseOwner = `worker-${workerSeq}`;
    const claim = await jobs.claimJob({
      sessionId: session.id,
      stage: options.stage,
      leaseOwner,
      leaseSeconds: settings.job.leaseSeconds,
      maxAttempts: settings.job.maxAttempts,
      now: harness.clock.now(),
    });
    if (!claim.applied) return "not_claimed";
    return run({
      jobId: claim.job.id,
      sessionId: session.id,
      stage: options.stage,
      messageId: MESSAGE_ID,
      leaseOwner,
      attempt: claim.job.attempts,
      abortSignal: neverAborted,
    });
  }

  return { harness, session, jobs, pool, scheduling, deliver, executions: countedExecutions };
}

const statusOf = async (t: Awaited<ReturnType<typeof setup>>) =>
  (await t.harness.repo.findById(t.session.id))?.status;

/** Adds one pooled source per execution, then answers with `outcomeFor(executionNumber)`. */
function makePoolingHandler(
  stage: ResearchStage,
  pool: InMemoryResearchPool,
  outcomeFor: (execution: number) => StageOutcome,
): StageHandler {
  {
    let execution = 0;
    return {
      stage,
      agentType: "pain_hunter",
      async execute(context: StageContext): Promise<StageOutcome> {
        execution += 1;
        await pool.addSource(
          context.sessionId,
          {
            canonicalUrl: "https://example.com/progress",
            originalUrl: "https://example.com/progress",
            sourceType: "community",
            origin: "search",
            provider: "test",
            discoveredByStage: stage,
            discoveryQuery: null,
            reusedFromCache: false,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          },
          context.scopeLimits.maxSources,
        );
        return outcomeFor(execution);
      },
    };
  }
}

describe("Stage_Runner ordering", () => {
  it("creates exactly one audience_research job despite the double request of Spec 02", async () => {
    const t = await setup({ status: "pending", stage: "audience_research" });
    // Session creation requests the first stage once...
    await t.scheduling.scheduler.requestStage(t.session.id, "audience_research");
    expect(await t.deliver()).toBe("executed");
    // ...and the runner's first-stage entry requests it again.
    expect(t.scheduling.requestsFor("audience_research")).toHaveLength(2);
    // One audience_research job, plus the pain_discovery job requested by the final advance.
    expect(t.scheduling.jobsCreatedCount()).toBe(2);
    expect(await t.jobs.findBySessionAndStage(t.session.id, "audience_research")).toMatchObject({
      state: "completed",
    });
    expect(t.executions()).toBe(1);
    expect(await statusOf(t)).toBe("pain_discovery");
  });

  it("cancels a stale message without executing a handler", async () => {
    const t = await setup({ status: "market_research", stage: "pain_discovery" });
    await t.scheduling.scheduler.requestStage(t.session.id, "pain_discovery");
    expect(await t.deliver()).toBe("skipped");
    expect(await t.jobs.findById("job-pain_discovery")).toMatchObject({ state: "cancelled" });
    expect(t.executions()).toBe(0);
    expect(await statusOf(t)).toBe("market_research");
    expect(t.scheduling.requestsFor("pain_validation")).toHaveLength(0);
  });

  it("cancels a message for a failed session without executing a handler", async () => {
    const t = await setup({ status: "failed", stage: "pain_discovery" });
    await t.scheduling.scheduler.requestStage(t.session.id, "pain_discovery");
    expect(await t.deliver()).toBe("skipped");
    expect(await t.jobs.findById("job-pain_discovery")).toMatchObject({ state: "cancelled" });
    expect(t.executions()).toBe(0);
    expect(await statusOf(t)).toBe("failed");
  });

  it("fails the session closed without retry when no handler is registered", async () => {
    const t = await setup({ status: "pain_discovery", stage: "pain_discovery", handler: null });
    await t.scheduling.scheduler.requestStage(t.session.id, "pain_discovery");
    expect(await t.deliver()).toBe("failed");
    expect(await t.jobs.findById("job-pain_discovery")).toMatchObject({
      state: "failed",
      failureCode: "internal_error",
      attempts: 1,
    });
    expect(t.jobs.requeues).toHaveLength(0);
    expect(await statusOf(t)).toBe("failed");
    expect(await t.deliver()).toBe("not_claimed");
  });

  it("re-invokes the same stage on `continue`, keeps progress, and never advances", async () => {
    const t2 = await setup({
      status: "pain_discovery",
      stage: "pain_discovery",
      handler: (pool) =>
        makePoolingHandler("pain_discovery", pool, (n) => (n < 3 ? "continue" : "completed")),
    });
    await t2.scheduling.scheduler.requestStage(t2.session.id, "pain_discovery");

    expect(await t2.deliver()).toBe("continued");
    expect(await t2.deliver()).toBe("continued");
    // Persisted progress survives each re-invocation and the session stays at the stage.
    expect(await t2.pool.listSources(t2.session.id)).toHaveLength(1);
    expect(await statusOf(t2)).toBe("pain_discovery");
    expect(t2.scheduling.requestsFor("pain_validation")).toHaveLength(0);
    expect(t2.jobs.requeues.map((r) => r.delaySeconds)).toEqual([0, 0]);

    expect(await t2.deliver()).toBe("executed");
    expect(t2.executions()).toBe(3);
    expect(await statusOf(t2)).toBe("pain_validation");
    expect(t2.scheduling.requestsFor("pain_validation")).toHaveLength(1);
  });

  it("bounds `continue` by max_attempts and fails the session with timeout", async () => {
    const t2 = await setup({
      status: "pain_discovery",
      stage: "pain_discovery",
      handler: (pool) => makePoolingHandler("pain_discovery", pool, () => "continue"),
    });
    await t2.scheduling.scheduler.requestStage(t2.session.id, "pain_discovery");

    const results: unknown[] = [];
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) results.push(await t2.deliver());

    expect(results).toEqual(["continued", "continued", "failed", "not_claimed", "not_claimed"]);
    expect(t2.executions()).toBe(MAX_ATTEMPTS);
    expect(await t2.jobs.findById("job-pain_discovery")).toMatchObject({
      state: "failed",
      failureCode: "timeout",
    });
    expect(await statusOf(t2)).toBe("failed");
    expect(t2.scheduling.requestsFor("pain_validation")).toHaveLength(0);
  });

  describe("duplicate delivery", () => {
    it("executes once, advances once, and requests the next stage once when delivered sequentially", async () => {
      const t = await setup({ status: "pain_discovery", stage: "pain_discovery" });
      await t.scheduling.scheduler.requestStage(t.session.id, "pain_discovery");

      const results = [];
      for (let i = 0; i < 4; i += 1) results.push(await t.deliver());

      expect(results).toEqual(["executed", "not_claimed", "not_claimed", "not_claimed"]);
      expect(t.executions()).toBe(1);
      expect(await statusOf(t)).toBe("pain_validation");
      expect(t.scheduling.requestsFor("pain_validation")).toHaveLength(1);
    });

    it("executes once, advances once, and requests the next stage once when delivered through Promise.all", async () => {
      const t = await setup({ status: "pain_discovery", stage: "pain_discovery" });
      await t.scheduling.scheduler.requestStage(t.session.id, "pain_discovery");

      const results = await Promise.all(Array.from({ length: 5 }, () => t.deliver()));

      expect(results.filter((result) => result === "executed")).toHaveLength(1);
      expect(results.filter((result) => result === "not_claimed")).toHaveLength(4);
      expect(t.executions()).toBe(1);
      expect(await statusOf(t)).toBe("pain_validation");
      expect(t.scheduling.requestsFor("pain_validation")).toHaveLength(1);
      expect(await t.jobs.findById("job-pain_discovery")).toMatchObject({
        state: "completed",
        attempts: 1,
      });
    });
  });
});
