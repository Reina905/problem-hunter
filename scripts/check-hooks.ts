/**
 * Hook_Guard_Check.
 *
 * Verifies the Guarded_State of `.kiro/hooks/`: each of the three named
 * drift-guard hook files exists, is a valid hook configuration, and is not
 * disabled. Other hook files (for example quality hooks) are allowed and are
 * not inspected by this guard.
 *
 * Run directly with Node (>= 22.18 strips TypeScript types natively):
 *   node scripts/check-hooks.ts [hooksDir]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The Supabase drift-guard hooks that must always exist and stay enabled. */
export const REQUIRED_DRIFT_GUARD_HOOKS: readonly string[] = [
  "supabase-block-ddl-via-sql.json",
  "supabase-drift-after-cloud-change.json",
  "supabase-drift-session-check.json",
];

export interface HookViolation {
  /** File name, or the directory name for directory-level conditions. */
  readonly file: string;
  readonly condition: string;
}

export interface HookCheckResult {
  readonly ok: boolean;
  readonly violations: readonly HookViolation[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isDisabled(entry: JsonObject): boolean {
  return entry["enabled"] === false || entry["disabled"] === true;
}

function validateHookEntry(entry: unknown, index: number): string[] {
  const label = `hooks[${index}]`;
  if (!isObject(entry)) return [`${label} is not an object`];

  const problems: string[] = [];
  if (!isNonEmptyString(entry["name"])) problems.push(`${label}.name is missing`);
  if (!isNonEmptyString(entry["trigger"])) problems.push(`${label}.trigger is missing`);

  const action = entry["action"];
  if (!isObject(action)) {
    problems.push(`${label}.action is missing`);
  } else if (action["type"] === "command") {
    if (!isNonEmptyString(action["command"])) {
      problems.push(`${label}.action.command is missing`);
    }
  } else if (action["type"] === "agent") {
    if (!isNonEmptyString(action["prompt"])) {
      problems.push(`${label}.action.prompt is missing`);
    }
  } else {
    problems.push(`${label}.action.type must be "command" or "agent"`);
  }

  if (isDisabled(entry)) problems.push(`${label} is disabled`);
  return problems;
}

function validateHookFile(content: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return ["malformed: not valid JSON"];
  }
  if (!isObject(parsed)) return ["malformed: top level is not an object"];

  const problems: string[] = [];
  if (!isNonEmptyString(parsed["version"])) problems.push("malformed: version is missing");
  if (isDisabled(parsed)) problems.push("disabled: file is disabled");

  const hooks = parsed["hooks"];
  if (!Array.isArray(hooks) || hooks.length === 0) {
    problems.push("malformed: hooks must be a non-empty array");
  } else {
    hooks.forEach((entry, index) => {
      for (const problem of validateHookEntry(entry, index)) {
        problems.push(
          problem.endsWith("is disabled") ? `disabled: ${problem}` : `malformed: ${problem}`,
        );
      }
    });
  }
  return problems;
}

/** Pure with respect to the given directory: reads files, never writes. */
export function checkHooks(hooksDir: string): HookCheckResult {
  const violations: HookViolation[] = [];
  const dirLabel = hooksDir;

  try {
    readdirSync(hooksDir);
  } catch {
    return {
      ok: false,
      violations: [{ file: dirLabel, condition: "hooks directory is missing or unreadable" }],
    };
  }
  for (const name of REQUIRED_DRIFT_GUARD_HOOKS) {
    const path = join(hooksDir, name);
    if (!existsSync(path)) {
      violations.push({ file: name, condition: "missing: required drift-guard hook not found" });
      continue;
    }
    let content: string;
    try {
      content = readFileSync(path, "utf8");
    } catch {
      violations.push({ file: name, condition: "malformed: file is unreadable" });
      continue;
    }
    for (const condition of validateHookFile(content)) {
      violations.push({ file: name, condition });
    }
  }
  return { ok: violations.length === 0, violations };
}

function main(): void {
  const hooksDir = resolve(process.argv[2] ?? join(process.cwd(), ".kiro", "hooks"));
  const result = checkHooks(hooksDir);
  if (result.ok) {
    console.log(
      `Hook guard OK: ${REQUIRED_DRIFT_GUARD_HOOKS.length} drift-guard hooks present and enabled.`,
    );
    return;
  }
  for (const violation of result.violations) {
    console.error(`${violation.file}: ${violation.condition}`);
  }
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
