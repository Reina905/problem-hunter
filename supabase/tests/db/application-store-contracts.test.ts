// Feature: application, Property 6: The Export_Limiter counts distinct operations, repeats for free, and stays atomic (Supabase half)
// Feature: application, Property 13: The library reader orders and pages without gaps or repeats (Supabase half)
// **Validates: Requirements 24.9, 27.5, 27.9**
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll } from "vitest";
import type {
  ExportLimiter,
  ExportUsageRequest,
} from "../../functions/research/application/ports/export-limiter.ts";
import { makeSupabaseExportLimiter } from "../../functions/research/infra/supabase-export-limiter.ts";
import { makeSupabaseResearchLibraryReader } from "../../functions/research/infra/supabase-research-library-reader.ts";
import { runExportLimiterContractSuite } from "../../functions/research/testing/contracts/export-limiter.contract.ts";
import {
  runResearchLibraryReaderContractSuite,
  type LibraryHarness,
} from "../../functions/research/testing/contracts/research-library-reader.contract.ts";
import { provisionTestDatabase, type TestDatabase } from "./helpers.ts";
import { PgRpcClient } from "./pg-rpc-client.ts";

/**
 * Task 8.7: the Application Port_Contract_Suites run against the Supabase
 * implementations over a real, migrated throwaway database.
 *
 * The suites use fixed, fictional identifiers. The export_usage and
 * research_sessions foreign keys need real rows, so each harness maps every
 * identifier the suite uses to a freshly seeded real row (users, anonymous
 * sessions, one research session, opportunities) and passes the real ids to the
 * implementation under test. The implementations themselves are unchanged.
 */
let db: TestDatabase;
let rpc: PgRpcClient;
/** Superuser pool for seeding; a pool because the limiter suite runs concurrent calls. */
let admin: pg.Pool;
let seq = 0;

beforeAll(async () => {
  db = await provisionTestDatabase();
  // Supabase grants service_role table privileges through default privileges. The bare
  // test database has none, so reproduce the platform grant here (this file only).
  await db.client.query(
    "GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT USAGE ON SCHEMA public TO service_role",
  );
  rpc = new PgRpcClient(db.url);
  admin = new pg.Pool({ connectionString: db.url, max: 4 });
});

afterAll(async () => {
  await admin?.end();
  await rpc?.close();
  await db?.drop();
});

async function insertId(sql: string, params: readonly unknown[]): Promise<string> {
  const result = await admin.query<{ id: string }>(sql, [...params]);
  const row = result.rows[0];
  if (!row) throw new Error("Seed insert returned no row");
  return row.id;
}

/** Memoizes one async seed per key so concurrent callers share a single insert. */
function memoize(): (key: string, create: () => Promise<string>) => Promise<string> {
  const cache = new Map<string, Promise<string>>();
  return (key, create) => {
    let pending = cache.get(key);
    if (!pending) {
      pending = create();
      cache.set(key, pending);
    }
    return pending;
  };
}

async function createExportLimiter(): Promise<ExportLimiter> {
  seq += 1;
  const run = seq;
  const once = memoize();
  const realLimiter = makeSupabaseExportLimiter(rpc);

  // One real research session (owned by a dedicated anonymous session) and one
  // real pain point carry every opportunity the suite names.
  const sessionAndPainPoint = once("session", async () => {
    const anonymousId = await insertId(
      `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
       VALUES ($1, now() + interval '1 day') RETURNING id`,
      [`limiter-session-owner-${run}`],
    );
    const sessionId = await insertId(
      `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
       VALUES ($1, 'freelancers', 'LATAM', ARRAY['en']) RETURNING id`,
      [anonymousId],
    );
    await insertId(
      `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
       VALUES ($1, 'Manual invoicing', 'Hand reconciliation.', 'pain-1') RETURNING id`,
      [sessionId],
    );
    return sessionId;
  });

  const realOwnerId = (kind: "user" | "anonymous", contractId: string): Promise<string> =>
    once(`owner:${kind}:${contractId}`, async () => {
      if (kind === "user") {
        const id = randomUUID();
        await admin.query(`INSERT INTO auth.users (id) VALUES ($1)`, [id]);
        return id;
      }
      return insertId(
        `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
         VALUES ($1, now() + interval '1 day') RETURNING id`,
        [`limiter-owner-${run}-${contractId}`],
      );
    });

  const realOpportunityId = (contractId: string): Promise<string> =>
    once(`opportunity:${contractId}`, async () => {
      const sessionId = await sessionAndPainPoint;
      return insertId(
        `INSERT INTO public.business_opportunities
           (research_session_id, pain_point_id, name, description, dedupe_key)
         SELECT $1, p.id, $2, 'Contract opportunity.', $2
           FROM public.pain_points p WHERE p.research_session_id = $1
         RETURNING id`,
        [sessionId, `opp-${contractId}`],
      );
    });

  return {
    async record(request: ExportUsageRequest) {
      const sessionId = await sessionAndPainPoint;
      const owner = request.owner;
      const realOwner =
        owner.kind === "user"
          ? ({ kind: "user", userId: await realOwnerId("user", owner.userId) } as const)
          : ({
              kind: "anonymous",
              anonymousSessionId: await realOwnerId("anonymous", owner.anonymousSessionId),
            } as const);
      return realLimiter.record({
        ...request,
        owner: realOwner,
        sessionId,
        opportunityId: await realOpportunityId(request.opportunityId),
      });
    },
  };
}

/** Owner ids the library suite uses; created in auth.users and anonymous_sessions on demand. */
async function createLibraryHarness(): Promise<LibraryHarness> {
  // Fixed contract ids repeat in every test: start from an empty sessions table.
  await admin.query(`DELETE FROM public.research_sessions`);
  const knownUsers = new Set<string>();
  const knownAnonymous = new Map<string, string>();
  return {
    reader: makeSupabaseResearchLibraryReader(rpc),
    async seed(session) {
      if (session.userId !== undefined) {
        if (!knownUsers.has(session.userId)) {
          await admin.query(`INSERT INTO auth.users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`, [
            session.userId,
          ]);
          knownUsers.add(session.userId);
        }
        await admin.query(
          `INSERT INTO public.research_sessions
             (id, user_id, audience, region, languages, is_saved, created_at)
           VALUES ($1, $2, 'designers', 'LATAM', ARRAY['en'], $3, $4)`,
          [session.id, session.userId, session.isSaved, session.createdAt],
        );
        return;
      }
      if (session.anonymousSessionId === undefined) {
        throw new Error("A library seed needs a user or an anonymous session");
      }
      let anonymousId = knownAnonymous.get(session.anonymousSessionId);
      if (anonymousId === undefined) {
        anonymousId = await insertId(
          `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
           VALUES ($1, now() + interval '1 day') RETURNING id`,
          [`library-anonymous-${randomUUID()}`],
        );
        knownAnonymous.set(session.anonymousSessionId, anonymousId);
      }
      await admin.query(
        `INSERT INTO public.research_sessions
           (id, anonymous_session_id, audience, region, languages, is_saved, created_at)
         VALUES ($1, $2, 'designers', 'LATAM', ARRAY['en'], $3, $4)`,
        [session.id, anonymousId, session.isSaved, session.createdAt],
      );
    },
  };
}

runExportLimiterContractSuite(createExportLimiter);
runResearchLibraryReaderContractSuite(createLibraryHarness);
