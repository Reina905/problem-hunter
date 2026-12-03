import { FailureCodeSchema } from "@problem-hunter/contracts";
import { z } from "zod";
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
import type { StageErrorCode } from "../application/retry-policy.ts";
import { JOB_STATES } from "../domain/job-lifecycle.ts";
import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const STAGE_ERROR_CODES: ReadonlySet<string> = new Set<StageErrorCode>([
  "STAGE_PROVIDER_ERROR",
  "STAGE_LIMIT_EXCEEDED",
  "STAGE_TIMEOUT",
  "STAGE_INVALID_OUTPUT",
  "STAGE_INTERNAL_ERROR",
]);

const StageSchema = z.enum(RESEARCH_STAGES as unknown as [ResearchStage, ...ResearchStage[]]);

const JobRowSchema = z.object({
  id: z.string(),
  researchSessionId: z.string(),
  stage: StageSchema,
  state: z.enum(JOB_STATES),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  leaseOwner: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  failureCode: FailureCodeSchema.nullable(),
  messageId: z.string().regex(/^\d+$/).nullable(),
  lastError: z.string().nullable(),
});

const ClaimRowSchema = z.object({
  applied: z.boolean(),
  job_id: z.string().nullable(),
  session_status: z.string().nullable(),
  reason: z.enum(["NOT_FOUND", "TERMINAL", "LEASE_HELD", "ATTEMPTS_EXHAUSTED"]).nullable(),
});

const MissingStageRowSchema = z.object({
  sessionId: z.string(),
  stage: z.union([z.literal("pending"), StageSchema]),
});

/** Parses a job row. Issues are dropped on purpose: they could echo row contents. */
function parseJob(operation: string, value: unknown): JobSummary {
  const parsed = JobRowSchema.safeParse(value);
  if (!parsed.success) throw new DatabaseError(operation, null);
  const row = parsed.data;
  const errorCode =
    row.lastError !== null && STAGE_ERROR_CODES.has(row.lastError)
      ? (row.lastError as StageErrorCode)
      : null;
  return {
    id: row.id,
    researchSessionId: row.researchSessionId,
    stage: row.stage,
    messageId: row.messageId,
    state: row.state,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt === null ? null : new Date(row.leaseExpiresAt),
    finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt),
    failureCode: row.failureCode,
    errorCode,
  };
}

function parseNullableJob(operation: string, value: unknown): JobSummary | null {
  return value === null || value === undefined ? null : parseJob(operation, value);
}

function parseList<T>(operation: string, value: unknown, parseItem: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new DatabaseError(operation, null);
  return value.map(parseItem);
}

function parseApplied(operation: string, value: unknown): JobWriteResult {
  if (typeof value !== "boolean") throw new DatabaseError(operation, null);
  return { applied: value };
}

/** Clamps to the Postgres integer range so `limit` sentinels fit. */
function toInt(value: number): number {
  return Math.min(Math.max(Math.trunc(value), 0), 2_147_483_647);
}

/**
 * JobRepository over the SQL functions of the queue and job-scan migrations. Every
 * write is one lease-conditional database function; lost races are `applied: false`.
 * The database clock is authoritative for lease times, so `now` is not sent to writes.
 */
export class SupabaseJobRepository implements JobRepository {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async findById(jobId: string): Promise<JobSummary | null> {
    const data = await callRpc(this.#client, "find_stage_job_by_id", { p_job_id: jobId });
    return parseNullableJob("find_stage_job_by_id", data);
  }

  async findBySessionAndStage(sessionId: string, stage: ResearchStage): Promise<JobSummary | null> {
    const data = await callRpc(this.#client, "find_stage_job_by_session_stage", {
      p_session_id: sessionId,
      p_stage: stage,
    });
    return parseNullableJob("find_stage_job_by_session_stage", data);
  }

  async listRunningWithExpiredLease(limit: number, now: Date): Promise<readonly JobSummary[]> {
    const name = "list_stage_jobs_with_expired_lease";
    const data = await callRpc(this.#client, name, {
      p_limit: toInt(limit),
      p_now: now.toISOString(),
    });
    return parseList(name, data, (item) => parseJob(name, item));
  }

  async listCompletedAheadOfSession(limit: number): Promise<readonly JobSummary[]> {
    const name = "list_completed_jobs_ahead_of_session";
    const data = await callRpc(this.#client, name, { p_limit: toInt(limit) });
    return parseList(name, data, (item) => parseJob(name, item));
  }

  async listActiveSessionsMissingCurrentStageJob(
    limit: number,
  ): Promise<readonly SessionStageRequest[]> {
    const name = "list_active_sessions_missing_stage_job";
    const data = await callRpc(this.#client, name, { p_limit: toInt(limit) });
    return parseList(name, data, (item) => {
      const parsed = MissingStageRowSchema.safeParse(item);
      if (!parsed.success) throw new DatabaseError(name, null);
      return parsed.data;
    });
  }

  async listStalledActiveSessions(staleBefore: Date, limit: number): Promise<readonly string[]> {
    const name = "list_stalled_active_sessions";
    const data = await callRpc(this.#client, name, {
      p_stale_before: staleBefore.toISOString(),
      p_limit: toInt(limit),
    });
    return parseList(name, data, (item) => {
      if (typeof item !== "string") throw new DatabaseError(name, null);
      return item;
    });
  }

  async listOrphanedJobsOfTerminalSessions(limit: number): Promise<readonly JobSummary[]> {
    const name = "list_orphaned_jobs_of_terminal_sessions";
    const data = await callRpc(this.#client, name, { p_limit: toInt(limit) });
    return parseList(name, data, (item) => parseJob(name, item));
  }

  async claimJob(input: ClaimJobInput): Promise<ClaimJobResult> {
    const name = "claim_stage_job";
    const data = await callRpc(this.#client, name, {
      p_session_id: input.sessionId,
      p_stage: input.stage,
      p_lease_owner: input.leaseOwner,
      p_lease_seconds: toInt(input.leaseSeconds),
      p_max_attempts: toInt(input.maxAttempts),
    });
    const rows = parseList(name, data, (item) => {
      const parsed = ClaimRowSchema.safeParse(item);
      if (!parsed.success) throw new DatabaseError(name, null);
      return parsed.data;
    });
    const row = rows[0];
    if (rows.length !== 1 || row === undefined) throw new DatabaseError(name, null);
    if (!row.applied) {
      if (row.reason === null) throw new DatabaseError(name, null);
      return { applied: false, reason: row.reason, jobId: row.job_id };
    }
    if (row.job_id === null) throw new DatabaseError(name, null);
    const job = await this.findById(row.job_id);
    if (job === null) throw new DatabaseError(name, null);
    // The claim was applied, so a different lease holder now means a takeover raced the read-back.
    if (job.leaseOwner !== input.leaseOwner) {
      return { applied: false, reason: "LEASE_HELD", jobId: job.id };
    }
    return { applied: true, job };
  }

  async completeJob(jobId: string, leaseOwner: string, _now: Date): Promise<JobWriteResult> {
    const name = "complete_stage_job";
    const data = await callRpc(this.#client, name, {
      p_job_id: jobId,
      p_lease_owner: leaseOwner,
    });
    return parseApplied(name, data);
  }

  async failJob(input: FailJobInput): Promise<JobWriteResult> {
    const name = "fail_stage_job";
    const data = await callRpc(this.#client, name, {
      p_job_id: input.jobId,
      p_lease_owner: input.leaseOwner,
      p_failure_code: input.failureCode,
      p_error_code: input.errorCode,
    });
    return parseApplied(name, data);
  }

  async cancelJob(jobId: string, leaseOwner: string | null, _now: Date): Promise<JobWriteResult> {
    const name = "cancel_stage_job";
    const data = await callRpc(this.#client, name, {
      p_job_id: jobId,
      p_lease_owner: leaseOwner,
    });
    return parseApplied(name, data);
  }

  async requeueJob(input: RequeueJobInput): Promise<JobWriteResult> {
    const name = "requeue_stage_job";
    if (!/^\d+$/.test(input.messageId)) throw new DatabaseError(name, null);
    const data = await callRpc(this.#client, name, {
      p_job_id: input.jobId,
      p_lease_owner: input.leaseOwner,
      p_message_id: input.messageId,
      p_delay_seconds: toInt(Math.ceil(input.delaySeconds)),
      p_error_code: input.errorCode,
    });
    return parseApplied(name, data);
  }
}

export function makeSupabaseJobRepository(client: RpcClient): SupabaseJobRepository {
  return new SupabaseJobRepository(client);
}
