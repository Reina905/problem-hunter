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

const PROVIDER_HOST_LITERALS = [
  "generativelanguage.googleapis.com",
  "api.tavily.com",
  "api.worldbank.org",
] as const;
const PROVIDER_KEY_NAMES = ["LLM_API_KEY", "SEARCH_API_KEY"] as const;

/**
 * The one application file allowed to name the credential variables: it maps the already
 * validated ProviderEnv fields to ProviderConfiguration and reads no environment itself.
 * Host literals and fetch remain forbidden in it.
 *
 * Matched by exact relative path only (Set.has), never by pattern or prefix. It must name
 * LLM_API_KEY and SEARCH_API_KEY because toProviderConfiguration maps the validated ProviderEnv
 * fields (env.LLM_API_KEY, env.SEARCH_API_KEY) into ProviderConfiguration.
 */
const KEY_NAME_ALLOWED_FILES: ReadonlySet<string> = new Set(["application/provider-settings.ts"]);

const FETCH_CALL_PATTERN = /(^|[^.\w$])fetch\s*\(/;
const GLOBAL_FETCH_PATTERN = /\bglobalThis\s*\.\s*fetch\b/;

/** Provider coupling in production domain/ and application/ files: fetch, provider hosts, credential names. */
export function scanProviderCoupling(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isTestFile(file.path) || layerOf(file.path) === null) continue;
    if (FETCH_CALL_PATTERN.test(file.text) || GLOBAL_FETCH_PATTERN.test(file.text)) {
      violations.push({
        file: file.path,
        rule: "no-fetch",
        detail: "fetch call or globalThis.fetch",
      });
    }
    for (const host of PROVIDER_HOST_LITERALS) {
      if (file.text.includes(host)) {
        violations.push({ file: file.path, rule: "no-provider-host", detail: host });
      }
    }
    if (KEY_NAME_ALLOWED_FILES.has(file.path)) continue;
    for (const name of PROVIDER_KEY_NAMES) {
      if (file.text.includes(name)) {
        violations.push({ file: file.path, rule: "no-provider-credential-name", detail: name });
      }
    }
  }
  return violations;
}

/** Adapters read no environment variable and reach the network only through http-client.ts. */
export function scanAdapterRules(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!file.path.startsWith("infra/providers/") || isTestFile(file.path)) continue;
    const code = stripComments(file.text);
    if (/\bprocess\s*\.\s*env\b/.test(code) || /\bDeno\s*\.\s*env\b/.test(code)) {
      violations.push({ file: file.path, rule: "no-env-read", detail: "process.env or Deno.env" });
    }
    if (
      !file.path.endsWith("/http-client.ts") &&
      (FETCH_CALL_PATTERN.test(code) || GLOBAL_FETCH_PATTERN.test(code))
    ) {
      violations.push({
        file: file.path,
        rule: "no-global-fetch",
        detail: "global fetch outside http-client.ts",
      });
    }
  }
  return violations;
}

function collectProviderFiles(): SourceFile[] {
  const directory = resolve(researchRoot, "infra/providers");
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => ({
      path: `infra/providers/${entry.name}`,
      text: readFileSync(join(directory, entry.name), "utf8"),
    }));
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

  it("has no provider host, fetch, or credential-name coupling in domain and application", () => {
    expect(scanProviderCoupling(files)).toEqual([]);
  });

  it("keeps adapters free of environment reads and global fetch", () => {
    const providerFiles = collectProviderFiles();
    expect(providerFiles.some((file) => file.path === "infra/providers/http-client.ts")).toBe(true);
    expect(scanAdapterRules(providerFiles)).toEqual([]);
  });
});

describe("Architecture_Test: provider coupling negative checks", () => {
  const sample = (path: string, text: string): SourceFile[] => [{ path, text }];
  const rules = (violations: Violation[]): string[] => violations.map((v) => v.rule);

  it.each([
    ["fetch call", "const r = await fetch(url);", "no-fetch"],
    ["globalThis.fetch", "const f = globalThis.fetch;", "no-fetch"],
    [
      "Gemini host",
      'const u = "https://generativelanguage.googleapis.com/v1";',
      "no-provider-host",
    ],
    ["Tavily host", 'const u = "https://api.tavily.com/search";', "no-provider-host"],
    ["World Bank host", 'const u = "https://api.worldbank.org/v2";', "no-provider-host"],
    ["LLM key name", "const k = env.LLM_API_KEY;", "no-provider-credential-name"],
    ["search key name", "const k = env.SEARCH_API_KEY;", "no-provider-credential-name"],
  ])("flags %s in domain and application", (_name, text, rule) => {
    expect(rules(scanProviderCoupling(sample("domain/x.ts", text)))).toContain(rule);
    expect(rules(scanProviderCoupling(sample("application/x.ts", text)))).toContain(rule);
  });

  it("ignores test files and unrelated identifiers", () => {
    expect(scanProviderCoupling(sample("application/x.test.ts", "fetch(u); LLM_API_KEY"))).toEqual(
      [],
    );
    expect(scanProviderCoupling(sample("application/x.ts", "prefetch(u); a.fetch(u);"))).toEqual(
      [],
    );
  });

  it("allows credential names only in application/provider-settings.ts", () => {
    const text = "apiKey: env.LLM_API_KEY";
    expect(scanProviderCoupling(sample("application/provider-settings.ts", text))).toEqual([]);
    expect(scanProviderCoupling(sample("application/other.ts", text))).not.toEqual([]);
    for (const path of [
      "application/provider-settings.ts.bak",
      "application/sub/provider-settings.ts",
    ]) {
      expect(rules(scanProviderCoupling(sample(path, text)))).toContain(
        "no-provider-credential-name",
      );
    }
  });

  it("flags env reads and global fetch in adapters, but allows fetch in http-client.ts", () => {
    expect(
      rules(scanAdapterRules(sample("infra/providers/a.ts", "const k = process.env.X;"))),
    ).toContain("no-env-read");
    expect(
      rules(scanAdapterRules(sample("infra/providers/a.ts", 'const k = Deno.env.get("X");'))),
    ).toContain("no-env-read");
    expect(rules(scanAdapterRules(sample("infra/providers/a.ts", "await fetch(u);")))).toContain(
      "no-global-fetch",
    );
    expect(
      rules(scanAdapterRules(sample("infra/providers/a.ts", "const f = globalThis.fetch;"))),
    ).toContain("no-global-fetch");
    expect(scanAdapterRules(sample("infra/providers/http-client.ts", "await fetch(u);"))).toEqual(
      [],
    );
    expect(
      scanAdapterRules(sample("infra/providers/a.test.ts", "process.env.X; fetch(u);")),
    ).toEqual([]);
    expect(scanAdapterRules(sample("infra/providers/a.ts", "// no process.env here"))).toEqual([]);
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

// ---------------------------------------------------------------------------
// Task 15.1: runtime-coupling words, stage-contract shape, mod.ts surface, Web_App boundary.
// ---------------------------------------------------------------------------

const FORBIDDEN_CODE_WORDS: readonly { readonly rule: string; readonly pattern: RegExp }[] = [
  { rule: "no-supabase-js", pattern: /@supabase\/supabase-js/ },
  { rule: "no-pgmq", pattern: /pgmq/i },
  { rule: "no-node-prefix", pattern: /\bnode:/ },
];

/** Comment-stripped text scan for forbidden runtime words in production domain/application files. */
export function scanForbiddenWords(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isTestFile(file.path) || layerOf(file.path) === null) continue;
    const code = stripComments(file.text);
    for (const { rule, pattern } of FORBIDDEN_CODE_WORDS) {
      if (pattern.test(code)) violations.push({ file: file.path, rule, detail: String(pattern) });
    }
    if (usesDenoGlobal(file.text)) {
      violations.push({ file: file.path, rule: "no-deno", detail: "Deno reference" });
    }
  }
  return violations;
}

/** Returns the declared `name: type` members of `interface <name> { ... }` (top-level members only). */
export function declaredMembers(
  text: string,
  interfaceName: string,
): { readonly name: string; readonly type: string }[] {
  const code = stripComments(text);
  const start = code.search(new RegExp(`\\binterface\\s+${interfaceName}\\b[^{]*\\{`));
  if (start < 0) return [];
  const open = code.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = code.slice(open + 1, end);
  const members: { name: string; type: string }[] = [];
  let level = 0;
  let current = "";
  const flush = (): void => {
    const match = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*([:(<][\s\S]*)$/.exec(current);
    if (match?.[1] !== undefined) members.push({ name: match[1], type: (match[2] ?? "").trim() });
    current = "";
  };
  for (const ch of body) {
    if ("{([<".includes(ch)) level += 1;
    if ("})]>".includes(ch)) level -= 1;
    if ((ch === ";" || ch === "\n") && level <= 0) {
      if (ch === ";" || !/[:|&=,]\s*$/.test(current)) flush();
      else current += ch;
      level = Math.max(level, 0);
    } else current += ch;
  }
  flush();
  return members;
}

const FORBIDDEN_MEMBER_NAME =
  /^(db|database|sql|client|supabase\w*|pg\w*|repo|repository|repositories|owner\w*|principal|credential\w*|secret\w*|apiKey)$|Repository$|Client$/i;
const FORBIDDEN_MEMBER_TYPE =
  /SupabaseClient|Repository|Principal|\bOwner\b|CacheProvider|LLMProvider|Gemini|Tavily|WorldBank|HttpClient|createClient|\bPool(Client)?\b(?!.*Research)/;

/** Stage contract members must be Facade-typed ports, never raw adapters, clients, or identities. */
export function scanStageContract(text: string): Violation[] {
  const violations: Violation[] = [];
  for (const interfaceName of ["StageContext", "StageServices"]) {
    const members = declaredMembers(text, interfaceName);
    if (members.length === 0) {
      violations.push({
        file: interfaceName,
        rule: "stage-contract-missing",
        detail: "no members",
      });
    }
    for (const member of members) {
      if (FORBIDDEN_MEMBER_NAME.test(member.name) || FORBIDDEN_MEMBER_TYPE.test(member.type)) {
        violations.push({
          file: interfaceName,
          rule: "stage-contract-exposes-forbidden-member",
          detail: `${member.name}${member.type.slice(0, 40)}`,
        });
      }
    }
  }
  return violations;
}

/** mod.ts must not export from, or import, anything under testing/. */
export function scanModSurface(text: string): Violation[] {
  return extractSpecifiers(text)
    .filter((specifier) => /(^|\/)testing(\/|$)/.test(specifier))
    .map((specifier) => ({ file: "mod.ts", rule: "mod-exports-testing", detail: specifier }));
}

/** Web_App may reach workspace code only through @problem-hunter/contracts. */
export function scanWebBoundary(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isTestFile(file.path)) continue;
    for (const specifier of extractSpecifiers(file.text)) {
      let reason: string | null = null;
      if (specifier.startsWith(".")) {
        const target = join(dirname(file.path), specifier).split(sep).join("/");
        if (target.startsWith("..")) reason = "relative import leaves apps/web";
      } else if (
        specifier.startsWith("@problem-hunter/") &&
        specifier !== "@problem-hunter/contracts" &&
        !specifier.startsWith("@problem-hunter/contracts/")
      ) {
        reason = "workspace package other than contracts";
      } else if (/supabase\/functions|\/research\/(domain|application|infra)\//.test(specifier)) {
        reason = "backend module import";
      }
      if (reason !== null) {
        violations.push({
          file: file.path,
          rule: "web-imports-only-contracts",
          detail: `${reason}: ${specifier}`,
        });
      }
    }
  }
  return violations;
}

function collectWebFiles(): SourceFile[] {
  const webRoot = resolve(researchRoot, "../../../apps/web");
  const results: SourceFile[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        results.push({
          path: relative(webRoot, full).split(sep).join("/"),
          text: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(webRoot);
  return results;
}

// ---------------------------------------------------------------------------
// Task 18.1: Evidence_Opportunities layering (Requirements 1.2, 1.3, 1.4, 1.8, 1.9).
// ---------------------------------------------------------------------------

function isAgentScope(path: string): boolean {
  return path.startsWith("application/agents/") || path.startsWith("domain/evidence/");
}

/** Provider_Port implementations (facades), infra/ modules, and in-memory doubles are all implementations. */
const IMPLEMENTATION_PREFIXES = ["infra/", "testing/", "application/facades/"] as const;

/**
 * Agent_Handlers, prompt modules, and domain/evidence modules (production files) must not import a
 * Provider_Port or store implementation, an infra/ module, a Supabase client, fetch, or an
 * environment accessor. Port interfaces under application/ports/ stay importable.
 */
export function scanAgentScopeRules(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (isTestFile(file.path) || !isAgentScope(file.path)) continue;
    const code = stripComments(file.text);
    for (const specifier of extractSpecifiers(file.text)) {
      if (/supabase/i.test(specifier)) {
        violations.push({
          file: file.path,
          rule: "agent-no-supabase-import",
          detail: specifier,
        });
      }
      if (!specifier.startsWith(".")) continue;
      const target = resolveRelative(file.path, specifier);
      if (IMPLEMENTATION_PREFIXES.some((prefix) => target.startsWith(prefix))) {
        violations.push({
          file: file.path,
          rule: "agent-no-implementation-import",
          detail: specifier,
        });
      }
    }
    if (FETCH_CALL_PATTERN.test(code) || GLOBAL_FETCH_PATTERN.test(code)) {
      violations.push({ file: file.path, rule: "agent-no-fetch", detail: "fetch" });
    }
    if (/\b(process|Deno)\s*\.\s*env\b|\bimport\s*\.\s*meta\s*\.\s*env\b/.test(code)) {
      violations.push({ file: file.path, rule: "agent-no-env-read", detail: "env accessor" });
    }
  }
  return violations;
}

describe("Architecture_Test: agent and evidence scope (repository scan)", () => {
  it("scans agent handlers, prompt modules, and domain/evidence modules", () => {
    const scoped = files.filter((file) => !isTestFile(file.path) && isAgentScope(file.path));
    expect(scoped.some((file) => file.path.startsWith("domain/evidence/"))).toBe(true);
    expect(scoped.some((file) => file.path.endsWith("/prompts.ts"))).toBe(true);
    expect(scoped.some((file) => file.path.endsWith("-research.ts"))).toBe(true);
    expect(scanAgentScopeRules(files)).toEqual([]);
  });
});

describe("Architecture_Test: agent and evidence scope negative checks", () => {
  const sample = (path: string, text: string): SourceFile[] => [{ path, text }];
  const rules = (violations: Violation[]): string[] => violations.map((v) => v.rule);
  const paths = [
    "application/agents/pain-hunter/x.ts",
    "application/agents/market-hunter/prompts.ts",
    "domain/evidence/x.ts",
  ];

  it.each([
    ["an infra module", "import { a } from '@@infra/supabase-evidence-store.ts';"],
    ["a testing double", "import { a } from '@@testing/in-memory-store.ts';"],
    ["a facade implementation", "import { a } from '@@application/facades/search-facade.ts';"],
    ["a Supabase client", 'import { createClient } from "@supabase/supabase-js";'],
    ["fetch", "const r = await fetch(u);"],
    ["globalThis.fetch", "const f = globalThis.fetch;"],
    ["process.env", "const k = process.env.X;"],
    ["Deno.env", 'const k = Deno.env.get("X");'],
  ])("flags %s", (_name, text) => {
    for (const path of paths) {
      // "@@" stands for the relative prefix that reaches the research root from this file.
      const up = relative(dirname(path), ".").split(sep).join("/");
      expect(scanAgentScopeRules(sample(path, text.replace("@@", `${up}/`)))).not.toEqual([]);
    }
  });

  it("names the violated rule", () => {
    expect(
      rules(
        scanAgentScopeRules(
          sample(paths[0]!, 'import { a } from "../../../infra/supabase-findings-store.ts";'),
        ),
      ),
    ).toContain("agent-no-implementation-import");
    expect(rules(scanAgentScopeRules(sample(paths[2]!, "await fetch(u);")))).toContain(
      "agent-no-fetch",
    );
  });

  it("allows port interfaces, domain imports, test files, comments, and other layers", () => {
    expect(
      scanAgentScopeRules(
        sample(
          paths[0]!,
          'import type { EvidenceStore } from "../../ports/evidence-store.ts";\nimport { a } from "../../../domain/evidence/scores.ts";\n// fetch(u) process.env',
        ),
      ),
    ).toEqual([]);
    expect(
      scanAgentScopeRules(sample("application/agents/x.test.ts", "fetch(u); process.env.X")),
    ).toEqual([]);
    expect(scanAgentScopeRules(sample("infra/x.ts", "fetch(u); process.env.X"))).toEqual([]);
    expect(scanAgentScopeRules(sample(paths[0]!, "prefetch(u); a.fetch(u);"))).toEqual([]);
  });

  it("flags a circular import inside application/agents", () => {
    const cyclic: SourceFile[] = [
      { path: "application/agents/a.ts", text: 'import { b } from "./b.ts";' },
      { path: "application/agents/b.ts", text: 'import { a } from "./a.ts";' },
    ];
    expect(findCycles(cyclic)).toHaveLength(1);
  });

  it("flags mod.ts exporting a testing/ module through any export form", () => {
    expect(rules(scanModSurface('export * from "./testing/in-memory-store.ts";'))).toContain(
      "mod-exports-testing",
    );
    expect(rules(scanModSurface('export type { A } from "./testing/types.ts";'))).toContain(
      "mod-exports-testing",
    );
  });
});

describe("Architecture_Test: pipeline boundaries (repository scan)", () => {
  it("has no @supabase/supabase-js, pgmq, node:, or Deno in domain and application code", () => {
    expect(scanForbiddenWords(files)).toEqual([]);
  });

  it("keeps StageContext and StageServices free of provider ports, clients, repositories, and identities", () => {
    const text = readFileSync(resolve(researchRoot, "application/ports/stage-handler.ts"), "utf8");
    expect(declaredMembers(text, "StageContext").map((m) => m.name)).toEqual([
      "sessionId",
      "configuration",
      "scopeLimits",
      "abortSignal",
      "attempt",
      "services",
    ]);
    expect(declaredMembers(text, "StageServices").map((m) => m.name)).toEqual([
      "search",
      "extraction",
      "analyze",
      "economicData",
      "researchPool",
      "concurrencyLimiter",
      "progress",
    ]);
    expect(scanStageContract(text)).toEqual([]);
  });

  it("exports nothing from testing/ in mod.ts", () => {
    expect(scanModSurface(readFileSync(resolve(researchRoot, "mod.ts"), "utf8"))).toEqual([]);
  });

  it("imports only @problem-hunter/contracts from the Web_App", () => {
    const webFiles = collectWebFiles();
    expect(webFiles.some((file) => file.path === "app/page.tsx")).toBe(true);
    expect(scanWebBoundary(webFiles)).toEqual([]);
  });
});

describe("Architecture_Test: pipeline boundary negative checks", () => {
  const sample = (path: string, text: string): SourceFile[] => [{ path, text }];
  const rules = (violations: Violation[]): string[] => violations.map((v) => v.rule);

  it.each([
    ["supabase-js", 'import { createClient } from "@supabase/supabase-js";', "no-supabase-js"],
    ["pgmq", "const q = 'pgmq.send';", "no-pgmq"],
    ["node:", 'import fs from "node:fs";', "no-node-prefix"],
    ["Deno", "const e = Deno.env;", "no-deno"],
  ])("flags %s in domain and application", (_name, text, rule) => {
    expect(rules(scanForbiddenWords(sample("domain/x.ts", text)))).toContain(rule);
    expect(rules(scanForbiddenWords(sample("application/x.ts", text)))).toContain(rule);
  });

  it("ignores forbidden words in comments and test files", () => {
    expect(
      scanForbiddenWords(sample("application/x.ts", "// pgmq message id\nexport const a = 1;")),
    ).toEqual([]);
    expect(scanForbiddenWords(sample("application/x.test.ts", "pgmq node:fs"))).toEqual([]);
  });

  const contract = (ctxExtra: string, servicesExtra: string): string => `
    export interface StageServices {
      readonly search: SearchProvider;
      readonly analyze: StageAnalyze;
      ${servicesExtra}
    }
    export interface StageContext {
      readonly sessionId: string;
      readonly services: StageServices;
      ${ctxExtra}
    }`;

  it("accepts a clean stage contract", () => {
    expect(scanStageContract(contract("", ""))).toEqual([]);
  });

  it.each([
    ["a database client in StageContext", "readonly db: SupabaseClient;", ""],
    ["a repository in StageServices", "", "readonly jobs: JobRepository;"],
    ["a Principal in StageContext", "readonly principal: Principal;", ""],
    ["an owner in StageContext", "readonly owner: Owner;", ""],
    ["a raw Gemini adapter in StageServices", "", "readonly llm: GeminiAdapter;"],
    ["a raw cache provider in StageServices", "", "readonly cache: CacheProvider;"],
    ["a member named client", "", "readonly client: unknown;"],
  ])("flags %s", (_name, ctxExtra, servicesExtra) => {
    expect(rules(scanStageContract(contract(ctxExtra, servicesExtra)))).toContain(
      "stage-contract-exposes-forbidden-member",
    );
  });

  it("flags a missing contract so the check cannot pass vacuously", () => {
    expect(rules(scanStageContract("export const a = 1;"))).toContain("stage-contract-missing");
  });

  it("flags mod.ts exporting from testing/", () => {
    expect(rules(scanModSurface('export { fakeClock } from "./testing/fake-clock.ts";'))).toContain(
      "mod-exports-testing",
    );
    expect(scanModSurface('export { systemClock } from "./infra/system-clock.ts";')).toEqual([]);
  });

  it("flags Web_App imports of backend code or other workspace packages", () => {
    expect(
      rules(
        scanWebBoundary(
          sample("app/a.ts", 'import { a } from "../../../supabase/functions/research/mod.ts";'),
        ),
      ),
    ).toContain("web-imports-only-contracts");
    expect(
      rules(scanWebBoundary(sample("app/a.ts", 'import a from "@problem-hunter/other";'))),
    ).toContain("web-imports-only-contracts");
    expect(
      scanWebBoundary(
        sample(
          "app/a.ts",
          'import { a } from "@problem-hunter/contracts";\nimport { b } from "./b.ts";',
        ),
      ),
    ).toEqual([]);
  });
});
