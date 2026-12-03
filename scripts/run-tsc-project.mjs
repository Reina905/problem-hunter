/**
 * Runs `tsc --noEmit -p <tsconfig>` for a project whose sources may not exist yet.
 * `tsc` fails with TS18003 when a project's `include` matches no files, so this
 * skips (with an explicit log line) until the first .ts file appears.
 * Usage: node scripts/run-tsc-project.mjs <path/to/tsconfig.json>
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
const project = process.argv[2];
if (!project) {
  console.error("Usage: node scripts/run-tsc-project.mjs <tsconfig path>");
  process.exit(2);
}
const dir = dirname(project);
const hasSources = (path) =>
  readdirSync(path, { withFileTypes: true }).some((entry) =>
    entry.isDirectory()
      ? entry.name !== "node_modules" && hasSources(join(path, entry.name))
      : /\.(ts|mts|cts|tsx)$/.test(entry.name),
  );
if (!hasSources(dir)) {
  console.log(`[tsc] SKIPPED: no TypeScript sources under ${dir}.`);
  process.exit(0);
}
const result = spawnSync("tsc", ["--noEmit", "-p", project], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
