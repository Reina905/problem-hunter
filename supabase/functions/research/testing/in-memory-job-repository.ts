import {
  applyJobEvent,
  isTerminalJobState,
  type JobEvent,
  type JobSnapshot,
} from "../domain/job-lifecycle.ts";
import { isActiveStatus, isTerminalStatus, RESEARCH_STAGES } from "../domain/lifecycle.ts";
import type {
  ClaimJobInput,
  ClaimJobResult,
  FailJobInput,
  JobRepository,
  JobSummary,
  JobWriteResult,
  RequeueJobInput,
  SessionStageRequest,
} from "../application/ports/job-repository.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import type { SessionStatus } from "@problem-hunter/contracts";

export type JobRepositoryOperationName =
  | "findById"
  | "findBySessionAndStage"
  | "listRunningWithExpiredLease"
  | "listCompletedAheadOfSession"
  | "listActiveSessionsMissingCurrentStageJob"
  | "listStalledActiveSessions"
  | "listOrphanedJobsOfTerminalSessions"
  | "claimJob"
  | "completeJob"
  | "failJob"
  | "cancelJob"
  | "requeueJob";

/**
 * Failure injection points. `before` is synchronous and runs strictly before an
 * operation's read; `after` runs strictly after it and may delay or throw.
 */
export interface JobRepositoryFailureHooks {
  before(operation: JobRepositoryOperationName): void;
  after(operation: JobRepositoryOperationName): Promise<void> | void;
}

const noopHooks: JobRepositoryFailureHooks = { before: () => {}, after: () => {} };

/** The session columns the scans read. */
export interface JobSessionRow {
  readonly id: string;
  readonly status: SessionStatus;
  readonly updatedAt: Date;
}

/** One recorded `requeueJob`, standing in for the message visibility change. */
export interface RecordedRequeue {
  readonly jobId: string;
  readonly messageId: string;
  readonly delaySeconds: number;
}
/**
 * In-memory job store. Tests seed and mutate state through `seedJob`, `updateJob`,
 * `seedSession`, and `updateSession`. Every Port operation is one synchronous
 * compare-and-set block between its `before` hook and its `after` hook, which
 * mirrors the single conditional statement of the database function it stands for.
 */
export class InMemoryJobRepository implements JobRepository {
  readonly #jobs = new Map<string, JobSummary>();
  readonly #sessions = new Map<string, JobSessionRow>();
  readonly #hooks: JobRepositoryFailureHooks;
  /** Every applied `requeueJob`, in order. */
  readonly requeues: RecordedRequeue[] = [];

  constructor(hooks: JobRepositoryFailureHooks = noopHooks) {
    this.#hooks = hooks;
  }

  // --- test-side helpers (not part of the Port) ---

  seedJob(job: JobSummary): void {
    const duplicate = [...this.#jobs.values()].some(
      (existing) =>
        existing.id !== job.id &&
        existing.researchSessionId === job.researchSessionId &&
        existing.stage === job.stage,
    );
    if (duplicate) throw new Error("Duplicate job for (session, stage)");
    this.#jobs.set(job.id, job);
  }

  updateJob(jobId: string, changes: Partial<Omit<JobSummary, "id">>): void {
    const current = this.#jobs.get(jobId);
    if (current === undefined) throw new Error("Unknown job");
    this.#jobs.set(jobId, { ...current, ...changes });
  }

  seedSession(session: JobSessionRow): void {
    this.#sessions.set(session.id, session);
  }

  updateSession(sessionId: string, changes: Partial<Omit<JobSessionRow, "id">>): void {
    const current = this.#sessions.get(sessionId);
    if (current === undefined) throw new Error("Unknown session");
    this.#sessions.set(sessionId, { ...current, ...changes });
  }

  // --- Port ---

  async findById(jobId: string): Promise<JobSummary | null> {
    this.#hooks.before("findById");
    const found = this.#jobs.get(jobId) ?? null;
    await this.#hooks.after("findById");
    return found;
  }

  async findBySessionAndStage(sessionId: string, stage: ResearchStage): Promise<JobSummary | null> {
    this.#hooks.before("findBySessionAndStage");
    const found = this.#find(sessionId, stage) ?? null;
    await this.#hooks.after("findBySessionAndStage");
    return found;
  }

  async listRunningWithExpiredLease(limit: number, now: Date): Promise<readonly JobSummary[]> {
    this.#hooks.before("listRunningWithExpiredLease");
    const rows = this.#scanJobs(
      limit,
      (job) =>
        job.state === "running" &&
        job.leaseExpiresAt !== null &&
        job.leaseExpiresAt.getTime() <= now.getTime(),
    );
    await this.#hooks.after("listRunningWithExpiredLease");
    return rows;
  }

  async listCompletedAheadOfSession(limit: number): Promise<readonly JobSummary[]> {
    this.#hooks.before("listCompletedAheadOfSession");
    const rows = this.#scanJobs(limit, (job) => {
      if (job.state !== "completed") return false;
      const session = this.#sessions.get(job.researchSessionId);
      if (session === undefined || !isActiveStatus(session.status)) return false;
      // Session has not advanced past the job's stage: still pending or at/before it.
      const sessionIndex =
        session.status === "pending" ? -1 : RESEARCH_STAGES.indexOf(session.status);
      return sessionIndex <= RESEARCH_STAGES.indexOf(job.stage);
    });
    await this.#hooks.after("listCompletedAheadOfSession");
    return rows;
  }

  async listActiveSessionsMissingCurrentStageJob(
    limit: number,
  ): Promise<readonly SessionStageRequest[]> {
    this.#hooks.before("listActiveSessionsMissingCurrentStageJob");
    const rows: SessionStageRequest[] = [];
    for (const session of this.#sessions.values()) {
      if (rows.length >= limit) break;
      if (!isActiveStatus(session.status)) continue;
      if (session.status === "pending") {
        rows.push({ sessionId: session.id, stage: "pending" });
      } else if (this.#find(session.id, session.status as ResearchStage) === undefined) {
        rows.push({ sessionId: session.id, stage: session.status as ResearchStage });
      }
    }
    await this.#hooks.after("listActiveSessionsMissingCurrentStageJob");
    return rows;
  }

  async listStalledActiveSessions(staleBefore: Date, limit: number): Promise<readonly string[]> {
    this.#hooks.before("listStalledActiveSessions");
    const ids: string[] = [];
    for (const session of this.#sessions.values()) {
      if (ids.length >= limit) break;
      if (isActiveStatus(session.status) && session.updatedAt.getTime() < staleBefore.getTime()) {
        ids.push(session.id);
      }
    }
    await this.#hooks.after("listStalledActiveSessions");
    return ids;
  }

  async listOrphanedJobsOfTerminalSessions(limit: number): Promise<readonly JobSummary[]> {
    this.#hooks.before("listOrphanedJobsOfTerminalSessions");
    const rows = this.#scanJobs(limit, (job) => {
      if (isTerminalJobState(job.state)) return false;
      const session = this.#sessions.get(job.researchSessionId);
      return session !== undefined && isTerminalStatus(session.status);
    });
    await this.#hooks.after("listOrphanedJobsOfTerminalSessions");
    return rows;
  }

  async claimJob(input: ClaimJobInput): Promise<ClaimJobResult> {
    this.#hooks.before("claimJob");
    const result = this.#claim(input);
    await this.#hooks.after("claimJob");
    return result;
  }
  async completeJob(jobId: string, leaseOwner: string, now: Date): Promise<JobWriteResult> {
    this.#hooks.before("completeJob");
    const result = this.#apply(
      jobId,
      { type: "complete" },
      now,
      (job) => job.leaseOwner === leaseOwner,
    );
    await this.#hooks.after("completeJob");
    return result;
  }
  async failJob(input: FailJobInput): Promise<JobWriteResult> {
    this.#hooks.before("failJob");
    const result = this.#apply(
      input.jobId,
      { type: "fail", failureCode: input.failureCode },
      input.now,
      (job) => input.leaseOwner === null || job.leaseOwner === input.leaseOwner,
      { errorCode: input.errorCode },
    );
    await this.#hooks.after("failJob");
    return result;
  }
  async cancelJob(jobId: string, leaseOwner: string | null, now: Date): Promise<JobWriteResult> {
    this.#hooks.before("cancelJob");
    const result = this.#apply(
      jobId,
      { type: "cancel" },
      now,
      (job) => leaseOwner === null || job.leaseOwner === leaseOwner,
    );
    await this.#hooks.after("cancelJob");
    return result;
  }
  async requeueJob(input: RequeueJobInput): Promise<JobWriteResult> {
    this.#hooks.before("requeueJob");
    const result = this.#apply(
      input.jobId,
      { type: "schedule_retry" },
      input.now,
      (job) => job.leaseOwner === input.leaseOwner,
      { errorCode: input.errorCode },
    );
    if (result.applied) {
      this.requeues.push({
        jobId: input.jobId,
        messageId: input.messageId,
        delaySeconds: input.delaySeconds,
      });
    }
    await this.#hooks.after("requeueJob");
    return result;
  }
  #claim(input: ClaimJobInput): ClaimJobResult {
    const job = this.#find(input.sessionId, input.stage);
    if (job === undefined) return { applied: false, reason: "NOT_FOUND", jobId: null };
    if (isTerminalJobState(job.state)) {
      return { applied: false, reason: "TERMINAL", jobId: job.id };
    }
    // The bound comes from the caller, as it does for `claim_stage_job`.
    const bounded: JobSnapshot = { ...job, maxAttempts: input.maxAttempts };
    const event: JobEvent =
      job.state === "queued"
        ? { type: "claim", leaseOwner: input.leaseOwner }
        : { type: "lease_takeover", leaseOwner: input.leaseOwner };
    const outcome = applyJobEvent(bounded, event, input.now, input.leaseSeconds);
    if (!outcome.ok) {
      const reason = outcome.reason === "ATTEMPTS_EXHAUSTED" ? "ATTEMPTS_EXHAUSTED" : "LEASE_HELD";
      return { applied: false, reason, jobId: job.id };
    }
    const claimed: JobSummary = { ...job, ...outcome.job, maxAttempts: job.maxAttempts };
    this.#jobs.set(job.id, claimed);
    return { applied: true, job: claimed };
  }
  /** Applies `event` only when the job exists, `guard` holds, and the lifecycle permits it. */
  #apply(
    jobId: string,
    event: JobEvent,
    now: Date,
    guard: (job: JobSummary) => boolean,
    extra: Partial<JobSummary> = {},
  ): JobWriteResult {
    const job = this.#jobs.get(jobId);
    if (job === undefined || !guard(job)) return { applied: false };
    const outcome = applyJobEvent(job, event, now, 0);
    if (!outcome.ok) return { applied: false };
    this.#jobs.set(jobId, { ...job, ...outcome.job, ...extra });
    return { applied: true };
  }
  #find(sessionId: string, stage: ResearchStage): JobSummary | undefined {
    for (const job of this.#jobs.values()) {
      if (job.researchSessionId === sessionId && job.stage === stage) return job;
    }
    return undefined;
  }

  #scanJobs(limit: number, predicate: (job: JobSummary) => boolean): JobSummary[] {
    const rows: JobSummary[] = [];
    for (const job of this.#jobs.values()) {
      if (rows.length >= limit) break;
      if (predicate(job)) rows.push(job);
    }
    return rows;
  }
}
