import { beforeEach, describe, expect, it } from "vitest";
import type { JobRepository, JobSummary } from "../../application/ports/job-repository.ts";

const unknownId = "00000000-0000-4000-8000-000000000000";
const now = new Date("2025-01-01T00:00:00.000Z");

export interface JobRepositoryContractOptions {
  /**
   * Inserts a job (and whatever it references) directly into the implementation's
   * store. When supplied, the suite also pins the behavior of the write operations.
   */
  readonly seedJob?: (repository: JobRepository, job: JobSummary) => void | Promise<void>;
}
const jobId = "00000000-0000-4000-8000-0000000000a1";
const sessionId = "00000000-0000-4000-8000-0000000000b1";
const ownerA = "worker-a";
const ownerB = "worker-b";
const seedable = (overrides: Partial<JobSummary> = {}): JobSummary => ({
  id: jobId,
  researchSessionId: sessionId,
  stage: "audience_research",
  messageId: "1",
  state: "queued",
  attempts: 0,
  maxAttempts: 3,
  leaseOwner: null,
  leaseExpiresAt: null,
  finishedAt: null,
  failureCode: null,
  ...overrides,
});
const claimInput = (overrides: Partial<Parameters<JobRepository["claimJob"]>[0]> = {}) => ({
  sessionId,
  stage: "audience_research" as const,
  leaseOwner: ownerA,
  leaseSeconds: 60,
  maxAttempts: 3,
  now,
  ...overrides,
});
/**
 * Behavior every JobRepository implementation must satisfy (Requirement 4.6).
 *
 * Without `seedJob` the suite pins read, scan, and absence behavior on a fresh store.
 * With it, the suite also pins each lease-conditional write.
 */
export function runJobRepositoryContractSuite(
  createImplementation: () => JobRepository | Promise<JobRepository>,
  options: JobRepositoryContractOptions = {},
): void {
  describe("JobRepository contract", () => {
    let repository: JobRepository;

    beforeEach(async () => {
      repository = await createImplementation();
    });

    it("returns null for an unknown job id", async () => {
      expect(await repository.findById(unknownId)).toBeNull();
    });

    it("returns null when a session has no job for the stage", async () => {
      expect(await repository.findBySessionAndStage(unknownId, "audience_research")).toBeNull();
    });

    it("returns no running jobs with an expired lease on an empty store", async () => {
      expect(await repository.listRunningWithExpiredLease(10, now)).toEqual([]);
    });

    it("returns no completed jobs ahead of their session on an empty store", async () => {
      expect(await repository.listCompletedAheadOfSession(10)).toEqual([]);
    });

    it("returns no active sessions missing their current stage job on an empty store", async () => {
      expect(await repository.listActiveSessionsMissingCurrentStageJob(10)).toEqual([]);
    });

    it("returns no stalled active sessions on an empty store", async () => {
      expect(await repository.listStalledActiveSessions(now, 10)).toEqual([]);
    });

    it("returns no orphaned jobs of terminal sessions on an empty store", async () => {
      expect(await repository.listOrphanedJobsOfTerminalSessions(10)).toEqual([]);
    });

    it("returns at most the requested number of rows", async () => {
      expect(await repository.listRunningWithExpiredLease(1, now)).toHaveLength(0);
      expect((await repository.listStalledActiveSessions(now, 1)).length).toBeLessThanOrEqual(1);
    });
    it("claims nothing and fails nothing for an unknown job", async () => {
      expect(await repository.claimJob(claimInput({ sessionId: unknownId }))).toEqual({
        applied: false,
        reason: "NOT_FOUND",
        jobId: null,
      });
      expect(await repository.completeJob(unknownId, ownerA, now)).toEqual({ applied: false });
      expect(await repository.cancelJob(unknownId, null, now)).toEqual({ applied: false });
      expect(
        await repository.failJob({
          jobId: unknownId,
          leaseOwner: null,
          failureCode: "timeout",
          errorCode: "STAGE_TIMEOUT",
          now,
        }),
      ).toEqual({ applied: false });
      expect(
        await repository.requeueJob({
          jobId: unknownId,
          leaseOwner: ownerA,
          messageId: "1",
          delaySeconds: 0,
          errorCode: null,
          now,
        }),
      ).toEqual({ applied: false });
    });
    const { seedJob } = options;
    if (seedJob === undefined) return;
    const seed = (overrides?: Partial<JobSummary>) => seedJob(repository, seedable(overrides));
    const requeue = (leaseOwner: string) =>
      repository.requeueJob({
        jobId,
        leaseOwner,
        messageId: "1",
        delaySeconds: 5,
        errorCode: "STAGE_TIMEOUT",
        now,
      });
    describe("writes", () => {
      it("claims a queued job once and holds the lease against a second claimant", async () => {
        await seed();
        const first = await repository.claimJob(claimInput());
        expect(first.applied).toBe(true);
        if (first.applied) {
          expect(first.job).toMatchObject({ state: "running", attempts: 1, leaseOwner: ownerA });
          expect(first.job.leaseExpiresAt).toEqual(new Date(now.getTime() + 60_000));
        }
        expect(await repository.claimJob(claimInput({ leaseOwner: ownerB }))).toEqual({
          applied: false,
          reason: "LEASE_HELD",
          jobId,
        });
        expect((await repository.findById(jobId))?.leaseOwner).toBe(ownerA);
      });
      it("takes over a running job once its lease expired and counts the attempt", async () => {
        await seed();
        await repository.claimJob(claimInput());
        const later = new Date(now.getTime() + 61_000);
        const takeover = await repository.claimJob(claimInput({ leaseOwner: ownerB, now: later }));
        expect(takeover.applied).toBe(true);
        expect(await repository.findById(jobId)).toMatchObject({ attempts: 2, leaseOwner: ownerB });
      });
      it("refuses a claim that would exceed max attempts and one on a terminal job", async () => {
        await seed({ attempts: 3 });
        expect(await repository.claimJob(claimInput())).toMatchObject({
          applied: false,
          reason: "ATTEMPTS_EXHAUSTED",
        });
        await repository.cancelJob(jobId, null, now);
        expect(await repository.claimJob(claimInput())).toMatchObject({
          applied: false,
          reason: "TERMINAL",
        });
      });
      it("completes a job only for the lease owner and only once", async () => {
        await seed();
        await repository.claimJob(claimInput());
        expect(await repository.completeJob(jobId, ownerB, now)).toEqual({ applied: false });
        expect(await repository.completeJob(jobId, ownerA, now)).toEqual({ applied: true });
        expect(await repository.completeJob(jobId, ownerA, now)).toEqual({ applied: false });
        expect(await repository.findById(jobId)).toMatchObject({
          state: "completed",
          leaseOwner: null,
          finishedAt: now,
        });
      });
      it("fails a job with a failure code, for the owner or the sweep, never twice", async () => {
        await seed();
        await repository.claimJob(claimInput());
        const input = { jobId, failureCode: "timeout", errorCode: "STAGE_TIMEOUT", now } as const;
        expect(await repository.failJob({ ...input, leaseOwner: ownerB })).toEqual({
          applied: false,
        });
        expect(await repository.failJob({ ...input, leaseOwner: null })).toEqual({ applied: true });
        expect(await repository.failJob({ ...input, leaseOwner: null })).toEqual({
          applied: false,
        });
        expect(await repository.findById(jobId)).toMatchObject({
          state: "failed",
          failureCode: "timeout",
          errorCode: "STAGE_TIMEOUT",
        });
      });
      it("cancels a queued job without a lease and leaves a completed job alone", async () => {
        await seed();
        expect(await repository.cancelJob(jobId, ownerA, now)).toEqual({ applied: false });
        expect(await repository.cancelJob(jobId, null, now)).toEqual({ applied: true });
        expect((await repository.findById(jobId))?.state).toBe("cancelled");
        expect(await repository.cancelJob(jobId, null, now)).toEqual({ applied: false });
      });
      it("requeues a running job for its owner, clears the lease, and keeps attempts", async () => {
        await seed();
        await repository.claimJob(claimInput());
        expect(await requeue(ownerB)).toEqual({ applied: false });
        expect(await requeue(ownerA)).toEqual({ applied: true });
        expect(await requeue(ownerA)).toEqual({ applied: false });
        expect(await repository.findById(jobId)).toMatchObject({
          state: "queued",
          attempts: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        });
        const reclaimed = await repository.claimJob(claimInput({ leaseOwner: ownerB }));
        expect(reclaimed.applied && reclaimed.job.attempts).toBe(2);
      });
    });
  });
}
