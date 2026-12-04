import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  AnonymousSessionRecord,
  AnonymousSessionRepository,
} from "../../functions/research/application/ports/anonymous-session-repository.ts";
import type {
  ClaimJobInput,
  JobRepository,
  JobSummary,
} from "../../functions/research/application/ports/job-repository.ts";
import type {
  ConditionalResult,
  ResearchSessionRepository,
} from "../../functions/research/application/ports/research-session-repository.ts";
import { makeProgressReporter } from "../../functions/research/application/progress-reporter.ts";
import type { Owner } from "../../functions/research/domain/owner.ts";
import type { ResearchSession } from "../../functions/research/domain/research-session.ts";
import { SupabaseAnonymousSessionRepository } from "../../functions/research/infra/supabase-anonymous-session-repository.ts";
import { SupabaseCacheProvider } from "../../functions/research/infra/supabase-cache-provider.ts";
import { SupabaseJobRepository } from "../../functions/research/infra/supabase-job-repository.ts";
import {
  makeSupabaseProgressPublisher,
  makeSupabaseProgressStateReader,
} from "../../functions/research/infra/supabase-progress-adapters.ts";
import { SupabaseResearchPool } from "../../functions/research/infra/supabase-research-pool.ts";
import { SupabaseResearchSessionRepository } from "../../functions/research/infra/supabase-research-session-repository.ts";
import { SupabaseStageQueueGateway } from "../../functions/research/infra/supabase-stage-queue-gateway.ts";
import { systemClock } from "../../functions/research/infra/system-clock.ts";
import { runAnonymousSessionRepositoryContractSuite } from "../../functions/research/testing/contracts/anonymous-session-repository.contract.ts";
import { runCacheProviderContractSuite } from "../../functions/research/testing/contracts/cache-provider.contract.ts";
import { runJobRepositoryContractSuite } from "../../functions/research/testing/contracts/job-repository.contract.ts";
import { runProgressReporterContractSuite } from "../../functions/research/testing/contracts/progress-reporter.contract.ts";
import { runResearchPoolContractSuite } from "../../functions/research/testing/contracts/research-pool.contract.ts";
import { runResearchSessionRepositoryContractSuite } from "../../functions/research/testing/contracts/research-session-repository.contract.ts";
import { runStageQueueGatewayContractSuite } from "../../functions/research/testing/contracts/stage-queue-gateway.contract.ts";
import { provisionTestDatabase, type TestDatabase } from "./helpers.ts";
import { PgRpcClient } from "./pg-rpc-client.ts";

/**
 * Task 12.5: the Port contract suites, unchanged, run against the Supabase
 * implementations. The suites use readable ids such as "s1" or "user-alice" and
 * fixed clock values; the database needs UUIDs, existing owner rows, and keeps
 * its own clock. The wrappers below adapt only that, so every assertion in the
 * suites still runs against real database behavior.
 */

let db: TestDatabase;
let rpc: PgRpcClient;
/** Superuser pool for seeding and time shifting; a pool because suites seed concurrently. */
let admin: pg.Pool;

beforeAll(async () => {
  db = await provisionTestDatabase();
  rpc = new PgRpcClient(db.url);
  admin = new pg.Pool({ connectionString: db.url, max: 4 });
});

afterAll(async () => {
  await admin?.end();
  await rpc?.close();
  await db?.drop();
});

/** Empties every table a suite writes to, and the queue, so each test starts fresh. */
async function resetDatabase(): Promise<void> {
  await admin.query(
    `TRUNCATE public.research_sessions, public.anonymous_sessions, auth.users,
              public.search_cache, public.extraction_cache, public.ai_analysis_cache,
              public.cache_locks, public.cache_metrics CASCADE`,
  );
  await admin.query(`SELECT pgmq.purge_queue('research_stages')`);
}

// ---------------------------------------------------------------------------
// Id mapping and owner seeding
// ---------------------------------------------------------------------------

/** Maps readable suite ids to stable UUIDs and back. */
class IdMap {
  readonly #forward = new Map<string, string>();
  readonly #backward = new Map<string, string>();

  toUuid(label: string): string {
    const known = this.#forward.get(label);
    if (known !== undefined) return known;
    const h = createHash("sha1").update(label).digest("hex");
    const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
    this.#forward.set(label, uuid);
    this.#backward.set(uuid, label);
    return uuid;
  }

  toLabel(uuid: string): string {
    return this.#backward.get(uuid) ?? uuid;
  }
}

async function seedUser(id: string): Promise<void> {
  await admin.query(`INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT DO NOTHING`, [id]);
}

async function seedAnonymousSession(id: string): Promise<void> {
  await admin.query(
    `INSERT INTO public.anonymous_sessions (id, credential_hash, expires_at)
     VALUES ($1, $2, now() + interval '1 day') ON CONFLICT DO NOTHING`,
    [id, `seed-hash-${id}`],
  );
}

// ---------------------------------------------------------------------------
// Spec 02 suites: ResearchSessionRepository and AnonymousSessionRepository
// ---------------------------------------------------------------------------

/** Translates ids and owners in both directions and seeds the owner rows a session references. */
function wrapSessionRepository(
  inner: ResearchSessionRepository,
  ids: IdMap,
): ResearchSessionRepository {
  const mapOwner = (owner: Owner): Owner =>
    owner.kind === "user"
      ? { kind: "user", userId: ids.toUuid(owner.userId) }
      : { kind: "anonymous", anonymousSessionId: ids.toUuid(owner.anonymousSessionId) };
  const unmapOwner = (owner: Owner): Owner =>
    owner.kind === "user"
      ? { kind: "user", userId: ids.toLabel(owner.userId) }
      : { kind: "anonymous", anonymousSessionId: ids.toLabel(owner.anonymousSessionId) };
  // The database stamps `updated_at` with its own clock; the suite passes an explicit `now`.
  const contractUpdatedAt = new Map<string, Date>();
  const unmap = (session: ResearchSession | null): ResearchSession | null =>
    session === null
      ? null
      : {
          ...session,
          id: ids.toLabel(session.id),
          owner: unmapOwner(session.owner),
          updatedAt: contractUpdatedAt.get(session.id) ?? session.updatedAt,
        };
  const unmapResult = (result: ConditionalResult, now: Date): ConditionalResult => {
    if (result.applied) contractUpdatedAt.set(result.session.id, now);
    return result.applied
      ? { applied: true, session: unmap(result.session) as ResearchSession }
      : { applied: false, session: unmap(result.session) };
  };
  const ensureOwner = async (owner: Owner): Promise<Owner> => {
    const mapped = mapOwner(owner);
    if (mapped.kind === "user") await seedUser(mapped.userId);
    else await seedAnonymousSession(mapped.anonymousSessionId);
    return mapped;
  };
  return {
    async insertIfUnderActiveCap(session, maxActiveForOwner) {
      const owner = await ensureOwner(session.owner);
      return inner.insertIfUnderActiveCap(
        { ...session, id: ids.toUuid(session.id), owner },
        maxActiveForOwner,
      );
    },
    async findById(id) {
      return unmap(await inner.findById(ids.toUuid(id)));
    },
    async countActiveForOwner(owner) {
      return inner.countActiveForOwner(await ensureOwner(owner));
    },
    async conditionalUpdateStatus(id, expectedStatus, next, now) {
      return unmapResult(
        await inner.conditionalUpdateStatus(ids.toUuid(id), expectedStatus, next, now),
        now,
      );
    },
    async conditionalChangeOwner(id, expectedOwner, nextOwner, now) {
      const expected = await ensureOwner(expectedOwner);
      const next = await ensureOwner(nextOwner);
      return unmapResult(
        await inner.conditionalChangeOwner(ids.toUuid(id), expected, next, now),
        now,
      );
    },
    async setSaved(id, isSaved, now) {
      const session = await inner.setSaved(ids.toUuid(id), isSaved, now);
      if (session !== null) contractUpdatedAt.set(session.id, now);
      return unmap(session);
    },
    async deleteTerminalForUser(id, userId) {
      return inner.deleteTerminalForUser(ids.toUuid(id), ids.toUuid(userId));
    },
  };
}

runResearchSessionRepositoryContractSuite(async () => {
  await resetDatabase();
  return wrapSessionRepository(new SupabaseResearchSessionRepository(rpc), new IdMap());
});

runAnonymousSessionRepositoryContractSuite(async () => {
  await resetDatabase();
  const inner: AnonymousSessionRepository = new SupabaseAnonymousSessionRepository(rpc);
  const ids = new IdMap();
  const unmap = (record: AnonymousSessionRecord | null): AnonymousSessionRecord | null =>
    record === null ? null : { ...record, id: ids.toLabel(record.id) };
  return {
    create: (record) => inner.create({ ...record, id: ids.toUuid(record.id) }),
    findByCredentialHash: async (hash) => unmap(await inner.findByCredentialHash(hash)),
  };
});

// ---------------------------------------------------------------------------
// JobRepository
// ---------------------------------------------------------------------------

/**
 * The database clock decides lease times; the contract drives the Port with an
 * explicit `now`. This adapter keeps the contract's view of time: lease expiry and
 * finish times are reported relative to the `now` the caller passed, and a lease the
 * caller considers expired is expired in the database before the next claim.
 */
class ContractTimeJobRepository implements JobRepository {
  readonly #inner: SupabaseJobRepository;
  readonly #leaseExpiry = new Map<string, Date>();
  readonly #finishedAt = new Map<string, Date>();

  constructor(inner: SupabaseJobRepository) {
    this.#inner = inner;
  }

  #view(job: JobSummary | null): JobSummary | null {
    if (job === null) return null;
    const leaseExpiresAt =
      job.leaseExpiresAt === null ? null : (this.#leaseExpiry.get(job.id) ?? job.leaseExpiresAt);
    const finishedAt =
      job.finishedAt === null ? null : (this.#finishedAt.get(job.id) ?? job.finishedAt);
    return { ...job, leaseExpiresAt, finishedAt };
  }

  async #expireLeasesBefore(now: Date): Promise<void> {
    for (const [jobId, expiry] of this.#leaseExpiry) {
      if (expiry.getTime() > now.getTime()) continue;
      await admin.query(
        `UPDATE public.research_jobs SET lease_expires_at = now() - interval '1 second'
          WHERE id = $1 AND state = 'running'`,
        [jobId],
      );
      this.#leaseExpiry.delete(jobId);
    }
  }

  async findById(jobId: string) {
    return this.#view(await this.#inner.findById(jobId));
  }
  async findBySessionAndStage(
    sessionId: string,
    stage: Parameters<JobRepository["findBySessionAndStage"]>[1],
  ) {
    return this.#view(await this.#inner.findBySessionAndStage(sessionId, stage));
  }
  listRunningWithExpiredLease(limit: number, now: Date) {
    return this.#inner.listRunningWithExpiredLease(limit, now);
  }
  listCompletedAheadOfSession(limit: number) {
    return this.#inner.listCompletedAheadOfSession(limit);
  }
  listActiveSessionsMissingCurrentStageJob(limit: number) {
    return this.#inner.listActiveSessionsMissingCurrentStageJob(limit);
  }
  listStalledActiveSessions(staleBefore: Date, limit: number) {
    return this.#inner.listStalledActiveSessions(staleBefore, limit);
  }
  listOrphanedJobsOfTerminalSessions(limit: number) {
    return this.#inner.listOrphanedJobsOfTerminalSessions(limit);
  }

  async claimJob(input: ClaimJobInput) {
    await this.#expireLeasesBefore(input.now);
    const result = await this.#inner.claimJob(input);
    if (!result.applied) return result;
    const expiry = new Date(input.now.getTime() + input.leaseSeconds * 1000);
    this.#leaseExpiry.set(result.job.id, expiry);
    return { applied: true as const, job: { ...result.job, leaseExpiresAt: expiry } };
  }
  async completeJob(jobId: string, leaseOwner: string, now: Date) {
    const result = await this.#inner.completeJob(jobId, leaseOwner, now);
    if (result.applied) this.#finishedAt.set(jobId, now);
    return result;
  }
  async failJob(input: Parameters<JobRepository["failJob"]>[0]) {
    const result = await this.#inner.failJob(input);
    if (result.applied) this.#finishedAt.set(input.jobId, input.now);
    return result;
  }
  async cancelJob(jobId: string, leaseOwner: string | null, now: Date) {
    const result = await this.#inner.cancelJob(jobId, leaseOwner, now);
    if (result.applied) this.#finishedAt.set(jobId, now);
    return result;
  }
  async requeueJob(input: Parameters<JobRepository["requeueJob"]>[0]) {
    const result = await this.#inner.requeueJob(input);
    if (result.applied) this.#leaseExpiry.delete(input.jobId);
    return result;
  }
}

/** Inserts the job and the anonymous-owned session it belongs to. */
async function seedJobRow(job: JobSummary): Promise<void> {
  const anonymousId = createHash("sha1").update(job.researchSessionId).digest("hex");
  const anonymousUuid = `${anonymousId.slice(0, 8)}-0000-4000-8000-${anonymousId.slice(8, 20)}`;
  await seedAnonymousSession(anonymousUuid);
  await admin.query(
    `INSERT INTO public.research_sessions (id, anonymous_session_id, audience, region, languages)
     VALUES ($1, $2, 'seed audience', 'seed region', ARRAY['en']) ON CONFLICT DO NOTHING`,
    [job.researchSessionId, anonymousUuid],
  );
  await admin.query(
    `INSERT INTO public.research_jobs
       (id, research_session_id, stage, state, attempts, max_attempts, message_id,
        lease_owner, lease_expires_at, finished_at, failure_code)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      job.id,
      job.researchSessionId,
      job.stage,
      job.state,
      job.attempts,
      job.maxAttempts,
      job.messageId,
      job.leaseOwner,
      job.leaseExpiresAt,
      job.finishedAt,
      job.failureCode,
    ],
  );
}

runJobRepositoryContractSuite(
  async () => {
    await resetDatabase();
    return new ContractTimeJobRepository(new SupabaseJobRepository(rpc));
  },
  { seedJob: (_repository, job) => seedJobRow(job) },
);

// ---------------------------------------------------------------------------
// CacheProvider
// ---------------------------------------------------------------------------

runCacheProviderContractSuite(async () => {
  await resetDatabase();
  return {
    provider: new SupabaseCacheProvider(rpc, { maxEntries: 1000 }),
    // Moves time forward by pulling every stored expiry back by the same amount.
    async advanceSeconds(seconds: number) {
      for (const table of [
        "search_cache",
        "extraction_cache",
        "ai_analysis_cache",
        "cache_locks",
      ]) {
        await admin.query(
          `UPDATE public.${table} SET expires_at = expires_at - make_interval(secs => $1)`,
          [seconds],
        );
      }
    },
  };
});

describe("SupabaseCacheProvider analysis provenance (real data)", () => {
  const scopeA = "00000000-0000-4000-8000-0000000000a1";
  const scopeB = "00000000-0000-4000-8000-0000000000b1";

  it("invalidates only the analyses of the given session scope", async () => {
    await resetDatabase();
    const cache = new SupabaseCacheProvider(rpc, { maxEntries: 1000 });
    const provenance = (scopeId: string) => ({
      scopeId,
      agentType: "pain_hunter",
      model: "m1",
      promptVersion: "p1",
      outputSchemaVersion: "s1",
    });
    await cache.set(
      "ai_analysis",
      "a",
      { model: "m1", value: 1 },
      "ai_analysis",
      600,
      provenance(scopeA),
    );
    await cache.set(
      "ai_analysis",
      "b",
      { model: "m1", value: 2 },
      "ai_analysis",
      600,
      provenance(scopeB),
    );
    await cache.set("search", "s", [1], "general_search", 600);

    const row = await admin.query(
      `SELECT scope_id, prompt_version, output_schema_version, agent_type, model
         FROM public.ai_analysis_cache WHERE cache_key = 'a'`,
    );
    expect(row.rows[0]).toEqual({
      scope_id: scopeA,
      prompt_version: "p1",
      output_schema_version: "s1",
      agent_type: "pain_hunter",
      model: "m1",
    });

    const counts = await cache.invalidate({ mode: "session_analyses", scopeId: scopeA });
    expect(counts).toEqual({ search: 0, extraction: 0, ai_analysis: 1 });
    expect(await cache.get("ai_analysis", "a")).toBeNull();
    expect(await cache.get("ai_analysis", "b")).not.toBeNull();
    expect(await cache.get("search", "s")).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ResearchPool
// ---------------------------------------------------------------------------

runResearchPoolContractSuite(async () => {
  await resetDatabase();
  let counter = 0;
  return {
    pool: new SupabaseResearchPool(rpc),
    async createSession() {
      const { rows } = await admin.query<{ id: string }>(
        `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
         VALUES ($1, now() + interval '1 day') RETURNING id`,
        [`pool-hash-${(counter += 1)}`],
      );
      const anonymousId = rows[0]?.id;
      const session = await admin.query<{ id: string }>(
        `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
         VALUES ($1, 'pool audience', 'pool region', ARRAY['en']) RETURNING id`,
        [anonymousId],
      );
      const id = session.rows[0]?.id;
      if (id === undefined) throw new Error("Seed session was not created");
      return id;
    },
  };
});

// ---------------------------------------------------------------------------
// ProgressReporter
// ---------------------------------------------------------------------------

function makeReporter() {
  const sessions = new SupabaseResearchSessionRepository(rpc);
  return makeProgressReporter({
    reader: makeSupabaseProgressStateReader({ client: rpc, sessions, agentByStage: {} }),
    publisher: makeSupabaseProgressPublisher(rpc),
    clock: systemClock,
    minIntervalMs: 0,
    log: () => undefined,
  });
}

async function seedSessionRow(owner: "anonymous" | "user"): Promise<string> {
  if (owner === "user") {
    const user = await admin.query<{ id: string }>(
      `INSERT INTO auth.users DEFAULT VALUES RETURNING id`,
    );
    const session = await admin.query<{ id: string }>(
      `INSERT INTO public.research_sessions (user_id, audience, region, languages)
       VALUES ($1, 'progress audience', 'progress region', ARRAY['en']) RETURNING id`,
      [user.rows[0]?.id],
    );
    return session.rows[0]?.id as string;
  }
  const anonymous = await admin.query<{ id: string }>(
    `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
     VALUES (gen_random_uuid()::text, now() + interval '1 day') RETURNING id`,
  );
  const session = await admin.query<{ id: string }>(
    `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
     VALUES ($1, 'progress audience', 'progress region', ARRAY['en']) RETURNING id`,
    [anonymous.rows[0]?.id],
  );
  return session.rows[0]?.id as string;
}

runProgressReporterContractSuite(async () => {
  await resetDatabase();
  return { reporter: makeReporter(), anonymousSessionId: await seedSessionRow("anonymous") };
});

describe("Supabase ProgressReporter publishing (real data)", () => {
  it("publishes to the private channel for a registered owner and not for an anonymous one", async () => {
    await resetDatabase();
    const reporter = makeReporter();
    const registered = await seedSessionRow("user");
    const anonymous = await seedSessionRow("anonymous");

    await reporter.reportStatusChanged(anonymous);
    const none = await admin.query(`SELECT count(*)::int AS n FROM realtime.messages`);
    expect(none.rows[0]?.n).toBe(0);

    await reporter.reportStatusChanged(registered);
    const sent = await admin.query(`SELECT topic FROM realtime.messages`);
    expect(sent.rows).toHaveLength(1);
    expect(String(sent.rows[0]?.topic)).toContain(registered);
  });
});

// ---------------------------------------------------------------------------
// StageQueueGateway
// ---------------------------------------------------------------------------

runStageQueueGatewayContractSuite(async () => {
  await resetDatabase();
  return {
    gateway: new SupabaseStageQueueGateway(rpc),
    async enqueue(raw: unknown) {
      await admin.query(`SELECT pgmq.send('research_stages', $1::jsonb)`, [JSON.stringify(raw)]);
    },
    // Moves queue time forward by pulling every visibility time back.
    async advanceSeconds(seconds: number) {
      await admin.query(`UPDATE pgmq.q_research_stages SET vt = vt - make_interval(secs => $1)`, [
        seconds,
      ]);
    },
  };
});
