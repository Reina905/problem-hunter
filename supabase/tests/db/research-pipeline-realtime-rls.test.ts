import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  provisionTestDatabase,
  seedResearchChain,
  type ClientRole,
  type TestDatabase,
} from "./helpers.ts";

/**
 * Realtime authorization (Requirements 3.15, 19.10, 19.11, 23.16; design INT-9).
 * The test database uses stand-ins for the realtime schema (see helpers.ts):
 * its bootstrap enables RLS on realtime.messages the way the platform does, so
 * the migration under test is never the one that sets the flag.
 */
describe("realtime.messages authorization", () => {
  let db: TestDatabase;
  let ownerId: string;
  let otherUserId: string;
  let ownedSessionId: string;
  let anonymousSessionId: string;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    ownerId = randomUUID();
    otherUserId = randomUUID();
    await db.client.query(`INSERT INTO auth.users (id) VALUES ($1), ($2)`, [ownerId, otherUserId]);

    const owned = await seedResearchChain(db.client, "owned");
    ownedSessionId = owned.researchSessionId;
    await db.client.query(`UPDATE public.research_sessions SET user_id = $1 WHERE id = $2`, [
      ownerId,
      ownedSessionId,
    ]);
    anonymousSessionId = (await seedResearchChain(db.client, "anon")).researchSessionId;

    // One broadcast per topic, published the way publish_progress_event does.
    for (const id of [ownedSessionId, anonymousSessionId]) {
      await db.client.query(`SELECT realtime.send($1::jsonb, 'progress', $2, true)`, [
        JSON.stringify({ stage: "audience_research" }),
        `progress:${id}`,
      ]);
    }
  });

  afterAll(async () => {
    await db?.drop();
  });

  /** Reads `realtime.messages` as `role`, with the JWT subject and subscribed topic set. */
  async function readMessagesAs(
    role: ClientRole,
    subject: string | null,
    topic: string,
  ): Promise<{ topic: string }[]> {
    await db.client.query("BEGIN");
    try {
      await db.client.query(`SET LOCAL ROLE ${role}`);
      await db.client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [
        subject ?? "",
      ]);
      await db.client.query(`SELECT set_config('realtime.topic', $1, true)`, [topic]);
      const { rows } = await db.client.query<{ topic: string }>(
        `SELECT topic FROM realtime.messages WHERE topic = $1`,
        [topic],
      );
      return rows;
    } finally {
      await db.client.query("ROLLBACK");
    }
  }

  it("has row level security enabled on realtime.messages from the platform, not from the migration", async () => {
    const { rows } = await db.client.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class
       WHERE oid = 'realtime.messages'::regclass`,
    );
    expect(rows[0]?.relrowsecurity).toBe(true);

    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const sql = readFileSync(
      join(
        import.meta.dirname,
        "../../migrations/20261204000400_research_pipeline_progress_realtime.sql",
      ),
      "utf8",
    );
    const statements = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(statements).not.toMatch(/ALTER\s+TABLE\s+"?realtime"?\."?messages"?/i);
  });

  it("defines exactly one policy on realtime.messages, for authenticated only", async () => {
    const { rows } = await db.client.query<{
      policyname: string;
      roles: string[];
      cmd: string;
    }>(`SELECT policyname, roles::text[] AS roles, cmd FROM pg_policies
        WHERE schemaname = 'realtime' AND tablename = 'messages'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.roles).toEqual(["authenticated"]);
    expect(rows[0]?.cmd).toBe("SELECT");
  });

  it("defines no policy that applies to anon or public", async () => {
    const { rows } = await db.client.query(
      `SELECT 1 FROM pg_policies
       WHERE schemaname = 'realtime' AND tablename = 'messages'
         AND (roles::text[] && ARRAY['anon', 'public'])`,
    );
    expect(rows).toEqual([]);
  });

  it("lets authenticated, and never anon, execute the ownership helper", async () => {
    const { rows } = await db.client.query<{ anon: boolean; authenticated: boolean }>(
      `SELECT has_function_privilege('anon', 'public.owns_progress_topic(text)', 'EXECUTE') AS anon,
              has_function_privilege('authenticated', 'public.owns_progress_topic(text)', 'EXECUTE')
                AS authenticated`,
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: true });
  });

  it("lets the registered owner read its own progress topic", async () => {
    const rows = await readMessagesAs("authenticated", ownerId, `progress:${ownedSessionId}`);
    expect(rows).toEqual([{ topic: `progress:${ownedSessionId}` }]);
  });

  it("denies another authenticated user the owner's topic", async () => {
    const rows = await readMessagesAs("authenticated", otherUserId, `progress:${ownedSessionId}`);
    expect(rows).toEqual([]);
  });

  it("denies the owner a topic of a session they do not own", async () => {
    const rows = await readMessagesAs("authenticated", ownerId, `progress:${anonymousSessionId}`);
    expect(rows).toEqual([]);
  });

  it("denies an authenticated caller whose subject is unset", async () => {
    const rows = await readMessagesAs("authenticated", null, `progress:${ownedSessionId}`);
    expect(rows).toEqual([]);
  });

  it("denies an anonymous caller every topic", async () => {
    for (const id of [ownedSessionId, anonymousSessionId]) {
      const rows = await readMessagesAs("anon", ownerId, `progress:${id}`);
      expect(rows).toEqual([]);
    }
  });
});
