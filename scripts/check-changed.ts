/**
 * Changed_Files_Check.
 *
 * Runs the quality checks relevant to the files changed since HEAD (tracked
 * edits plus untracked files), so a Kiro hook can give fast feedback without
 * running the whole suite. `pnpm check` and CI remain the full gate.
 *
 * Scope per check:
 *   - eslint and prettier: changed files only.
 *   - vitest related: tests whose import graph reaches a changed source file,
 *     including across workspaces (for example packages/contracts to
 *     supabase/functions/research). It does not run Deno-native tests, so a
 *     change under supabase/functions also runs the Deno check and Deno tests.
 *   - type checking: the projects that own the changed files. A change to
 *     packages/contracts or tsconfig.base.json affects every project, so it
 *     runs the full `pnpm typecheck`.
 *
 * Run directly with Node (>= 22.18 strips TypeScript types natively):
 *   node scripts/check-changed.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface CheckStep {
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
}

const SOURCE_FILE = /\.(ts|tsx|mts|cts|mjs)$/;

const startsWithAny = (file: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => file.startsWith(prefix));

function typecheckSteps(files: readonly string[]): CheckStep[] {
  const affectsEveryProject = files.some(
    (file) =>
      file.startsWith("packages/contracts/") ||
      file === "tsconfig.base.json" ||
      file === "package.json",
  );
  if (affectsEveryProject) {
    return [{ label: "typecheck (all projects)", command: "pnpm", args: ["typecheck"] }];
  }

  const steps: CheckStep[] = [];
  if (files.some((file) => file.startsWith("apps/web/"))) {
    steps.push({
      label: "typecheck apps/web",
      command: "pnpm",
      args: ["--filter", "@problem-hunter/web", "run", "typecheck"],
    });
  }
  if (files.some((file) => startsWithAny(file, ["scripts/", "supabase/tests/"]))) {
    steps.push({
      label: "typecheck scripts",
      command: "pnpm",
      args: ["exec", "tsc", "--noEmit", "-p", "tsconfig.scripts.json"],
    });
  }
  if (files.some((file) => file.startsWith("supabase/functions/research/"))) {
    for (const project of ["tsconfig.core.json", "tsconfig.json"]) {
      steps.push({
        label: `typecheck research (${project})`,
        command: "pnpm",
        args: [
          "exec",
          "node",
          "scripts/run-tsc-project.mjs",
          `supabase/functions/research/${project}`,
        ],
      });
    }
  }
  if (files.some((file) => file.startsWith("supabase/functions/"))) {
    steps.push(
      {
        label: "deno check",
        command: "pnpm",
        args: ["exec", "node", "scripts/run-deno.mjs", "check"],
      },
      {
        label: "deno test",
        command: "pnpm",
        args: ["exec", "node", "scripts/run-deno.mjs", "test"],
      },
    );
  }
  return steps;
}

/** Pure: maps repository-relative changed paths to the checks that apply. */
export function planChecks(changedFiles: readonly string[]): readonly CheckStep[] {
  // A leading "-" would be read as a command-line option by the tools below.
  const files = changedFiles.filter((file) => file !== "" && !file.startsWith("-"));
  const sourceFiles = files.filter((file) => SOURCE_FILE.test(file));
  const steps: CheckStep[] = [];

  if (sourceFiles.length > 0) {
    steps.push({
      label: "eslint",
      command: "pnpm",
      args: ["exec", "eslint", "--no-warn-ignored", ...sourceFiles],
    });
  }
  if (files.length > 0) {
    steps.push({
      label: "prettier",
      command: "pnpm",
      args: ["exec", "prettier", "--check", "--ignore-unknown", ...files],
    });
  }
  if (sourceFiles.length > 0) {
    steps.push({
      label: "vitest related",
      command: "pnpm",
      args: ["exec", "vitest", "related", "--run", "--passWithNoTests", ...sourceFiles],
    });
  }
  steps.push(...typecheckSteps(files));
  return steps;
}

function gitLines(args: readonly string[]): string[] {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.split("\n").filter((line) => line !== "");
}

function listChangedFiles(): string[] {
  const tracked = gitLines(["diff", "--name-only", "HEAD"]);
  const untracked = gitLines(["ls-files", "--others", "--exclude-standard"]);
  // Deleted files appear in the diff but cannot be linted or tested.
  return [...new Set([...tracked, ...untracked])].filter((file) => existsSync(file));
}

function main(): void {
  process.chdir(gitLines(["rev-parse", "--show-toplevel"])[0] ?? ".");
  const steps = planChecks(listChangedFiles());
  if (steps.length === 0) {
    console.log("[check-changed] No changed files to check.");
    return;
  }

  const failed: string[] = [];
  for (const step of steps) {
    console.log(`[check-changed] ${step.label}`);
    const result = spawnSync(step.command, step.args, { stdio: "inherit" });
    if (result.status !== 0) failed.push(step.label);
  }
  if (failed.length > 0) {
    console.error(`[check-changed] FAILED: ${failed.join(", ")}`);
    process.exit(1);
  }
  console.log(`[check-changed] OK (${steps.length} checks).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
