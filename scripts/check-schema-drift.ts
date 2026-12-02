/**
 * Schema consistency check.
 *
 * Applies every committed migration to a throwaway database and compares the
 * resulting `public` schema with the schema of the local database
 * (`DATABASE_URL`, default: `supabase start`). Differences mean the local
 * database was changed without a migration, or a migration was not applied.
 *
 * Refuses to run unless the target is classified as local or isolated.
 * Connection strings are never printed.
 *
 * Run directly with Node (>= 22.18 strips TypeScript types natively):
 *   node scripts/check-schema-drift.ts
 */
import { fileURLToPath } from "node:url";
import pg from "pg";

import { classifyDatabaseUrl } from "./db-target.ts";

/** One sorted list of normalized object descriptions per category. */
export type SchemaSnapshot = Readonly<Record<string, readonly string[]>>;

export interface SchemaDifference {
  readonly category: string;
  /** Present in the migrations' schema but missing from the local database. */
  readonly missingInLocal: readonly string[];
  /** Present in the local database but not produced by the migrations. */
  readonly extraInLocal: readonly string[];
}

export interface SchemaComparison {
  readonly ok: boolean;
  readonly differences: readonly SchemaDifference[];
}

/** Pure comparison of the migration-derived schema against the local one. */
export function compareSchemas(expected: SchemaSnapshot, actual: SchemaSnapshot): SchemaComparison {
  const categories = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const differences: SchemaDifference[] = [];
  for (const category of categories) {
    const expectedItems = new Set(expected[category] ?? []);
    const actualItems = new Set(actual[category] ?? []);
    const missingInLocal = [...expectedItems].filter((item) => !actualItems.has(item)).sort();
    const extraInLocal = [...actualItems].filter((item) => !expectedItems.has(item)).sort();
    if (missingInLocal.length > 0 || extraInLocal.length > 0) {
      differences.push({ category, missingInLocal, extraInLocal });
    }
  }
  return { ok: differences.length === 0, differences };
}

export function formatDifferences(comparison: SchemaComparison): string {
  const lines: string[] = [];
  for (const diff of comparison.differences) {
    lines.push(`[${diff.category}]`);
    for (const item of diff.missingInLocal) lines.push(`  - missing in local database: ${item}`);
    for (const item of diff.extraInLocal)
      lines.push(`  + only in local database (no migration): ${item}`);
  }
  return lines.join("\n");
}

const SNAPSHOT_QUERIES: Readonly<Record<string, string>> = {
  tables: `SELECT c.relname || CASE WHEN c.relrowsecurity THEN ' [rls]' ELSE ' [no-rls]' END AS item
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`,
  columns: `SELECT table_name || '.' || column_name || ' ' || data_type || ' null=' || is_nullable
              || ' default=' || coalesce(column_default, '') AS item
            FROM information_schema.columns WHERE table_schema = 'public'`,
  constraints: `SELECT c.relname || ': ' || con.conname || ' ' || pg_get_constraintdef(con.oid) AS item
                FROM pg_constraint con
                JOIN pg_class c ON c.oid = con.conrelid
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'`,
  indexes: `SELECT indexdef AS item FROM pg_indexes WHERE schemaname = 'public'`,
  triggers: `SELECT c.relname || ': ' || pg_get_triggerdef(t.oid) AS item
             FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
  policies: `SELECT tablename || ': ' || policyname || ' ' || cmd || ' roles=' || roles::text
               || ' using=' || coalesce(qual, '') || ' check=' || coalesce(with_check, '') AS item
             FROM pg_policies WHERE schemaname = 'public'`,
  functions: `SELECT pg_get_functiondef(p.oid) AS item
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public'`,
};

/** Reads a normalized snapshot of the `public` schema. */
export async function readSchemaSnapshot(client: pg.Client): Promise<SchemaSnapshot> {
  const snapshot: Record<string, string[]> = {};
  for (const [category, sql] of Object.entries(SNAPSHOT_QUERIES)) {
    const result = await client.query<{ item: string }>(sql);
    snapshot[category] = result.rows.map((row) => row.item.replace(/\s+/g, " ").trim()).sort();
  }
  return snapshot;
}

async function main(): Promise<number> {
  const { DEFAULT_LOCAL_DATABASE_URL } = await import("../supabase/tests/db/setup.ts");
  const url = process.env["DATABASE_URL"] ?? DEFAULT_LOCAL_DATABASE_URL;
  const target = classifyDatabaseUrl(url);
  if (target !== "local" && target !== "isolated") {
    console.error(
      `check-schema-drift: refusing to run, DATABASE_URL is classified as "${target}". ` +
        `Only "local" or "isolated" targets are allowed.`,
    );
    return 1;
  }
  process.env["DATABASE_URL"] = url;

  const { provisionTestDatabase } = await import("../supabase/tests/db/helpers.ts");

  const local = new pg.Client({ connectionString: url });
  try {
    await local.connect();
  } catch {
    console.error(
      "check-schema-drift: cannot connect to the local database (is `supabase start` running?).",
    );
    return 1;
  }

  let reference: Awaited<ReturnType<typeof provisionTestDatabase>> | undefined;
  try {
    reference = await provisionTestDatabase();
    const expected = await readSchemaSnapshot(reference.client);
    const actual = await readSchemaSnapshot(local);
    const comparison = compareSchemas(expected, actual);
    if (!comparison.ok) {
      console.error("check-schema-drift: local database differs from committed migrations:");
      console.error(formatDifferences(comparison));
      return 1;
    }
    console.log("check-schema-drift: local database matches committed migrations.");
    return 0;
  } catch (error) {
    // Message only: driver errors can carry connection details.
    const message = error instanceof Error ? error.message : "unknown error";
    console.error(`check-schema-drift: failed to compare schemas: ${message}`);
    return 1;
  } finally {
    await local.end().catch(() => undefined);
    await reference?.drop().catch(() => undefined);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}
