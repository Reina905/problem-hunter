/**
 * Runs the Deno part of `typecheck` and `test` for Supabase Edge Functions.
 * Usage: node scripts/run-deno.mjs <check|test>
 *
 * When Deno is not installed the step is skipped with an explicit log line
 * (Deno is a documented prerequisite, so CI and contributors should have it).
 */
import { spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2];
if (mode !== "check" && mode !== "test") {
  console.error("Usage: node scripts/run-deno.mjs <check|test>");
  process.exit(2);
}

const probe = spawnSync("deno", ["--version"], { stdio: "ignore" });
if (probe.error || probe.status !== 0) {
  console.log(
    `[deno:${mode}] SKIPPED: Deno is not installed. Install Deno to check Edge Functions.`,
  );
  process.exit(0);
}

const functionsDir = "supabase/functions";
const functions = existsSync(functionsDir)
  ? readdirSync(functionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
      .map((entry) => join(functionsDir, entry.name))
      .filter((dir) => existsSync(join(dir, "index.ts")))
  : [];

if (functions.length === 0) {
  console.log(`[deno:${mode}] SKIPPED: no Edge Functions found.`);
  process.exit(0);
}

for (const dir of functions) {
  const config = join(dir, "deno.json");
  const configArgs = existsSync(config) ? ["--config", config] : [];
  const args =
    mode === "check"
      ? ["check", ...configArgs, join(dir, "index.ts")]
      : [
          "test",
          ...configArgs,
          "--no-prompt",
          // Least privilege: only the variables the handler reads and the tests set.
          "--allow-env=ALLOWED_ORIGINS,LLM_API_KEY,SUPABASE_SERVICE_ROLE_KEY",
          dir,
        ];
  console.log(`[deno:${mode}] deno ${args.join(" ")}`);
  const result = spawnSync("deno", args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
