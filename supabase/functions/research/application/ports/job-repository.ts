import type { FailureCode } from "@problem-hunter/contracts";
import type { JobSnapshot } from "../../domain/job-lifecycle.ts";
import type { StageErrorCode } from "../retry-policy.ts";
import type { ResearchStage } from "./stage-scheduler.ts";

export interface JobSummary extends JobSnapshot {
  readonly id: string;
  readonly researchSessionId: string;
  readonly stage: ResearchStage;
  /** pgmq message id carried as a decimal string (safe-integer bounds). */
  readonly messageId: string | null;
  /** Fixed error code of the last failed attempt; never a message (Requirement 10.6). */
  readonly errorCode?: StageErrorCode | null;
}

export interface SessionStageRequest {
  readonly sessionId: string;
  readonly stage: ResearchStage | "pending";
}

export interface ClaimJobInput {
  readonly sessionId: string;
  readonly stage: ResearchStage;
  readonly leaseOwner: string;
  readonly leaseSeconds: number;
  readonly maxAttempts: number;
  readonly now: Date;
}
/**
 * Why a claim was not applied. `TERMINAL`: the job already ended (archive the message).
 * `LEASE_HELD`: another invocation holds a valid lease (leave the message).
 * `ATTEMPTS_EXHAUSTED`: the claim would exceed `max_attempts` (the caller fails the job).
 */
export type ClaimRejection = "NOT_FOUND" | "TERMINAL" | "LEASE_HELD" | "ATTEMPTS_EXHAUSTED";
export type ClaimJobResult =
  | { readonly applied: true; readonly job: JobSummary }
  | { readonly applied: false; readonly reason: ClaimRejection; readonly jobId: string | null };
/** A lost race is a value, never a thrown error. */
export interface JobWriteResult {
  readonly applied: boolean;
}
/**
 * `leaseOwner` is the token the caller claimed with. A write whose token no longer
 * owns the job changes nothing. `null` is reserved for the Recovery_Sweep, which
 * acts on jobs whose lease holder is gone or never existed; it still applies only
 * to a job that is not in a terminal state.
 */
export interface FailJobInput {
  readonly jobId: string;
  readonly leaseOwner: string | null;
  readonly failureCode: FailureCode;
  readonly errorCode: StageErrorCode;
  readonly now: Date;
}
export interface RequeueJobInput {
  readonly jobId: string;
  readonly leaseOwner: string;
  /** pgmq message whose visibility timeout is moved; no second message is sent. */
  readonly messageId: string;
  readonly delaySeconds: number;
  /** Set when the requeue follows a failed attempt; cleared by a `continue`. */
  readonly errorCode: StageErrorCode | null;
  readonly now: Date;
}
/**
 * Scans and atomic, lease-conditional writes. Each write mirrors one planned SQL
 * function (`claim_stage_job`, `complete_stage_job`, `fail_stage_job`,
 * `cancel_stage_job`, `requeue_stage_job`) and is a single conditional statement, so
 * no caller can bypass its concurrency guarantees. The scans serve the
 * Recovery_Sweep; each returns at most `limit` rows.
 */
export interface JobRepository {
  findById(jobId: string): Promise<JobSummary | null>;
  findBySessionAndStage(sessionId: string, stage: ResearchStage): Promise<JobSummary | null>;
  listRunningWithExpiredLease(limit: number, now: Date): Promise<readonly JobSummary[]>;
  /** Completed jobs whose session has not advanced past the job's stage. */
  listCompletedAheadOfSession(limit: number): Promise<readonly JobSummary[]>;
  /** Active sessions that have no job for their current stage. */
  listActiveSessionsMissingCurrentStageJob(limit: number): Promise<readonly SessionStageRequest[]>;
  /** Active sessions not updated since `staleBefore`. Returns session ids. */
  listStalledActiveSessions(staleBefore: Date, limit: number): Promise<readonly string[]>;
  /** Non-terminal jobs whose session is completed or failed. */
  listOrphanedJobsOfTerminalSessions(limit: number): Promise<readonly JobSummary[]>;
  /** `queued`, or `running` with an expired lease, to `running`; increments `attempts`. */
  claimJob(input: ClaimJobInput): Promise<ClaimJobResult>;
  /** `running` and owned by `leaseOwner` to `completed`. */
  completeJob(jobId: string, leaseOwner: string, now: Date): Promise<JobWriteResult>;
  /** Non-terminal (and owned by `leaseOwner` when given) to `failed`. */
  failJob(input: FailJobInput): Promise<JobWriteResult>;
  /** Non-terminal (and owned by `leaseOwner` when given) to `cancelled`. */
  cancelJob(jobId: string, leaseOwner: string | null, now: Date): Promise<JobWriteResult>;
  /** `running` and owned by `leaseOwner` to `queued`, clearing the lease; attempts are kept. */
  requeueJob(input: RequeueJobInput): Promise<JobWriteResult>;
}
