/**
 * Runs the database tests only against a reachable local or isolated target.
 *
 * DATABASE_URL defaults to the `supabase start` local database. The step is
 * never a silent pass: it logs a SKIPPED line with the reason when the target
 * is unsafe or unreachable, and exits 0 only in that explicitly logged case.
 * Set DB_TESTS_REQUIRED=1 (for CI) to turn a skip into a failure.
 */
import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";

const DEFAULT_LOCAL_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const url = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DATABASE_URL;
const required = process.env.DB_TESTS_REQUIRED === "1";

function skip(reason) {
  console.log(`[test:db] SKIPPED: ${reason}`);
  process.exit(required ? 1 : 0);
}

// The classifier is TypeScript; Node >= 22.18 strips types natively.
const { classifyDatabaseUrl } = await import("./db-target.ts");
const target = classifyDatabaseUrl(url);
if (target !== "local" && target !== "isolated") {
  skip(`DATABASE_URL is classified as "${target}"; only local or isolated targets are allowed.`);
}

let host;
let port;
try {
  const parsed = new URL(url);
  host = parsed.hostname;
  port = Number(parsed.port || 5432);
} catch {
  skip("DATABASE_URL could not be parsed.");
}

const reachable = await new Promise((resolve) => {
  const socket = createConnection({ host, port, timeout: 2000 });
  socket.once("connect", () => {
    socket.destroy();
    resolve(true);
  });
  socket.once("error", () => resolve(false));
  socket.once("timeout", () => {
    socket.destroy();
    resolve(false);
  });
});
if (!reachable) {
  skip(`no database reachable at ${host}:${port}. Run "supabase start" or set DATABASE_URL.`);
}

const result = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "vitest.db.config.mjs"], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(result.status ?? 1);
