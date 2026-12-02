import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkMigrationDirectory,
  checkMigrationSql,
  type DataLosingStatementType,
} from "./check-migration-safety.ts";

// Property 4: Migration safety marker detection.
// Validates: Requirements 7.6, 7.9, 7.11

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = (name: string): string => join(here, "__fixtures__", name);
const scriptPath = join(here, "check-migration-safety.ts");

const cases: ReadonlyArray<readonly [string, DataLosingStatementType]> = [
  ["drop-table", "DROP TABLE"],
  ["drop-column", "DROP COLUMN"],
  ["alter-column-type", "ALTER COLUMN TYPE"],
  ["truncate", "TRUNCATE"],
  ["delete-without-where", "DELETE without WHERE"],
];

function check(dir: string, file: string) {
  return checkMigrationSql(
    readFileSync(join(fixtureDir(dir), `${file}.sql`), "utf8"),
    `${file}.sql`,
  );
}

function runCli(dir: string) {
  return spawnSync(process.execPath, [scriptPath, fixtureDir(dir)], { encoding: "utf8" });
}

describe("checkMigrationSql", () => {
  describe.each(cases)("%s", (file, statementType) => {
    it("fails without a marker", () => {
      const violations = check("migrations-unmarked", file);
      expect(violations).toHaveLength(1);
      expect(violations[0]?.statementType).toBe(statementType);
    });

    it("passes with a valid marker", () => {
      expect(check("migrations-marked", file)).toEqual([]);
    });

    it("fails when the marker description is empty", () => {
      const violations = check("migrations-empty-marker", file);
      expect(violations).toHaveLength(1);
      expect(violations[0]?.statementType).toBe(statementType);
    });
  });

  it("passes a non-destructive-only migration", () => {
    expect(check("migrations-safe", "0001_safe")).toEqual([]);
  });

  it("accepts the preserve marker kind", () => {
    const sql = "-- data-safety: preserve rows copied to archive\nTRUNCATE public.items;\n";
    expect(checkMigrationSql(sql, "m.sql")).toEqual([]);
  });

  it("does not let a marker cover a later statement", () => {
    const sql = "-- data-safety: backup done\nTRUNCATE public.a;\n\nDROP TABLE public.b;\n";
    const violations = checkMigrationSql(sql, "m.sql");
    expect(violations.map((v) => v.statementType)).toEqual(["DROP TABLE"]);
    expect(violations[0]?.line).toBe(4);
  });
});

describe("checkMigrationDirectory", () => {
  it("reports one violation per unmarked file", () => {
    expect(checkMigrationDirectory(fixtureDir("migrations-unmarked"))).toHaveLength(cases.length);
    expect(checkMigrationDirectory(fixtureDir("migrations-empty-marker"))).toHaveLength(
      cases.length,
    );
  });

  it("reports none for marked and safe directories", () => {
    expect(checkMigrationDirectory(fixtureDir("migrations-marked"))).toEqual([]);
    expect(checkMigrationDirectory(fixtureDir("migrations-safe"))).toEqual([]);
  });
});

describe("CLI exit code", () => {
  it.each(["migrations-unmarked", "migrations-empty-marker"])("exits 1 for %s", (dir) => {
    const result = runCli(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("data-safety");
  });

  it.each(["migrations-marked", "migrations-safe"])("exits 0 for %s", (dir) => {
    expect(runCli(dir).status).toBe(0);
  });

  it("exits 2 for a missing directory", () => {
    expect(runCli("does-not-exist").status).toBe(2);
  });
});
