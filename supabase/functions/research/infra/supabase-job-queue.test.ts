import { describe, expect, it } from "vitest";
import { QueueStageScheduler } from "./queue-stage-scheduler.ts";
import { DatabaseError, type RpcClient } from "./supabase-client.ts";
import { SupabaseJobRepository } from "./supabase-job-repository.ts";
import { SupabaseStageQueueGateway } from "./supabase-stage-queue-gateway.ts";

const SECRET = "postgres://user:hunter2@db.example.com/postgres SELECT * FROM t";
const JOB_ID = "00000000-0000-4000-8000-0000000000a1";
const SESSION_ID = "00000000-0000-4000-8000-0000000000b1";

interface Call {
  name: string;
  args: Record<string, unknown>;
}

function fakeClient(responses: Record<string, unknown>): { client: RpcClient; calls: Call[] } {
  const calls: Call[] = [];
  const client: RpcClient = {
    rpc: (name, args) => {
      calls.push({ name, args });
      return Promise.resolve({ data: responses[name] ?? null, error: null });
    },
  };
  return { client, calls };
}

const failingClient: RpcClient = {
  rpc: () => Promise.resolve({ data: null, error: { code: "57014", message: SECRET } as never }),
};
const throwingClient: RpcClient = { rpc: () => Promise.reject(new Error(SECRET)) };

const jobRow = (overrides: Record<string, unknown> = {}) => ({
  id: JOB_ID,
  researchSessionId: SESSION_ID,
  stage: "audience_research",
  state: "running",
  attempts: 1,
  maxAttempts: 3,
  leaseOwner: "worker-a",
  leaseExpiresAt: "2025-01-01T00:01:00.000Z",
  finishedAt: null,
  failureCode: null,
  messageId: "42",
  lastError: "STAGE_TIMEOUT",
  ...overrides,
});

const claimInput = {
  sessionId: SESSION_ID,
  stage: "audience_research" as const,
  leaseOwner: "worker-a",
  leaseSeconds: 60,
  maxAttempts: 3,
  now: new Date("2025-01-01T00:00:00.000Z"),
};

describe("SupabaseJobRepository", () => {
  it("parses a job row into a JobSummary", async () => {
    const { client } = fakeClient({ find_stage_job_by_id: jobRow() });
    const job = await new SupabaseJobRepository(client).findById(JOB_ID);
    expect(job).toMatchObject({
      id: JOB_ID,
      messageId: "42",
      state: "running",
      errorCode: "STAGE_TIMEOUT",
      leaseExpiresAt: new Date("2025-01-01T00:01:00.000Z"),
    });
  });

  it("returns null for an absent job and drops an unknown error code", async () => {
    const { client } = fakeClient({});
    expect(await new SupabaseJobRepository(client).findById(JOB_ID)).toBeNull();
    const other = fakeClient({ find_stage_job_by_id: jobRow({ lastError: "raw sql text" }) });
    const job = await new SupabaseJobRepository(other.client).findById(JOB_ID);
    expect(job?.errorCode).toBeNull();
  });

  it("rejects a malformed row without echoing its contents", async () => {
    const { client } = fakeClient({ find_stage_job_by_id: { id: SECRET } });
    const error = await new SupabaseJobRepository(client).findById(JOB_ID).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("maps scans and sends bounded parameters", async () => {
    const { client, calls } = fakeClient({
      list_stage_jobs_with_expired_lease: [jobRow()],
      list_active_sessions_missing_stage_job: [
        { sessionId: SESSION_ID, stage: "pending" },
        { sessionId: SESSION_ID, stage: "pain_discovery" },
      ],
      list_stalled_active_sessions: [SESSION_ID],
    });
    const repository = new SupabaseJobRepository(client);
    const now = new Date("2025-01-01T00:00:00.000Z");
    expect(await repository.listRunningWithExpiredLease(5, now)).toHaveLength(1);
    expect(await repository.listActiveSessionsMissingCurrentStageJob(5)).toHaveLength(2);
    expect(await repository.listStalledActiveSessions(now, Number.MAX_SAFE_INTEGER)).toEqual([
      SESSION_ID,
    ]);
    expect(calls[0]?.args).toEqual({ p_limit: 5, p_now: now.toISOString() });
    expect(calls[2]?.args["p_limit"]).toBe(2_147_483_647);
  });

  it("returns the claimed job after a read-back", async () => {
    const { client, calls } = fakeClient({
      claim_stage_job: [
        { applied: true, job_id: JOB_ID, session_status: "audience_research", reason: null },
      ],
      find_stage_job_by_id: jobRow(),
    });
    const result = await new SupabaseJobRepository(client).claimJob(claimInput);
    expect(result.applied).toBe(true);
    expect(calls[0]).toEqual({
      name: "claim_stage_job",
      args: {
        p_session_id: SESSION_ID,
        p_stage: "audience_research",
        p_lease_owner: "worker-a",
        p_lease_seconds: 60,
        p_max_attempts: 3,
      },
    });
  });

  it("reports a rejected claim as a value", async () => {
    const { client } = fakeClient({
      claim_stage_job: [
        { applied: false, job_id: JOB_ID, session_status: null, reason: "LEASE_HELD" },
      ],
    });
    expect(await new SupabaseJobRepository(client).claimJob(claimInput)).toEqual({
      applied: false,
      reason: "LEASE_HELD",
      jobId: JOB_ID,
    });
  });

  it("reports LEASE_HELD when another holder took over between claim and read-back", async () => {
    const { client } = fakeClient({
      claim_stage_job: [{ applied: true, job_id: JOB_ID, session_status: "x", reason: null }],
      find_stage_job_by_id: jobRow({ leaseOwner: "worker-b" }),
    });
    const result = await new SupabaseJobRepository(client).claimJob(claimInput);
    expect(result).toEqual({ applied: false, reason: "LEASE_HELD", jobId: JOB_ID });
  });

  it("maps boolean write results to applied flags and passes lease tokens", async () => {
    const { client, calls } = fakeClient({
      complete_stage_job: false,
      fail_stage_job: true,
      cancel_stage_job: true,
      requeue_stage_job: true,
    });
    const repository = new SupabaseJobRepository(client);
    const now = new Date();
    expect(await repository.completeJob(JOB_ID, "worker-a", now)).toEqual({ applied: false });
    expect(
      await repository.failJob({
        jobId: JOB_ID,
        leaseOwner: null,
        failureCode: "timeout",
        errorCode: "STAGE_TIMEOUT",
        now,
      }),
    ).toEqual({ applied: true });
    expect(await repository.cancelJob(JOB_ID, null, now)).toEqual({ applied: true });
    expect(
      await repository.requeueJob({
        jobId: JOB_ID,
        leaseOwner: "worker-a",
        messageId: "42",
        delaySeconds: 1.2,
        errorCode: null,
        now,
      }),
    ).toEqual({ applied: true });
    expect(calls[1]?.args["p_lease_owner"]).toBeNull();
    expect(calls[3]?.args).toMatchObject({ p_message_id: "42", p_delay_seconds: 2 });
  });

  it("rejects a non-numeric message id before calling the database", async () => {
    const { client, calls } = fakeClient({});
    const error = await new SupabaseJobRepository(client)
      .requeueJob({
        jobId: JOB_ID,
        leaseOwner: "a",
        messageId: "1; DROP TABLE x",
        delaySeconds: 1,
        errorCode: null,
        now: new Date(),
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect(calls).toHaveLength(0);
  });

  it("normalizes database failures without leaking driver text", async () => {
    for (const client of [failingClient, throwingClient]) {
      const error = await new SupabaseJobRepository(client)
        .completeJob(JOB_ID, "a", new Date())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DatabaseError);
      expect((error as Error).message).not.toContain("hunter2");
      expect((error as Error).message).not.toContain("SELECT");
    }
  });
});

describe("QueueStageScheduler", () => {
  it("requests a stage with the schema version and attempt bound", async () => {
    const { client, calls } = fakeClient({
      request_stage: [{ applied: true, job_id: JOB_ID, message_id: 7 }],
    });
    const result = await new QueueStageScheduler(client, 3).requestStage(
      SESSION_ID,
      "audience_research",
    );
    expect(result).toEqual({ ok: true });
    expect(calls[0]).toEqual({
      name: "request_stage",
      args: {
        p_session_id: SESSION_ID,
        p_stage: "audience_research",
        p_schema_version: 1,
        p_max_attempts: 3,
      },
    });
  });

  it("is idempotent when the job already exists", async () => {
    const { client } = fakeClient({
      request_stage: [{ applied: false, job_id: JOB_ID, message_id: null }],
    });
    expect(
      await new QueueStageScheduler(client, 3).requestStage(SESSION_ID, "pain_discovery"),
    ).toEqual({ ok: true });
  });

  it("fails without creating anything when the session is missing", async () => {
    const { client } = fakeClient({
      request_stage: [{ applied: false, job_id: null, message_id: null }],
    });
    const result = await new QueueStageScheduler(client, 3).requestStage(
      SESSION_ID,
      "pain_discovery",
    );
    expect(result.ok).toBe(false);
  });

  it("returns ok:false and never throws on database or transport failure", async () => {
    for (const client of [failingClient, throwingClient]) {
      const result = await new QueueStageScheduler(client, 3).requestStage(
        SESSION_ID,
        "evidence_audit",
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.cause).toBeInstanceOf(DatabaseError);
        expect((result.cause as Error).message).not.toContain("hunter2");
      }
    }
  });

  it("treats a malformed response as a failure", async () => {
    const { client } = fakeClient({ request_stage: "nope" });
    const result = await new QueueStageScheduler(client, 3).requestStage(
      SESSION_ID,
      "pain_discovery",
    );
    expect(result.ok).toBe(false);
  });
});

describe("SupabaseStageQueueGateway", () => {
  it("reads messages and carries ids as strings", async () => {
    const { client, calls } = fakeClient({
      read_stage_messages: [{ message_id: 9, read_count: 2, raw_message: { stage: "x" } }],
    });
    const messages = await new SupabaseStageQueueGateway(client).readMessages(5, 30);
    expect(messages).toEqual([{ messageId: "9", readCount: 2, raw: { stage: "x" } }]);
    expect(calls[0]?.args).toEqual({ p_qty: 5, p_vt_seconds: 30 });
  });

  it("archives and delays by id", async () => {
    const { client, calls } = fakeClient({});
    const gateway = new SupabaseStageQueueGateway(client);
    await gateway.archiveMessage("9");
    await gateway.delayMessage("9", 4.1);
    expect(calls).toEqual([
      { name: "archive_stage_message", args: { p_message_id: "9" } },
      { name: "delay_stage_message", args: { p_message_id: "9", p_delay_seconds: 5 } },
    ]);
  });

  it("rejects a bad id and malformed rows with normalized errors", async () => {
    const { client } = fakeClient({ read_stage_messages: [{ message_id: SECRET }] });
    const gateway = new SupabaseStageQueueGateway(client);
    const bad = await gateway.archiveMessage("1 OR 1=1").catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(DatabaseError);
    const malformed = await gateway.readMessages(1, 1).catch((e: unknown) => e);
    expect(malformed).toBeInstanceOf(DatabaseError);
    expect((malformed as Error).message).not.toContain("hunter2");
  });

  it("normalizes database failures", async () => {
    const error = await new SupabaseStageQueueGateway(failingClient)
      .readMessages(1, 1)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });
});
