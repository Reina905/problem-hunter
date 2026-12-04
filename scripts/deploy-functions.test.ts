/**
 * Tests for scripts/deploy-functions.mjs.
 * Validates: Requirements 33.2, 33.12
 *
 * Only the pure helpers and `prepareDeployment` run, against a temporary
 * repository tree. The Supabase CLI is never invoked.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

interface Entry {
  name: string;
  source: string;
}
interface DeployModule {
  APPLICATION_ROUTES: string[];
  FIRST_STAGE_FUNCTION: string;
  importsSharedCode(source: string): boolean;
  computeRedeploymentSet(entries: Entry[]): string[];
  orderStages(set: string[]): string[][];
  parseProjectRef(raw: string | null | undefined): string;
  prepareDeployment(input: { argv: string[]; repoRoot: string }): {
    projectRef: string;
    stages: string[][];
  };
}

const scriptPath = resolve(import.meta.dirname, "deploy-functions.mjs");
const deploy = (await import(/* @vite-ignore */ scriptPath)) as DeployModule;

const VALID_REF = "abcdefghij0123456789";

describe("importsSharedCode", () => {
  it.each([
    [`import { a } from "../_shared/cors.ts";`, true],
    [`import { a } from '../research/mod.ts';`, true],
    [`import "../_shared/side-effect.ts";`, true],
    [`export * from "../research/x.ts";`, true],
    [`import { a } from "./local.ts";`, false],
    [`import { a } from "npm:zod";`, false],
    [`import { a } from "../other-function/mod.ts";`, false],
    [``, false],
  ])("classifies %j as %s", (source, expected) => {
    expect(deploy.importsSharedCode(source)).toBe(expected);
  });
});

describe("computeRedeploymentSet", () => {
  it("returns only importing functions, sorted", () => {
    const set = deploy.computeRedeploymentSet([
      { name: "zeta", source: `import x from "../_shared/a.ts";` },
      { name: "plain", source: `Deno.serve(() => new Response("ok"));` },
      { name: "alpha", source: `import x from "../research/b.ts";` },
    ]);
    expect(set).toEqual(["alpha", "zeta"]);
  });

  it("returns an empty set for no entries", () => {
    expect(deploy.computeRedeploymentSet([])).toEqual([]);
  });
});

describe("orderStages", () => {
  it("deploys research-library alone in stage 1", () => {
    const [stage1] = deploy.orderStages(["alpha"]);
    expect(stage1).toEqual([deploy.FIRST_STAGE_FUNCTION]);
    expect(deploy.FIRST_STAGE_FUNCTION).toBe("research-library");
  });

  it("puts the other routes in fixed order, then redeployed functions alphabetically, without duplicates", () => {
    const stage2 =
      deploy.orderStages(["zeta", "research-save", "alpha", "research-library"])[1] ?? [];
    expect(stage2).toEqual([
      "research-save",
      "generate-specification",
      "export-kiro-spec",
      "alpha",
      "zeta",
    ]);
    expect(new Set(stage2).size).toBe(stage2.length);
  });

  it("does not mutate the input set", () => {
    const input = ["b", "a"];
    deploy.orderStages(input);
    expect(input).toEqual(["b", "a"]);
  });
});

describe("parseProjectRef", () => {
  it("accepts a 20-character lowercase alphanumeric ref and trims whitespace", () => {
    expect(deploy.parseProjectRef(`${VALID_REF}\n`)).toBe(VALID_REF);
  });

  it.each([
    "",
    "   ",
    "short",
    "ABCDEFGHIJ0123456789",
    `${VALID_REF}x`,
    "abc/../defghij012345",
    null,
    undefined,
  ])("rejects %j", (raw) => {
    expect(() => deploy.parseProjectRef(raw)).toThrow(/valid project reference/);
  });
});

describe("prepareDeployment", () => {
  let root: string;

  function writeFunction(name: string, source: string): void {
    const dir = join(root, "supabase", "functions", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.ts"), source);
  }

  function writeRef(value: string): void {
    mkdirSync(join(root, "supabase", ".temp"), { recursive: true });
    writeFileSync(join(root, "supabase", ".temp", "project-ref"), value);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "deploy-functions-"));
    for (const route of deploy.APPLICATION_ROUTES) {
      writeFunction(route, `import x from "../_shared/a.ts";`);
    }
    writeFunction("cache-stats", `import x from "../research/b.ts";`);
    writeFunction("standalone", `Deno.serve(() => new Response("ok"));`);
    // A directory without index.ts and a shared dir are ignored.
    mkdirSync(join(root, "supabase", "functions", "_shared"), { recursive: true });
    writeRef(`${VALID_REF}\n`);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses without --confirm", () => {
    expect(() => deploy.prepareDeployment({ argv: [], repoRoot: root })).toThrow(/--confirm/);
    expect(() => deploy.prepareDeployment({ argv: ["--stage", "1"], repoRoot: root })).toThrow(
      /--confirm/,
    );
  });

  it("refuses when the project reference file is missing", () => {
    rmSync(join(root, "supabase", ".temp"), { recursive: true });
    expect(() => deploy.prepareDeployment({ argv: ["--confirm"], repoRoot: root })).toThrow(
      /project-ref is missing/,
    );
  });

  it("refuses an invalid project reference", () => {
    writeRef("not-a-ref");
    expect(() => deploy.prepareDeployment({ argv: ["--confirm"], repoRoot: root })).toThrow(
      /valid project reference/,
    );
  });

  it.each([["3"], ["abc"], [undefined]])("refuses --stage %s", (value) => {
    const argv = value === undefined ? ["--confirm", "--stage"] : ["--confirm", "--stage", value];
    expect(() => deploy.prepareDeployment({ argv, repoRoot: root })).toThrow(
      /--stage must be 1 or 2/,
    );
  });

  it("refuses when an Application route is missing", () => {
    rmSync(join(root, "supabase", "functions", "export-kiro-spec"), { recursive: true });
    expect(() => deploy.prepareDeployment({ argv: ["--confirm"], repoRoot: root })).toThrow(
      /export-kiro-spec/,
    );
  });

  it("plans both stages in order without --stage", () => {
    const plan = deploy.prepareDeployment({ argv: ["--confirm"], repoRoot: root });
    expect(plan.projectRef).toBe(VALID_REF);
    expect(plan.stages).toEqual([
      ["research-library"],
      ["research-save", "generate-specification", "export-kiro-spec", "cache-stats"],
    ]);
    expect(plan.stages.flat()).not.toContain("standalone");
  });

  it("selects a single stage with --stage", () => {
    const first = deploy.prepareDeployment({ argv: ["--confirm", "--stage", "1"], repoRoot: root });
    expect(first.stages).toEqual([["research-library"]]);
    const second = deploy.prepareDeployment({
      argv: ["--stage", "2", "--confirm"],
      repoRoot: root,
    });
    expect(second.stages).toHaveLength(1);
    expect(second.stages[0]).not.toContain("research-library");
  });
});

describe("CLI entry point", () => {
  it("exits non-zero without --confirm before invoking any CLI", () => {
    const result = spawnSync(process.execPath, [scriptPath], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing to deploy without --confirm.");
  });
});
