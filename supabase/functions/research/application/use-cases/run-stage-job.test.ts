import { describe, expect, it } from "vitest";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import {
  makeContinuationHandler,
  makeFailingHandler,
  makeNoopHandler,
  makeSlowHandler,
} from "../../testing/test-stage-handlers.ts";
import { BudgetExceededError } from "../budget-enforcer.ts";
import { ProviderError } from "../provider-error.ts";
import type { HandlerRegistry } from "../handler-registry.ts";
import type { StageAbortSignal, StageContext, StageHandler } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { makeRunStageJob, type RunStageJobInput, type StageRunLogEntry } from "./run-stage-job.ts";
import type { SessionStatus } from "@problem-hunter/contracts";

const OWNER = "worker-a";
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
    maxAttempts: 3,
    retryBaseDelaySeconds: 10,
    retryMaxDelaySeconds: 100,
    workerBatchSize: 3,
    sessionStallTimeoutSeconds: 600,
    recoverySweepBatchSize: 50,
  },
};

/** A signal the test aborts by hand. */
function makeSignal() {
  let aborted = false;
  const listeners = new Set<() => void>();
  const signal: StageAbortSignal = {
    get aborted() {
      return aborted;
    },
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return {
    signal,
    abort() {
      aborted = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

async function setup(options: {
  sessionStatus: SessionStatus;
  stage: ResearchStage;
  handler?: StageHandler | null;
  attempts?: number;
}) {
  const harness = makeTestHarness();
  const session = await harness.seedSession({ status: options.sessionStatus });
  const jobs = new InMemoryJobRepository();
  const agentRuns = new InMemoryAgentRunRepository();
  const logs: StageRunLogEntry[] = [];
  const seenContexts: StageContext[] = [];
  const handler =
    options.handler === undefined
      ? makeNoopHandler(options.stage, "market_hunter")
      : options.handler;
  const registry: HandlerRegistry = {
    get: (stage) => {
      if (handler === null || stage !== handler.stage) return null;
      return {
        stage: handler.stage,
        agentType: handler.agentType,
        execute: (context) => {
          seenContexts.push(context);
          return handler.execute(context);
        },
      };
    },
  };
  jobs.seedJob({
    id: "job-1",
    researchSessionId: session.id,
    stage: options.stage,
    messageId: "7",
    state: "queued",
    attempts: options.attempts === undefined ? 0 : options.attempts - 1,
    maxAttempts: settings.job.maxAttempts,
    leaseOwner: null,
    leaseExpiresAt: null,
    finishedAt: null,
    failureCode: null,
  });
  const claim = await jobs.claimJob({
    sessionId: session.id,
    stage: options.stage,
    leaseOwner: OWNER,
    leaseSeconds: 60,
    maxAttempts: settings.job.maxAttempts,
    now: harness.clock.now(),
  });
  if (!claim.applied) throw new Error("setup: claim not applied");
  const run = makeRunStageJob({
    sessionRepo: harness.repo,
    jobs,
    agentRuns,
    handlers: registry,
    // Test handlers never touch the services.
    servicesFactory: () => ({}) as never,
    advance: harness.advanceResearchSession,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings,
    log: (entry) => logs.push(entry),
  });
  const abort = makeSignal();
  const input: RunStageJobInput = {
    jobId: "job-1",
    sessionId: session.id,
    stage: options.stage,
    messageId: "7",
    leaseOwner: OWNER,
    attempt: claim.job.attempts,
    abortSignal: abort.signal,
  };
  return { harness, session, jobs, agentRuns, run, input, abort, logs, seenContexts };
}

describe("makeRunStageJob", () => {
  it("enters the first stage, runs the handler, completes the job, then advances once", async () => {
    const t = await setup({ sessionStatus: "pending", stage: "audience_research" });
    expect(await t.run(t.input)).toBe("executed");
    expect((await t.jobs.findById("job-1"))?.state).toBe("completed");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
    expect(t.harness.scheduler.requests.map((r) => r.stage)).toEqual([
      "audience_research",
      "pain_discovery",
    ]);
    expect(t.agentRuns.rows).toMatchObject([
      { agentType: "market_hunter", stage: "audience_research", status: "completed" },
    ]);
  });

  it("hands the handler a context without the owner", async () => {
    const t = await setup({ sessionStatus: "audience_research", stage: "audience_research" });
    await t.run(t.input);
    const context = t.seenContexts[0];
    expect(context).toBeDefined();
    expect(Object.keys(context ?? {}).sort()).toEqual([
      "abortSignal",
      "attempt",
      "configuration",
      "scopeLimits",
      "services",
      "sessionId",
    ]);
  });

  it("completes the session after evidence_audit succeeds", async () => {
    const t = await setup({ sessionStatus: "evidence_audit", stage: "evidence_audit" });
    expect(await t.run(t.input)).toBe("executed");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("completed");
  });

  it("cancels the job for a completed or failed session without running a handler", async () => {
    for (const status of ["completed", "failed"] as const) {
      const t = await setup({ sessionStatus: status, stage: "pain_discovery" });
      expect(await t.run(t.input)).toBe("skipped");
      expect((await t.jobs.findById("job-1"))?.state).toBe("cancelled");
      expect(t.seenContexts).toHaveLength(0);
    }
  });

  it("cancels a stale message for a stage the session is not at", async () => {
    const t = await setup({ sessionStatus: "market_research", stage: "pain_discovery" });
    expect(await t.run(t.input)).toBe("skipped");
    expect((await t.jobs.findById("job-1"))?.state).toBe("cancelled");
    expect(t.seenContexts).toHaveLength(0);
    expect(t.agentRuns.rows).toHaveLength(0);
  });

  it("fails closed without retry when no handler is registered", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: null,
    });
    expect(await t.run(t.input)).toBe("failed");
    expect(await t.jobs.findById("job-1")).toMatchObject({
      state: "failed",
      failureCode: "internal_error",
    });
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("failed");
    expect(t.agentRuns.rows).toHaveLength(0);
  });

  it("re-queues a retryable failure with backoff and leaves the session in place", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeFailingHandler("pain_discovery"),
    });
    expect(await t.run(t.input)).toBe("retried");
    expect(await t.jobs.findById("job-1")).toMatchObject({
      state: "queued",
      leaseOwner: null,
      errorCode: "STAGE_INTERNAL_ERROR",
    });
    expect(t.jobs.requeues).toEqual([{ jobId: "job-1", messageId: "7", delaySeconds: 10 }]);
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
    expect(t.agentRuns.rows).toMatchObject([
      { status: "failed", errorCode: "STAGE_INTERNAL_ERROR" },
    ]);
  });

  it("fails the job and the session once attempts are exhausted", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeFailingHandler("pain_discovery"),
      attempts: 3,
    });
    expect(await t.run(t.input)).toBe("failed");
    expect(await t.jobs.findById("job-1")).toMatchObject({
      state: "failed",
      failureCode: "internal_error",
    });
    expect((await t.harness.repo.findById(t.session.id))?.failure?.code).toBe("internal_error");
  });

  it("does not retry a budget refusal", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeFailingHandler("pain_discovery", new BudgetExceededError("maxQueries")),
    });
    expect(await t.run(t.input)).toBe("failed");
    expect((await t.jobs.findById("job-1"))?.failureCode).toBe("limit_exceeded");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("failed");
  });

  it("treats an aborted attempt as a retryable timeout", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeSlowHandler("pain_discovery", 1_000_000),
    });
    const pending = t.run(t.input);
    t.abort.abort();
    expect(await pending).toBe("retried");
    expect((await t.jobs.findById("job-1"))?.errorCode).toBe("STAGE_TIMEOUT");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
  });

  it("runs no handler when the budget is already spent", async () => {
    const t = await setup({ sessionStatus: "pain_discovery", stage: "pain_discovery" });
    t.abort.abort();
    expect(await t.run(t.input)).toBe("retried");
    expect(t.seenContexts).toHaveLength(0);
  });

  it("re-queues a continuing stage without delay, advance, or failure", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeContinuationHandler("pain_discovery", 1),
    });
    expect(await t.run(t.input)).toBe("continued");
    expect(t.jobs.requeues).toEqual([{ jobId: "job-1", messageId: "7", delaySeconds: 0 }]);
    expect((await t.jobs.findById("job-1"))?.state).toBe("queued");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
  });

  it("bounds continuation by max attempts", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeContinuationHandler("pain_discovery", 10),
      attempts: 3,
    });
    expect(await t.run(t.input)).toBe("failed");
    expect((await t.jobs.findById("job-1"))?.failureCode).toBe("timeout");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("failed");
  });

  it("applies no bookkeeping and no advance when the lease belongs to another invocation", async () => {
    const t = await setup({ sessionStatus: "pain_discovery", stage: "pain_discovery" });
    expect(await t.run({ ...t.input, leaseOwner: "stale-worker" })).toBe("skipped");
    expect((await t.jobs.findById("job-1"))?.state).toBe("running");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
    expect(t.harness.scheduler.requests.map((r) => r.stage)).not.toContain("market_research");
  });

  it("skips the session failure when another invocation already failed the job", async () => {
    const t = await setup({
      sessionStatus: "pain_discovery",
      stage: "pain_discovery",
      handler: makeFailingHandler("pain_discovery"),
      attempts: 3,
    });
    expect(await t.run({ ...t.input, leaseOwner: "stale-worker" })).toBe("skipped");
    expect((await t.harness.repo.findById(t.session.id))?.status).toBe("pain_discovery");
  });

  it("keeps the stage result when recording the agent run fails", async () => {
    const t = await setup({ sessionStatus: "pain_discovery", stage: "pain_discovery" });
    t.agentRuns.failFinishWith(true);
    expect(await t.run(t.input)).toBe("executed");
    expect(t.logs).toEqual([
      {
        event: "agent_run_record_failed",
        operation: "finish",
        sessionId: t.session.id,
        stage: "pain_discovery",
      },
    ]);
  });
});

describe("makeRunStageJob failure logging", () => {
  const throwing = (error: unknown): StageHandler => ({
    stage: "audience_research",
    agentType: "pain_hunter",
    execute: () => Promise.reject(error),
  });

  it("logs the provider, code, and operation of a ProviderError without its message", async () => {
    const error = new ProviderError({
      code: "INVALID_REQUEST",
      provider: "gemini",
      operation: "generate",
      cause: new Error("SECRET-PROVIDER-DETAIL key=abc"),
    });
    const t = await setup({
      sessionStatus: "audience_research",
      stage: "audience_research",
      handler: throwing(error),
    });
    await t.run(t.input);
    const entry = t.logs.find((log) => log.event === "stage_attempt_failed");
    expect(entry).toMatchObject({
      event: "stage_attempt_failed",
      stage: "audience_research",
      attempt: 1,
      // A rejected request is not a provider outage: it is stored as an internal error.
      errorCode: "STAGE_INTERNAL_ERROR",
      errorClass: "ProviderError",
      provider: "gemini",
      providerCode: "INVALID_REQUEST",
      providerOperation: "generate",
      decision: "fail",
    });
    expect(JSON.stringify(t.logs)).not.toContain("SECRET-PROVIDER-DETAIL");
  });

  it("logs the class name of an unexpected error, never its message", async () => {
    class SchemaMismatch extends Error {
      override name = "SchemaMismatch";
    }
    const t = await setup({
      sessionStatus: "audience_research",
      stage: "audience_research",
      handler: throwing(new SchemaMismatch("SECRET-MESSAGE with user data")),
    });
    await t.run(t.input);
    const entry = t.logs.find((log) => log.event === "stage_attempt_failed");
    expect(entry).toMatchObject({
      errorCode: "STAGE_INTERNAL_ERROR",
      errorClass: "SchemaMismatch",
      decision: "retry",
    });
    expect(JSON.stringify(t.logs)).not.toContain("SECRET-MESSAGE");
  });

  it("logs a missing handler", async () => {
    const t = await setup({
      sessionStatus: "audience_research",
      stage: "audience_research",
      handler: null,
    });
    await t.run(t.input);
    expect(t.logs).toContainEqual(
      expect.objectContaining({ event: "stage_attempt_failed", errorClass: "MissingStageHandler" }),
    );
  });
});
