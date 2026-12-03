// Architecture_Test: statically scans import specifiers in domain/ and application/.
// node:fs and node:path are used only in this file, never in domain/ or application/.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Validates: Requirements 1.1, 1.5, 2.1, 2.2, 2.5, 2.6 */

const researchRoot = dirname(fileURLToPath(import.meta.url));

type Layer = "domain" | "application";

interface SourceFile {
  /** Path relative to the research root, with forward slashes. */
  readonly path: string;
  readonly text: string;
}

interface Violation {
  readonly file: string;
  readonly rule: string;
  readonly detail: string;
}

const NODE_BUILTINS = new Set([
  "assert",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "dns",
  "domain",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "querystring",
  "readline",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
]);

const FORBIDDEN_PACKAGE_PATTERNS: readonly RegExp[] = [
  /^next($|\/)/,
  /^react($|\/)/,
  /^react-dom($|\/)/,
  /^@supabase\//,
  /^@google\//,
  /^@google-cloud\//,
  /^@tavily\//,
  /^tavily($|\/)/,
  /^openai($|\/)/,
  /^@anthropic-ai\//,
  /^jsr:@supabase\//,
  /^npm:@supabase\//,
];

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Extracts every static, side-effect, re-export and dynamic import specifier. */
export function extractSpecifiers(text: string): string[] {
  const code = stripComments(text);
  const specifiers: string[] = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?[^;'"`]*?\sfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) specifiers.push(specifier);
    }
  }
  return specifiers;
}

function usesDenoGlobal(text: string): boolean {
  return /(^|[^.\w$])Deno\b/.test(stripComments(text));
}

function layerOf(path: string): Layer | null {
  if (path.startsWith("domain/")) return "domain";
  if (path.startsWith("application/")) return "application";
  return null;
}

function isTestFile(path: string): boolean {
  return path.endsWith(".test.ts");
}

function resolveRelative(fromPath: string, specifier: string): string {
  const joined = join(dirname(fromPath), specifier).split(sep).join("/");
  return joined;
}

function forbiddenImportReason(specifier: string): string | null {
  if (specifier.startsWith("node:")) return "node: import";
  if (NODE_BUILTINS.has(specifier.split("/")[0] ?? "")) return "bare Node built-in import";
  if (FORBIDDEN_PACKAGE_PATTERNS.some((pattern) => pattern.test(specifier))) {
    return "framework or provider SDK import";
  }
  return null;
}

/** Layer rules apply to production files only; tests may import testing/. */
export function scanLayerRules(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isTestFile(file.path)) continue;
    const layer = layerOf(file.path);
    if (layer === null) continue;
    if (usesDenoGlobal(file.text)) {
      violations.push({ file: file.path, rule: "no-deno", detail: "Deno global" });
    }
    for (const specifier of extractSpecifiers(file.text)) {
      const reason = forbiddenImportReason(specifier);
      if (reason !== null) {
        violations.push({
          file: file.path,
          rule: "no-runtime-coupling",
          detail: `${reason}: ${specifier}`,
        });
        continue;
      }
      if (!specifier.startsWith(".")) continue;
      const target = resolveRelative(file.path, specifier);
      const forbiddenTargets =
        layer === "domain" ? ["application/", "infra/", "testing/"] : ["infra/", "testing/"];
      for (const prefix of forbiddenTargets) {
        if (target.startsWith(prefix)) {
          violations.push({
            file: file.path,
            rule: `${layer}-must-not-import-${prefix.slice(0, -1)}`,
            detail: specifier,
          });
        }
      }
    }
  }
  return violations;
}

/** Every relative import in domain/ and application/ (tests included) needs a .ts extension. */
export function scanExtensions(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    for (const specifier of extractSpecifiers(file.text)) {
      if (specifier.startsWith(".") && !specifier.endsWith(".ts")) {
        violations.push({
          file: file.path,
          rule: "relative-import-needs-ts-extension",
          detail: specifier,
        });
      }
    }
  }
  return violations;
}

/** Returns one representative cycle per strongly connected back edge found, among production files. */
export function findCycles(files: readonly SourceFile[]): string[][] {
  const graph = new Map<string, string[]>();
  for (const file of files) {
    if (isTestFile(file.path) || layerOf(file.path) === null) continue;
    const edges = extractSpecifiers(file.text)
      .filter((specifier) => specifier.startsWith(".") && specifier.endsWith(".ts"))
      .map((specifier) => resolveRelative(file.path, specifier));
    graph.set(file.path, edges);
  }
  const cycles: string[][] = [];
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (node: string): void => {
    state.set(node, "visiting");
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      const nextState = state.get(next);
      if (nextState === "visiting") {
        cycles.push([...stack.slice(stack.indexOf(next)), next]);
      } else if (nextState === undefined) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, "done");
  };
  for (const node of graph.keys()) {
    if (!state.has(node)) visit(node);
  }
  return cycles;
}

function collectFiles(layer: Layer): SourceFile[] {
  const results: SourceFile[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".ts")) {
        results.push({
          path: relative(researchRoot, full).split(sep).join("/"),
          text: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(resolve(researchRoot, layer));
  return results;
}

const files: SourceFile[] = [...collectFiles("domain"), ...collectFiles("application")];

describe("Architecture_Test: repository scan", () => {
  it("scans a non-empty set of domain and application files", () => {
    expect(files.some((file) => file.path.startsWith("domain/"))).toBe(true);
    expect(files.some((file) => file.path.startsWith("application/"))).toBe(true);
  });

  it("has no framework, provider SDK, Node, or Deno coupling and respects layer direction", () => {
    expect(scanLayerRules(files)).toEqual([]);
  });

  it("has no circular imports among domain and application modules", () => {
    expect(findCycles(files)).toEqual([]);
  });

  it("uses a .ts extension on every relative import", () => {
    expect(scanExtensions(files)).toEqual([]);
  });
});

describe("Architecture_Test: negative checks on in-memory samples", () => {
  const sample = (path: string, text: string): SourceFile[] => [{ path, text }];
  const rules = (violations: Violation[]): string[] => violations.map((v) => v.rule);

  it.each([
    ["next", 'import { NextResponse } from "next/server";'],
    ["react", 'import { useState } from "react";'],
    ["@supabase", 'import { createClient } from "@supabase/supabase-js";'],
    ["provider SDK", 'import { GoogleGenAI } from "@google/genai";'],
    ["node:", 'import { readFileSync } from "node:fs";'],
    ["bare Node built-in", 'import { join } from "path";'],
  ])("flags a %s import", (_name, text) => {
    expect(rules(scanLayerRules(sample("domain/x.ts", text)))).toContain("no-runtime-coupling");
    expect(rules(scanLayerRules(sample("application/x.ts", text)))).toContain(
      "no-runtime-coupling",
    );
  });

  it("flags the Deno global but not the word in a comment", () => {
    expect(rules(scanLayerRules(sample("domain/x.ts", "const v = Deno.env.get('A');")))).toContain(
      "no-deno",
    );
    expect(
      scanLayerRules(sample("domain/x.ts", "// Deno is not used here\nexport const a = 1;")),
    ).toEqual([]);
  });

  it("flags domain importing application, infra, or testing", () => {
    expect(
      rules(scanLayerRules(sample("domain/x.ts", 'import { a } from "../application/errors.ts";'))),
    ).toContain("domain-must-not-import-application");
    expect(
      rules(scanLayerRules(sample("domain/x.ts", 'import { a } from "../infra/db.ts";'))),
    ).toContain("domain-must-not-import-infra");
    expect(
      rules(scanLayerRules(sample("domain/x.ts", 'import { a } from "../testing/clock.ts";'))),
    ).toContain("domain-must-not-import-testing");
  });

  it("flags application importing infra or testing but allows domain", () => {
    expect(
      rules(
        scanLayerRules(
          sample("application/use-cases/x.ts", 'import { a } from "../../infra/db.ts";'),
        ),
      ),
    ).toContain("application-must-not-import-infra");
    expect(
      rules(scanLayerRules(sample("application/x.ts", 'import { a } from "../testing/clock.ts";'))),
    ).toContain("application-must-not-import-testing");
    expect(
      scanLayerRules(sample("application/x.ts", 'import { a } from "../domain/lifecycle.ts";')),
    ).toEqual([]);
  });

  it("does not apply layer rules to test files, but flags the same import in production files", () => {
    const text = 'import { a } from "../testing/clock.ts";';
    expect(scanLayerRules(sample("application/x.test.ts", text))).toEqual([]);
    expect(scanLayerRules(sample("application/x.ts", text))).not.toEqual([]);
  });

  it("detects re-exports and dynamic imports", () => {
    expect(extractSpecifiers('export * from "../infra/a.ts"; export { b } from "./b.ts";')).toEqual(
      ["../infra/a.ts", "./b.ts"],
    );
    expect(extractSpecifiers('const m = await import("node:fs");')).toEqual(["node:fs"]);
    expect(extractSpecifiers('import type { A } from "./a.ts";\nimport "./side.ts";')).toEqual([
      "./a.ts",
      "./side.ts",
    ]);
  });

  it("flags a circular import", () => {
    const cyclic: SourceFile[] = [
      { path: "domain/a.ts", text: 'import { b } from "./b.ts";' },
      { path: "domain/b.ts", text: 'import { c } from "../application/c.ts";' },
      { path: "application/c.ts", text: 'import { a } from "../domain/a.ts";' },
    ];
    expect(findCycles(cyclic)).toHaveLength(1);
    expect(findCycles([cyclic[0]!, { path: "domain/b.ts", text: "export const b = 1;" }])).toEqual(
      [],
    );
  });

  it("flags a relative import without a .ts extension", () => {
    expect(
      rules(scanExtensions(sample("domain/x.ts", 'import { a } from "./lifecycle";'))),
    ).toContain("relative-import-needs-ts-extension");
    expect(
      rules(scanExtensions(sample("domain/x.ts", 'import { a } from "./lifecycle.js";'))),
    ).toContain("relative-import-needs-ts-extension");
    expect(scanExtensions(sample("domain/x.ts", 'import { a } from "./lifecycle.ts";'))).toEqual(
      [],
    );
  });
});
