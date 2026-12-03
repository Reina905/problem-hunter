import { RESEARCH_STAGES, isActiveStatus } from "../../domain/lifecycle.ts";
import type { Principal } from "../../domain/principal.ts";
import type { Clock } from "../ports/clock.ts";
import type { JobRepository } from "../ports/job-repository.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import type { StageQueueGateway } from "../ports/stage-queue-gateway.ts";
import type { ResearchStage, StageScheduler } from "../ports/stage-scheduler.ts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { makeAdvanceResearchSession } from "./advance-research-session.ts";
import type { makeFailResearchSession } from "./fail-research-session.ts";

/** The sweep always acts as the system (Requirement 11.9). */
const SYSTEM_PRINCIPAL: Principal = { kind: "system" };

export type RecoverySweepPass =
  | "expired_lease"
  | "stale_completion"
  | "missing_stage_request"
  | "stalled_session"
  | "orphaned_job";

/** Counts only (Requirement 11.11): one number per repair category. */
export interface RecoverySweepCounts {
  readonly expiredLeaseFailed: number;
  readonly staleCompletionsAdvanced: number;
  readonly missingStageRequestsRepaired: number;
  readonly stalledSessionsFailed: number;
  readonly orphanedJobsCancelled: number;
}

export interface RecoverySweepLogEntry {
  /** One item could not be repaired; it is retried by the next sweep. */
  readonly event: "recovery_repair_failed";
  readonly pass: RecoverySweepPass;
}

export interface RunRecoverySweepDeps {
  readonly jobs: JobRepository;
  readonly sessionRepo: ResearchSessionRepository;
  readonly scheduler: StageScheduler;
  readonly queue: Pick<StageQueueGateway, "archiveMessage">;
  readonly advance: ReturnType<typeof makeAdvanceResearchSession>;
  readonly fail: ReturnType<typeof makeFailResearchSession>;
  readonly clock: Clock;
  readonly settings: Pick<PipelineSettings, "job">;
  /** Receives pass names only, never identifiers' values or error messages. */
  readonly log?: (entry: RecoverySweepLogEntry) => void;
}

/**
 * The Recovery_Sweep (Requirement 11): five passes, each bounded by
 * `recoverySweepBatchSize`. Repairs use the Use_Cases and lease-conditional job writes
 * only. A failing item is skipped and left for the next sweep, so one poisoned row
 * cannot block the others.
 */
export function makeRunRecoverySweep(
  deps: RunRecoverySweepDeps,
): () => Promise<RecoverySweepCounts> {
  const { jobs, settings } = deps;
  const batch = settings.job.recoverySweepBatchSize;

  async function repairEach<T>(
    pass: RecoverySweepPass,
    items: readonly T[],
    repair: (item: T) => Promise<boolean>,
  ): Promise<number> {
    let repaired = 0;
    for (const item of items) {
      try {
        if (await repair(item)) repaired += 1;
      } catch {
        deps.log?.({ event: "recovery_repair_failed", pass });
      }
    }
    return repaired;
  }

  /** 11.2, 11.3: only a running job whose attempts are spent is failed. */
  function failExpiredLeases(): Promise<number> {
    return (async () => {
      const rows = await jobs.listRunningWithExpiredLease(batch, deps.clock.now());
      const exhausted = rows.filter((job) => job.attempts >= job.maxAttempts);
      return repairEach("expired_lease", exhausted, async (job) => {
        // Conditional on the lease owner seen by the scan: a takeover in between wins.
        const written = await jobs.failJob({
          jobId: job.id,
          leaseOwner: job.leaseOwner,
          failureCode: "timeout",
          errorCode: "STAGE_TIMEOUT",
          now: deps.clock.now(),
        });
        if (!written.applied) return false;
        await deps.fail(job.researchSessionId, "timeout", SYSTEM_PRINCIPAL);
        return true;
      });
    })();
  }

  /** 11.4 */
  async function advanceStaleCompletions(): Promise<number> {
    const rows = await jobs.listCompletedAheadOfSession(batch);
    return repairEach("stale_completion", rows, async (job) => {
      const result = await deps.advance(job.researchSessionId, job.stage, SYSTEM_PRINCIPAL);
      return result.outcome === "advanced";
    });
  }

  /** 11.5, 11.6 */
  async function repairMissingStageRequests(): Promise<number> {
    const rows = await jobs.listActiveSessionsMissingCurrentStageJob(batch);
    return repairEach("missing_stage_request", rows, async (request) => {
      let stage: ResearchStage;
      if (request.stage === "pending") {
        const session = await deps.sessionRepo.findById(request.sessionId);
        if (session === null || session.status !== "pending") return false;
        const ageMs = deps.clock.now().getTime() - session.createdAt.getTime();
        if (ageMs <= settings.job.sessionStallTimeoutSeconds * 1000) return false;
        stage = "audience_research";
      } else {
        stage = request.stage;
      }
      if ((await jobs.findBySessionAndStage(request.sessionId, stage)) !== null) return false;
      const requested = await deps.scheduler.requestStage(request.sessionId, stage);
      return requested.ok;
    });
  }

  async function hasLeasedRunningJob(sessionId: string): Promise<boolean> {
    const nowMs = deps.clock.now().getTime();
    for (const stage of RESEARCH_STAGES as readonly ResearchStage[]) {
      const job = await jobs.findBySessionAndStage(sessionId, stage);
      if (
        job !== null &&
        job.state === "running" &&
        job.leaseExpiresAt !== null &&
        job.leaseExpiresAt.getTime() > nowMs
      ) {
        return true;
      }
    }
    return false;
  }

  /** 11.7 */
  async function failStalledSessions(): Promise<number> {
    const staleBefore = new Date(
      deps.clock.now().getTime() - settings.job.sessionStallTimeoutSeconds * 1000,
    );
    const ids = await jobs.listStalledActiveSessions(staleBefore, batch);
    return repairEach("stalled_session", ids, async (sessionId) => {
      const session = await deps.sessionRepo.findById(sessionId);
      if (session === null || !isActiveStatus(session.status)) return false;
      if (await hasLeasedRunningJob(sessionId)) return false;
      const result = await deps.fail(sessionId, "timeout", SYSTEM_PRINCIPAL);
      return result.outcome === "failed";
    });
  }

  /** 11.8 */
  async function cancelOrphanedJobs(): Promise<number> {
    const rows = await jobs.listOrphanedJobsOfTerminalSessions(batch);
    return repairEach("orphaned_job", rows, async (job) => {
      const written = await jobs.cancelJob(job.id, job.leaseOwner, deps.clock.now());
      if (!written.applied) return false;
      if (job.messageId !== null) await deps.queue.archiveMessage(job.messageId);
      return true;
    });
  }

  return async function runRecoverySweep() {
    const expiredLeaseFailed = await failExpiredLeases();
    const staleCompletionsAdvanced = await advanceStaleCompletions();
    const missingStageRequestsRepaired = await repairMissingStageRequests();
    const stalledSessionsFailed = await failStalledSessions();
    const orphanedJobsCancelled = await cancelOrphanedJobs();
    return {
      expiredLeaseFailed,
      staleCompletionsAdvanced,
      missingStageRequestsRepaired,
      stalledSessionsFailed,
      orphanedJobsCancelled,
    };
  };
}
