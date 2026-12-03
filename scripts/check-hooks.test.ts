/**
 * Property 7: Hook guard completeness.
 * Validates: Requirements 12.1, 12.5, 12.6, 12.8 (named hooks; extra hooks allowed)
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHooks, REQUIRED_DRIFT_GUARD_HOOKS } from "./check-hooks.ts";

const hookFile = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    version: "v1",
    hooks: [
      {
        name: "Example hook",
        trigger: "PreToolUse",
        action: { type: "command", command: "exit 0" },
        ...overrides,
      },
    ],
  });

const [HOOK_A, HOOK_B, HOOK_C] = REQUIRED_DRIFT_GUARD_HOOKS as [string, string, string];
const NAMES = [HOOK_A, HOOK_B, HOOK_C] as const;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hooks-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeGuarded(): void {
  for (const name of NAMES) writeFileSync(join(dir, name), hookFile());
}

describe("Hook_Guard_Check", () => {
  it("passes in the guarded state", () => {
    writeGuarded();
    expect(checkHooks(dir)).toEqual({ ok: true, violations: [] });
  });

  it("reports a missing named hook by file name", () => {
    writeGuarded();
    rmSync(join(dir, HOOK_C));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: HOOK_C, condition: "missing: required drift-guard hook not found" },
    ]);
  });

  it("reports a malformed hook by file name", () => {
    writeGuarded();
    writeFileSync(join(dir, HOOK_B), "{ not json");
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([{ file: HOOK_B, condition: "malformed: not valid JSON" }]);
  });

  it("reports a structurally invalid hook as malformed", () => {
    writeGuarded();
    writeFileSync(join(dir, HOOK_A), hookFile({ action: { type: "command" } }));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: HOOK_A, condition: "malformed: hooks[0].action.command is missing" },
    ]);
  });

  it("reports a disabled hook by file name", () => {
    writeGuarded();
    writeFileSync(join(dir, HOOK_C), hookFile({ enabled: false }));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: HOOK_C, condition: "disabled: hooks[0] is disabled" },
    ]);
  });

  it("allows an unrelated extra hook, even a disabled or malformed one", () => {
    writeGuarded();
    writeFileSync(join(dir, "quality-on-save.json"), hookFile());
    expect(checkHooks(dir)).toEqual({ ok: true, violations: [] });
    writeFileSync(join(dir, "quality-on-save.json"), hookFile({ enabled: false }));
    expect(checkHooks(dir).ok).toBe(true);
    writeFileSync(join(dir, "quality-on-save.json"), "{ not json");
    expect(checkHooks(dir).ok).toBe(true);
  });
  it("does not accept an extra hook as a substitute for a missing named hook", () => {
    writeGuarded();
    rmSync(join(dir, HOOK_A));
    writeFileSync(join(dir, "hook-a-copy.json"), hookFile());
    expect(checkHooks(dir).violations).toEqual([
      { file: HOOK_A, condition: "missing: required drift-guard hook not found" },
    ]);
  });

  it("fails when the hooks directory is missing", () => {
    const result = checkHooks(join(dir, "absent"));
    expect(result.ok).toBe(false);
    expect(result.violations[0]?.condition).toContain("missing or unreadable");
  });

  it("ignores non-JSON files when counting hooks", () => {
    writeGuarded();
    mkdirSync(join(dir, "notes"));
    writeFileSync(join(dir, "README.md"), "docs");
    expect(checkHooks(dir).ok).toBe(true);
  });

  it("passes for the real .kiro/hooks directory", () => {
    const realDir = resolve(import.meta.dirname, "..", ".kiro", "hooks");
    expect(checkHooks(realDir)).toEqual({ ok: true, violations: [] });
  });
});
