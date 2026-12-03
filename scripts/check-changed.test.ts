import { describe, expect, it } from "vitest";
import { planChecks } from "./check-changed.ts";

const labels = (files: string[]): string[] => planChecks(files).map((step) => step.label);

describe("Changed_Files_Check planning", () => {
  it("plans nothing when no files changed", () => {
    expect(planChecks([])).toEqual([]);
  });

  it("scopes eslint, prettier and related tests to the changed files", () => {
    const steps = planChecks(["scripts/check-hooks.ts", "README.md"]);
    const byLabel = Object.fromEntries(steps.map((step) => [step.label, step.args]));
    expect(byLabel["eslint"]).toEqual([
      "exec",
      "eslint",
      "--no-warn-ignored",
      "scripts/check-hooks.ts",
    ]);
    expect(byLabel["prettier"]).toContain("README.md");
    expect(byLabel["vitest related"]).toContain("scripts/check-hooks.ts");
    expect(byLabel["vitest related"]).not.toContain("README.md");
  });

  it("skips eslint and tests for files that are not source code", () => {
    expect(labels(["README.md", "supabase/migrations/20250101000000_x.sql"])).toEqual(["prettier"]);
  });

  it("typechecks only the owning project for a scripts change", () => {
    expect(labels(["scripts/check-hooks.ts"])).toEqual([
      "eslint",
      "prettier",
      "vitest related",
      "typecheck scripts",
    ]);
  });

  it("typechecks only the web app for a web change", () => {
    expect(labels(["apps/web/app/page.tsx"])).toContain("typecheck apps/web");
    expect(labels(["apps/web/app/page.tsx"])).not.toContain("typecheck (all projects)");
  });

  it("runs both research projects plus the Deno check and tests for a research change", () => {
    const result = labels(["supabase/functions/research/domain/x.ts"]);
    expect(result).toEqual(
      expect.arrayContaining([
        "typecheck research (tsconfig.core.json)",
        "typecheck research (tsconfig.json)",
        "deno check",
        "deno test",
      ]),
    );
    expect(result).not.toContain("typecheck apps/web");
  });

  it("runs the full typecheck when shared contracts or the base config change", () => {
    for (const file of ["packages/contracts/src/env.ts", "tsconfig.base.json", "package.json"]) {
      const result = labels([file]);
      expect(result).toContain("typecheck (all projects)");
      expect(result).not.toContain("typecheck apps/web");
    }
  });

  it("drops entries that could be read as command-line options", () => {
    expect(planChecks(["--fix", "scripts/check-hooks.ts"]).flatMap((s) => s.args)).not.toContain(
      "--fix",
    );
  });
});
