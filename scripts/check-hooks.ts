/**
 * Hook_Guard_Check.
 *
 * Verifies the Guarded_State of `.kiro/hooks/`: exactly three JSON files,
 * each a valid hook configuration and not disabled.
 *
 * Run directly with Node (>= 22.18 strips TypeScript types natively):
 *   node scripts/check-hooks.ts [hooksDir]
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED_HOOK_COUNT = 3;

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

  let names: string[];
  try {
    names = readdirSync(hooksDir)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    return {
      ok: false,
      violations: [{ file: dirLabel, condition: "hooks directory is missing or unreadable" }],
    };
  }

  if (names.length !== EXPECTED_HOOK_COUNT) {
    violations.push({
      file: dirLabel,
      condition: `expected exactly ${EXPECTED_HOOK_COUNT} hook files, found ${names.length}`,
    });
  }

  for (const name of names) {
    let content: string;
    try {
      content = readFileSync(join(hooksDir, name), "utf8");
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
    console.log(`Hook guard OK: ${EXPECTED_HOOK_COUNT} drift-guard hooks present and enabled.`);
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
