/**
 * Migration_Safety_Check.
 *
 * Scans SQL migrations for data-losing statements and requires each one to be
 * preceded by a marker comment:
 *
 *   -- data-safety: backup <non-empty description>
 *   -- data-safety: preserve <non-empty description>
 *
 * The marker must be in the comment block immediately above the statement
 * (blank lines between the block and the statement are allowed).
 *
 * Run: node scripts/check-migration-safety.ts [migrationsDir]
 * (Node >= 22.18 strips types natively; only erasable TypeScript syntax is used.)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DataLosingStatementType =
  "DROP TABLE" | "DROP COLUMN" | "ALTER COLUMN TYPE" | "TRUNCATE" | "DELETE without WHERE";

export interface MigrationViolation {
  readonly file: string;
  readonly statementType: DataLosingStatementType;
  /** 1-based line of the offending keyword. */
  readonly line: number;
}

const MARKER_PATTERN = /^--\s*data-safety:\s*(?:backup|preserve)\s+\S.*$/i;

/**
 * Replaces comments, string literals, quoted identifiers, and dollar-quoted
 * bodies with spaces, preserving newlines and string length so offsets and line
 * numbers still map onto the original text.
 */
function maskNonCode(sql: string): string {
  const out = sql.split("");
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to && k < out.length; k++) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "-" && next === "-") {
      let end = sql.indexOf("\n", i);
      if (end === -1) end = sql.length;
      blank(i, end);
      i = end;
    } else if (ch === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      const end = close === -1 ? sql.length : close + 2;
      blank(i, end);
      i = end;
    } else if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2; // doubled quote is an escape
            continue;
          }
          break;
        }
        j++;
      }
      blank(i, j + 1);
      i = j + 1;
    } else if (ch === "$") {
      const tag = /^\$[A-Za-z_]*[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      const opener = tag?.[0];
      if (opener !== undefined) {
        const close = sql.indexOf(opener, i + opener.length);
        const end = close === -1 ? sql.length : close + opener.length;
        blank(i, end);
        i = end;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return out.join("");
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset; k++) if (text[k] === "\n") line++;
  return line;
}

/** True when the comment block directly above `statementLine` holds a valid marker. */
function hasMarkerAbove(originalLines: readonly string[], statementLine: number): boolean {
  let idx = statementLine - 2; // zero-based index of the line above the statement
  while (idx >= 0 && (originalLines[idx] ?? "").trim() === "") idx--;
  while (idx >= 0) {
    const text = (originalLines[idx] ?? "").trim();
    if (!text.startsWith("--")) return false;
    if (MARKER_PATTERN.test(text)) return true;
    idx--;
  }
  return false;
}

interface Finding {
  readonly statementType: DataLosingStatementType;
  readonly offset: number;
}

function detect(statement: string, baseOffset: number): Finding[] {
  const findings: Finding[] = [];
  const add = (statementType: DataLosingStatementType, index: number): void => {
    findings.push({ statementType, offset: baseOffset + index });
  };
  const head = /^\s*(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i.exec(statement);
  const headKeyword = head?.[1]?.toUpperCase().replace(/\s+/g, " ");
  const headIndex = head ? head[0].search(/\S/) : 0;

  if (headKeyword === "DROP TABLE") add("DROP TABLE", headIndex);
  else if (headKeyword === "TRUNCATE") add("TRUNCATE", headIndex);
  else if (headKeyword === "DELETE FROM" && !/\bWHERE\b/i.test(statement)) {
    add("DELETE without WHERE", headIndex);
  }

  for (const m of statement.matchAll(/\bDROP\s+COLUMN\b/gi)) add("DROP COLUMN", m.index);
  // Without schema knowledge a type change cannot be proven widening, so every
  // ALTER COLUMN ... TYPE is treated as potentially narrowing.
  for (const m of statement.matchAll(/\bALTER\s+(?:COLUMN\s+)?\S+\s+(?:SET\s+DATA\s+)?TYPE\b/gi)) {
    if (/^\s*ALTER\s+TABLE\b/i.test(statement)) add("ALTER COLUMN TYPE", m.index);
  }
  return findings;
}

export function checkMigrationSql(sql: string, fileName: string): MigrationViolation[] {
  const masked = maskNonCode(sql);
  const originalLines = sql.split("\n");
  const violations: MigrationViolation[] = [];

  let start = 0;
  while (start < masked.length) {
    let end = masked.indexOf(";", start);
    if (end === -1) end = masked.length;
    const statement = masked.slice(start, end);
    const firstCode = statement.search(/\S/);
    if (firstCode !== -1) {
      const statementLine = lineAt(masked, start + firstCode);
      if (!hasMarkerAbove(originalLines, statementLine)) {
        for (const finding of detect(statement, start)) {
          violations.push({
            file: fileName,
            statementType: finding.statementType,
            line: lineAt(masked, finding.offset),
          });
        }
      }
    }
    start = end + 1;
  }
  return violations;
}

export function checkMigrationDirectory(directory: string): MigrationViolation[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return files.flatMap((name) =>
    checkMigrationSql(readFileSync(join(directory, name), "utf8"), name),
  );
}

export function formatViolation(violation: MigrationViolation): string {
  return `${violation.file}: ${violation.statementType} at line ${violation.line} has no data-safety marker (add "-- data-safety: backup|preserve <description>" directly above it)`;
}

function main(argv: readonly string[]): number {
  const defaultDir = resolve(fileURLToPath(new URL("../supabase/migrations", import.meta.url)));
  const directory = resolve(argv[0] ?? defaultDir);
  try {
    if (!statSync(directory).isDirectory()) throw new Error("not a directory");
  } catch {
    console.error(
      `check-migration-safety: cannot read migrations directory ${basename(directory)}`,
    );
    return 2;
  }
  const violations = checkMigrationDirectory(directory);
  for (const violation of violations) console.error(formatViolation(violation));
  return violations.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
