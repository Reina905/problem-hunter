/**
 * Discovery check for scripts/run-deno.mjs.
 * Validates: Requirements 1.2, 16.8
 *
 * The script is run unchanged in a temporary working directory with a fake
 * `deno` executable on PATH that only records its arguments. Only functions
 * with an `index.ts` may be dispatched.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const scriptPath = resolve(import.meta.dirname, "run-deno.mjs");

const pipelineFunctions = [
  "research-create",
  "research-status",
  "research-worker",
  "cache-stats",
  "cache-invalidate",
];
const resultsFunctions = [
  "research-results",
  "pain-points",
  "pain-point-detail",
  "market-analysis",
  "opportunities",
  "opportunity-detail",
  "evidence",
  "opportunity-audit",
];
const applicationFunctions = [
  "research-save",
  "research-library",
  "generate-specification",
  "export-kiro-spec",
];

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "run-deno-"));
  const binDir = join(workDir, "bin");
  mkdirSync(binDir);
  const fakeDeno = join(binDir, "deno");
  writeFileSync(fakeDeno, '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\necho "$@"\n');
  chmodSync(fakeDeno, 0o755);

  const functions = join(workDir, "supabase", "functions");
  mkdirSync(join(functions, "health"), { recursive: true });
  writeFileSync(join(functions, "health", "index.ts"), "");
  mkdirSync(join(functions, "research"), { recursive: true });
  writeFileSync(join(functions, "research", "mod.ts"), "");
  for (const name of [...pipelineFunctions, ...resultsFunctions, ...applicationFunctions]) {
    mkdirSync(join(functions, name), { recursive: true });
    writeFileSync(join(functions, name, "index.ts"), "");
  }
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function run(mode: "check" | "test"): string {
  const result = spawnSync(process.execPath, [scriptPath, mode], {
    cwd: workDir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(workDir, "bin")}${delimiter}${process.env.PATH ?? ""}` },
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

describe("run-deno.mjs function discovery", () => {
  it.each(["check", "test"] as const)(
    "%s dispatches health and skips research (mod.ts, no index.ts)",
    (mode) => {
      const output = run(mode);
      expect(output).toContain(join("supabase", "functions", "health"));
      expect(output).not.toContain(`${join("supabase", "functions", "research")} `);
      expect(output).not.toContain(join("supabase", "functions", "research", "index.ts"));
    },
  );

  it.each(["check", "test"] as const)("%s dispatches the five pipeline functions", (mode) => {
    const output = run(mode);
    for (const name of pipelineFunctions) {
      expect(output).toContain(join("supabase", "functions", name));
    }
  });
  it.each(["check", "test"] as const)("%s dispatches the eight results functions", (mode) => {
    const output = run(mode);
    for (const name of resultsFunctions) {
      expect(output).toContain(join("supabase", "functions", name));
    }
    expect(output).not.toContain(join("supabase", "functions", "research", "index.ts"));
  });

  it.each(["check", "test"] as const)("%s dispatches the four application functions", (mode) => {
    const output = run(mode);
    for (const name of applicationFunctions) {
      expect(output).toContain(join("supabase", "functions", name));
    }
  });
});
