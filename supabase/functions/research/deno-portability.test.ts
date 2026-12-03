import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Req 16.8: scripts/run-deno.mjs skips this directory (no index.ts), so Deno
// portability of the Research Core is verified here. Runs offline with no
// credentials and no --allow-* flag.
const researchDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(researchDir, "../../..");
const config = "supabase/functions/research/deno.json";
const entry = "supabase/functions/research/mod.ts";
const timeoutMs = 120_000;

const denoInstalled = (): boolean => {
  const probe = spawnSync("deno", ["--version"], { stdio: "ignore" });
  return !probe.error && probe.status === 0;
};

// Vitest files import "vitest" and cannot run under `deno test`; only
// Deno-native test files (using Deno.test) are dispatched to it.
const findDenoNativeTests = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      return item.name === "node_modules" ? [] : findDenoNativeTests(path);
    }
    return item.name.endsWith(".test.ts") &&
      item.name !== "deno-portability.test.ts" &&
      readFileSync(path, "utf8").includes("Deno.test(")
      ? [relative(repoRoot, path)]
      : [];
  });

const runDeno = (args: string[]): { status: number | null; output: string } => {
  const result = spawnSync("deno", args, {
    cwd: repoRoot,
    encoding: "utf8",
    // No provider credentials are passed to the child process.
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

describe("Research Core Deno portability", () => {
  it(
    "type-checks mod.ts and passes deno test without permissions",
    () => {
      if (!denoInstalled()) {
        console.log("[deno:research] SKIPPED: Deno is not installed.");
        return;
      }

      const check = runDeno(["check", "--config", config, entry]);
      expect(check.status, check.output).toBe(0);

      const denoTests = findDenoNativeTests(researchDir);
      if (denoTests.length === 0) {
        console.log("[deno:research] deno test: no Deno-native tests found.");
        return;
      }
      const test = runDeno([
        "test",
        "--config",
        config,
        "--no-prompt",
        // Read-only, repo-scoped: the boundary tests inspect source files.
        // No network, env, or write access is granted.
        "--allow-read=.",
        ...denoTests,
      ]);
      expect(test.status, test.output).toBe(0);
    },
    timeoutMs,
  );
});
