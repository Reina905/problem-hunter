import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Secret-pattern scan. Reports the file, line, and rule name of each match
 * and never prints the matched value.
 *
 * Usage: node scripts/check-secrets.ts [file-or-directory ...]
 * Without arguments it scans the files Git tracks (plus untracked files that
 * are not ignored, so new files are checked before they are committed).
 */

export interface SecretRule {
  readonly name: string;
  readonly pattern: RegExp;
  /** Optional extra check on the matched text to reduce false positives. */
  readonly confirm?: (match: string) => boolean;
}

export interface SecretFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
}

export interface ScanInput {
  readonly path: string;
  readonly content: string;
}

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;

/** Only service_role JWTs are secret; anon keys are public by design. */
function isServiceRoleJwt(token: string): boolean {
  const payload = token.split(".")[1];
  if (payload === undefined) return false;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return (
      typeof decoded === "object" &&
      decoded !== null &&
      (decoded as { role?: unknown }).role === "service_role"
    );
  } catch {
    return false;
  }
}

export const SECRET_RULES: readonly SecretRule[] = [
  { name: "aws-access-key-id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    name: "private-key-block",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  { name: "supabase-service-role-jwt", pattern: JWT_PATTERN, confirm: isServiceRoleJwt },
  { name: "sk-style-api-key", pattern: /\bsk-[A-Za-z0-9_-]{32,}/g },
  { name: "tavily-api-key", pattern: /\btvly-[A-Za-z0-9_-]{16,}/g },
];

/** Pure scan: returns findings without any matched values. */
export function scanForSecrets(inputs: readonly ScanInput[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { path, content } of inputs) {
    const lines = content.split(/\r?\n/);
    lines.forEach((text, index) => {
      for (const rule of SECRET_RULES) {
        const matches = text.match(rule.pattern) ?? [];
        if (matches.some((match) => rule.confirm?.(match) ?? true)) {
          findings.push({ file: path, line: index + 1, rule: rule.name });
        }
      }
    });
  }
  return findings;
}

function isBinary(buffer: Buffer): boolean {
  return buffer.subarray(0, 8000).includes(0);
}

function expandPath(target: string): string[] {
  const stats = statSync(target);
  if (!stats.isDirectory()) return [target];
  const files: string[] = [];
  for (const entry of readdirSync(target)) {
    if (entry === "node_modules" || entry === ".git") continue;
    files.push(...expandPath(join(target, entry)));
  }
  return files;
}

function listRepositoryFiles(root: string): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return output
    .split("\0")
    .filter((name) => name.length > 0)
    .map((name) => join(root, name));
}

export function collectInputs(root: string, targets: readonly string[]): ScanInput[] {
  const files =
    targets.length > 0
      ? targets.flatMap((target) => expandPath(target))
      : listRepositoryFiles(root);
  const inputs: ScanInput[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue; // tracked but deleted in the working tree
    const buffer = readFileSync(file);
    if (isBinary(buffer)) continue;
    inputs.push({ path: relative(root, file) || file, content: buffer.toString("utf8") });
  }
  return inputs;
}

function main(): number {
  const root = process.cwd();
  const findings = scanForSecrets(collectInputs(root, process.argv.slice(2)));
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line} matches secret rule "${finding.rule}"`);
  }
  if (findings.length > 0) {
    console.error(
      `Secret scan failed: ${findings.length} potential secret(s) found (values not shown).`,
    );
    return 1;
  }
  console.log("Secret scan passed.");
  return 0;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
