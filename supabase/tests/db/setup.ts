import { classifyDatabaseUrl } from "../../../scripts/db-target.ts";

/** Default connection string of `supabase start`. */
export const DEFAULT_LOCAL_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/**
 * Database_Target gate (Requirements 11.9, 11.10). Runs before any database
 * test and throws unless the target is local or isolated. The URL itself is
 * never included in the message because it may contain credentials.
 */
export function assertSafeDatabaseTarget(url: string | undefined): asserts url is string {
  const target = classifyDatabaseUrl(url);
  if (target !== "local" && target !== "isolated") {
    throw new Error(
      `Refusing to run database tests: DATABASE_URL is classified as "${target}". ` +
        `Only "local" or "isolated" targets are allowed.`,
    );
  }
}

process.env.DATABASE_URL ??= DEFAULT_LOCAL_DATABASE_URL;
assertSafeDatabaseTarget(process.env.DATABASE_URL);
