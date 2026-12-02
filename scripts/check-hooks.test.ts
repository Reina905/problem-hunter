/**
 * Property 7: Hook guard completeness.
 * Validates: Requirements 12.1, 12.5, 12.6, 12.8
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHooks, EXPECTED_HOOK_COUNT } from "./check-hooks.ts";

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

const NAMES = ["hook-a.json", "hook-b.json", "hook-c.json"] as const;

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

  it("reports a missing hook with the directory-level count condition", () => {
    writeGuarded();
    rmSync(join(dir, "hook-c.json"));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      {
        file: dir,
        condition: `expected exactly ${EXPECTED_HOOK_COUNT} hook files, found 2`,
      },
    ]);
  });

  it("reports a malformed hook by file name", () => {
    writeGuarded();
    writeFileSync(join(dir, "hook-b.json"), "{ not json");
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: "hook-b.json", condition: "malformed: not valid JSON" },
    ]);
  });

  it("reports a structurally invalid hook as malformed", () => {
    writeGuarded();
    writeFileSync(join(dir, "hook-a.json"), hookFile({ action: { type: "command" } }));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: "hook-a.json", condition: "malformed: hooks[0].action.command is missing" },
    ]);
  });

  it("reports a disabled hook by file name", () => {
    writeGuarded();
    writeFileSync(join(dir, "hook-c.json"), hookFile({ enabled: false }));
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      { file: "hook-c.json", condition: "disabled: hooks[0] is disabled" },
    ]);
  });

  it("reports a fourth hook with the directory-level count condition", () => {
    writeGuarded();
    writeFileSync(join(dir, "hook-d.json"), hookFile());
    const result = checkHooks(dir);
    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      {
        file: dir,
        condition: `expected exactly ${EXPECTED_HOOK_COUNT} hook files, found 4`,
      },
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
