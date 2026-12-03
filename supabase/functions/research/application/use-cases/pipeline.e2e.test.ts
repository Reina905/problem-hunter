import { describe, expect, it } from "vitest";
import type { ProgressView, SessionStatus } from "@problem-hunter/contracts";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { InMemoryResearchPool } from "../../testing/in-memory-research-pool.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import {
  makeFailingHandler,
  makeNoopHandler,
  makePartialPersistenceHandler,
  makeSlowHandler,
} from "../../testing/test-stage-handlers.ts";
import type { HandlerRegistry } from "../handler-registry.ts";
import type { JobSummary } from "../ports/job-repository.ts";
import type { StageAbortSignal, StageHandler } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { buildProgressView } from "../progress-view.ts";
import { makeRunStageJob } from "./run-stage-job.ts";

const STAGES = RESEARCH_STAGES as readonly ResearchStage[];
const WORKER = "worker-e2e";
const MAX_ATTEMPTS = 3;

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

const AGENT_BY_STAGE = {
  audience_research: "pain_hunter",
  pain_discovery: "pain_hunter",
  pain_validation: "pain_hunter",
  market_research: "market_hunter",
  market_gap_analysis: "market_hunter",
  opportunity_generation: "opportunity_architect",
  opportunity_evaluation: "opportunity_architect",
  evidence_audit: "evidence_auditor",
} as const;

/** One session with a queued job for each stage, driven stage by stage like the worker does. */
async function setupPipeline(handlerFor: (stage: ResearchStage) => StageHandler) {
  const harness = makeTestHarness();
  const session = await harness.seedSession({ status: "pending" });
  const pool = new InMemoryResearchPool();
  pool.createSession(session.id);
  const jobs = new InMemoryJobRepository();
  const agentRuns = new InMemoryAgentRunRepository();
  const registry: HandlerRegistry = {
    get: (stage) => handlerFor(stage),
  };
  STAGES.forEach((stage, index) => {
    jobs.seedJob({
      id: `job-${stage}`,
      researchSessionId: session.id,
      stage,
      messageId: String(index + 1),
      state: "queued",
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      leaseOwner: null,
      leaseExpiresAt: null,
      finishedAt: null,
      failureCode: null,
    });
  });
  const run = makeRunStageJob({
    sessionRepo: harness.repo,
    jobs,
    agentRuns,
    handlers: registry,
    servicesFactory: () => ({}) as never,
    advance: harness.advanceResearchSession,
    fail: harness.failResearchSession,
    clock: harness.clock,
    settings,
  });

  const views: ProgressView[] = [];
  async function snapshotView(): Promise<ProgressView> {
    const current = await harness.repo.findById(session.id);
    if (current === null) throw new Error("session missing");
    const jobList: JobSummary[] = [];
    for (const stage of STAGES) {
      const job = await jobs.findBySessionAndStage(session.id, stage);
      if (job !== null) jobList.push(job);
    }
    const sources = await pool.listSources(session.id);
    const view = buildProgressView({
      session: current,
      jobs: jobList,
      sourcesFound: sources.length,
      sourcesReusedFromCache: sources.filter((source) => source.reusedFromCache).length,
      agentByStage: AGENT_BY_STAGE,
    });
    views.push(view);
    return view;
  }

  /** Claims the stage's job and runs it, as the Stage_Worker does for one message. */
  async function runStage(stage: ResearchStage, options: { exhaustAttempts?: boolean } = {}) {
    if (options.exhaustAttempts === true) {
      jobs.updateJob(`job-${stage}`, { attempts: MAX_ATTEMPTS - 1 });
    }
    const claim = await jobs.claimJob({
      sessionId: session.id,
      stage,
      leaseOwner: WORKER,
      leaseSeconds: settings.job.leaseSeconds,
      maxAttempts: MAX_ATTEMPTS,
      now: harness.clock.now(),
    });
    if (!claim.applied) throw new Error(`claim not applied for ${stage}`);
    const abort = makeSignal();
    const pending = run({
      jobId: claim.job.id,
      sessionId: session.id,
      stage,
      messageId: claim.job.messageId ?? "0",
      leaseOwner: WORKER,
      attempt: claim.job.attempts,
      abortSignal: abort.signal,
    });
    return { result: pending, abort };
  }

  async function sessionStatus(): Promise<SessionStatus | undefined> {
    return (await harness.repo.findById(session.id))?.status;
  }

  return { harness, session, pool, jobs, run, runStage, snapshotView, views, sessionStatus };
}

describe("research pipeline end to end over the in-memory doubles", () => {
  it("runs all eight stages in order and completes the session", async () => {
    const p = await setupPipeline((stage) => makeNoopHandler(stage, AGENT_BY_STAGE[stage]));
    const statusBeforeEachStage: (SessionStatus | undefined)[] = [];
    const statusAfterEachStage: (SessionStatus | undefined)[] = [];

    for (const stage of STAGES) {
      // The first stage is entered from `pending` by the runner itself.
      statusBeforeEachStage.push(await p.sessionStatus());
      const { result } = await p.runStage(stage);
      expect(await p.snapshotView().then((view) => view.stages)).toBeDefined();
      expect(await result).toBe("executed");
      statusAfterEachStage.push(await p.sessionStatus());
      const job = await p.jobs.findBySessionAndStage(p.session.id, stage);
      expect(job).toMatchObject({ state: "completed", failureCode: null });
      expect(job?.finishedAt).not.toBeNull();
      await p.snapshotView();
    }

    expect(statusBeforeEachStage).toEqual(["pending", ...STAGES.slice(1)]);
    expect(statusAfterEachStage).toEqual([...STAGES.slice(1), "completed"]);
    expect(p.harness.scheduler.requests.map((request) => request.stage)).toEqual(STAGES);

    // Every stage job is completed before the session is.
    for (const stage of STAGES) {
      expect((await p.jobs.findBySessionAndStage(p.session.id, stage))?.state).toBe("completed");
    }
    const finalView = p.views[p.views.length - 1];
    expect(finalView).toMatchObject({
      status: "completed",
      currentStageIndex: null,
      activeAgentType: null,
    });
    expect(finalView?.stages.every((entry) => entry.state === "completed")).toBe(true);
  });

  it("shows a running stage with the preceding stages completed while a job runs", async () => {
    const p = await setupPipeline((stage) =>
      stage === "market_research"
        ? makeSlowHandler(stage, 1_000_000, AGENT_BY_STAGE[stage])
        : makeNoopHandler(stage, AGENT_BY_STAGE[stage]),
    );
    for (const stage of STAGES.slice(0, 3)) {
      expect(await (await p.runStage(stage)).result).toBe("executed");
    }
    // The slow handler keeps the claimed `market_research` job running.
    const inFlight = await p.runStage("market_research");
    const view = await p.snapshotView();
    inFlight.abort.abort();
    expect(await inFlight.result).toBe("retried");
    expect(view.currentStageIndex).toBe(4);
    expect(view.activeAgentType).toBe("market_hunter");
    expect(view.stages.map((entry) => entry.state)).toEqual([
      "completed",
      "completed",
      "completed",
      "running",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it.each(STAGES.map((stage, index) => [stage, index] as const))(
    "a failing handler at %s leaves the session failed, never completed",
    async (failingStage, failingIndex) => {
      const p = await setupPipeline((stage) =>
        stage === failingStage
          ? makeFailingHandler(stage, new Error("boom"), AGENT_BY_STAGE[stage])
          : makeNoopHandler(stage, AGENT_BY_STAGE[stage]),
      );
      for (const stage of STAGES.slice(0, failingIndex)) {
        expect(await (await p.runStage(stage)).result).toBe("executed");
      }
      expect(await (await p.runStage(failingStage, { exhaustAttempts: true })).result).toBe(
        "failed",
      );

      expect(await p.sessionStatus()).toBe("failed");
      expect((await p.harness.repo.findById(p.session.id))?.failure).toMatchObject({
        code: "internal_error",
        failedAtStatus: failingStage,
      });
      expect(await p.jobs.findBySessionAndStage(p.session.id, failingStage)).toMatchObject({
        state: "failed",
        failureCode: "internal_error",
      });
      // Later stages never ran and the session never reached the next stage.
      expect(p.harness.scheduler.requests.map((request) => request.stage)).not.toContain(
        STAGES[failingIndex + 1],
      );
      const view = await p.snapshotView();
      expect(view.status).toBe("failed");
      expect(view.stages[failingIndex]?.state).toBe("failed");
      expect(view.stages.filter((entry) => entry.state === "completed")).toHaveLength(failingIndex);
    },
  );

  it("does not advance after a handler fails following partial persistence, and keeps the pooled source", async () => {
    const harnessPool = new InMemoryResearchPool();
    // The pool the handler writes to must be the one the pipeline reads.
    const p = await setupPipeline((stage) =>
      stage === "pain_discovery"
        ? makePartialPersistenceHandler(stage, harnessPool, { agentType: "pain_hunter" })
        : makeNoopHandler(stage, AGENT_BY_STAGE[stage]),
    );
    harnessPool.createSession(p.session.id);

    expect(await (await p.runStage("audience_research")).result).toBe("executed");
    // First attempt: retryable failure, the session stays on the stage.
    expect(await (await p.runStage("pain_discovery")).result).toBe("retried");
    expect(await p.sessionStatus()).toBe("pain_discovery");
    expect(p.harness.scheduler.requests.map((request) => request.stage)).not.toContain(
      "pain_validation",
    );
    expect(await harnessPool.listSources(p.session.id)).toHaveLength(1);

    // Exhausted attempts: the session fails and the source is still there.
    expect(await (await p.runStage("pain_discovery", { exhaustAttempts: true })).result).toBe(
      "failed",
    );
    expect(await p.sessionStatus()).toBe("failed");
    const sources = await harnessPool.listSources(p.session.id);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.canonicalUrl).toBe("https://example.com/partial-persistence");
  });

  it("classifies a stage timeout as timeout and fails the session after the last attempt", async () => {
    const p = await setupPipeline((stage) =>
      stage === "audience_research"
        ? makeSlowHandler(stage, 1_000_000, AGENT_BY_STAGE[stage])
        : makeNoopHandler(stage, AGENT_BY_STAGE[stage]),
    );

    // Earlier attempt: retried with the timeout code, session unchanged.
    const first = await p.runStage("audience_research");
    first.abort.abort();
    expect(await first.result).toBe("retried");
    expect((await p.jobs.findBySessionAndStage(p.session.id, "audience_research"))?.errorCode).toBe(
      "STAGE_TIMEOUT",
    );
    expect(await p.sessionStatus()).toBe("audience_research");

    // Last attempt: job and session fail as `timeout`.
    p.jobs.updateJob("job-audience_research", {
      state: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    const last = await p.runStage("audience_research", { exhaustAttempts: true });
    last.abort.abort();
    expect(await last.result).toBe("failed");
    expect(await p.jobs.findBySessionAndStage(p.session.id, "audience_research")).toMatchObject({
      state: "failed",
      failureCode: "timeout",
      errorCode: "STAGE_TIMEOUT",
    });
    expect((await p.harness.repo.findById(p.session.id))?.failure?.code).toBe("timeout");
    expect((await p.snapshotView()).failureCode).toBe("timeout");
  });

  it("completes the session only once every stage job is completed", async () => {
    const p = await setupPipeline((stage) => makeNoopHandler(stage, AGENT_BY_STAGE[stage]));
    for (const stage of STAGES) {
      expect(await (await p.runStage(stage)).result).toBe("executed");
      const status = await p.sessionStatus();
      if (status === "completed") {
        for (const each of STAGES) {
          expect((await p.jobs.findBySessionAndStage(p.session.id, each))?.state).toBe("completed");
        }
      } else {
        // Not completed while this stage job or any later one is unfinished.
        expect(stage).not.toBe("evidence_audit");
      }
    }
    expect(await p.sessionStatus()).toBe("completed");
  });

  it("never completes when the last stage fails after seven stages succeeded", async () => {
    const p = await setupPipeline((stage) =>
      stage === "evidence_audit"
        ? makeFailingHandler(stage, new Error("boom"), AGENT_BY_STAGE[stage])
        : makeNoopHandler(stage, AGENT_BY_STAGE[stage]),
    );
    for (const stage of STAGES.slice(0, 7)) {
      expect(await (await p.runStage(stage)).result).toBe("executed");
    }
    expect(await (await p.runStage("evidence_audit", { exhaustAttempts: true })).result).toBe(
      "failed",
    );
    expect(await p.sessionStatus()).toBe("failed");
  });
});
