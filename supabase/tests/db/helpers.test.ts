import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  captureErrorAsRole,
  provisionTestDatabase,
  runAsRole,
  seedCacheRows,
  seedResearchChain,
  type TestDatabase,
} from "./helpers.ts";
import { assertSafeDatabaseTarget } from "./setup.ts";

describe("database target gate", () => {
  it.each([
    "postgresql://u:p@db.abcdefgh.supabase.co:5432/postgres",
    "not a url",
    "postgresql://u:p@db.example.com:5432/postgres",
    undefined,
  ])("rejects %s", (url) => {
    expect(() => assertSafeDatabaseTarget(url)).toThrow(/Refusing to run database tests/);
  });

  it("accepts a local target", () => {
    expect(() =>
      assertSafeDatabaseTarget("postgresql://postgres:postgres@127.0.0.1:54322/postgres"),
    ).not.toThrow();
  });
});

describe("database test helpers", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("applies the migration and seeds a related chain", async () => {
    const seeded = await seedResearchChain(db.client);
    await seedCacheRows(db.client);
    expect(seeded.opportunityAuditId).toBeTruthy();
  });

  it("runs queries as anon and authenticated, rolling back afterwards", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      const rows = await runAsRole(db.client, role, async (client) => {
        const result = await client.query("SELECT current_user AS who");
        return result.rows as { who: string }[];
      });
      expect(rows[0]?.who).toBe(role);
    }
    const { rows } = await db.client.query("SELECT current_user AS who");
    expect(rows[0].who).not.toBe("anon");
  });

  it("denies anon access to a protected table", async () => {
    const error = await captureErrorAsRole(db.client, "anon", (client) =>
      client.query("SELECT * FROM public.research_sessions"),
    );
    expect(error).toBeInstanceOf(Error);
  });
});
