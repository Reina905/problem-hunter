import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Web_Architecture_Test (Requirements 1.2, 1.9, 21.7, 32.2). Scans the AST of
// every non-test source file under apps/web, so comments and strings that merely
// mention a forbidden name never match: only import statements, call expressions,
// property accesses, and string literals in code position do.

const webDir = dirname(fileURLToPath(import.meta.url));

const ALLOWED_STORAGE_KEYS: ReadonlySet<string> = new Set([
  "ph-theme",
  "ph-ownership",
  "ph-pending-save",
]);
const ANONYMOUS_COOKIE_NAME = "ph_anon";
const ANONYMOUS_HEADER = "x-anonymous-credential";
const SUPABASE_CLIENT_MODULE = "lib/supabase-client.ts";
const THEME_BOOTSTRAP_COMPONENT = "components/theme/ThemeBootstrap.tsx";
const PROXY_PREFIX = "app/api/ph/";
// Provider SDK packages (and scoped families) that only the backend may use.
const PROVIDER_SDKS: readonly string[] = [
  "@google/genai",
  "@google/generative-ai",
  "@google-cloud/vertexai",
  "@tavily/core",
  "tavily",
  "openai",
  "@anthropic-ai/sdk",
];
const DATABASE_DRIVERS: readonly string[] = ["pg", "pg-native", "postgres", "postgres.js"];
// `.from(` is the Supabase query builder. These platform constructors have a
// `from` factory that is unrelated to the database.
const NON_DATABASE_FROM_RECEIVERS: ReadonlySet<string> = new Set([
  "Array",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
]);
const NODE_BUILTINS: ReadonlySet<string> = new Set(builtinModules.map((name) => name));

export type RuleId =
  | "forbidden-import"
  | "lucide-import-location"
  | "lucide-import-form"
  | "database-from"
  | "create-client"
  | "document-cookie"
  | "anonymous-credential-reference"
  | "storage-key"
  | "dangerously-set-inner-html"
  | "inner-html"
  | "eval"
  | "new-function"
  | "process-env";

export interface Violation {
  readonly file: string;
  readonly rule: RuleId;
  readonly line: number;
}

const LUCIDE_MODULE = "lucide-react";
const ICON_COMPONENT_FILE = "components/icons/Icon.tsx";

function isLucideModule(specifier: string): boolean {
  return specifier === LUCIDE_MODULE || specifier.startsWith(`${LUCIDE_MODULE}/`);
}

/** True for `import { A, B } from "lucide-react"` and `export { A } from "lucide-react"`. */
function isNamedLucideImport(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    return (
      clause !== undefined &&
      clause.name === undefined &&
      clause.namedBindings !== undefined &&
      ts.isNamedImports(clause.namedBindings)
    );
  }
  if (ts.isExportDeclaration(node)) {
    return node.exportClause !== undefined && ts.isNamedExports(node.exportClause);
  }
  // import("lucide-react"), require("lucide-react"), import x = require(...), import type
  return false;
}

/** Server-side files run in Node, not the browser, so Node built-ins are allowed there. */
function isServerFile(file: string): boolean {
  return file.startsWith("app/api/") || file === "next.config.ts";
}

function isForbiddenModule(specifier: string, file: string): boolean {
  if (/^\.{1,2}\//.test(specifier)) {
    const resolved = posix.normalize(posix.join(posix.dirname(file), specifier));
    // Anything that climbs out of apps/web (../../..) can reach supabase/.
    return resolved.startsWith("../") && /(^|\/)supabase\//.test(resolved);
  }
  if (/(^|\/)supabase\//.test(specifier)) return true;
  const matches = (name: string): boolean => specifier === name || specifier.startsWith(`${name}/`);
  if (PROVIDER_SDKS.some(matches) || DATABASE_DRIVERS.some(matches)) return true;
  if (isServerFile(file)) return false;
  const bare = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
  return (
    specifier.startsWith("node:") ||
    NODE_BUILTINS.has(bare) ||
    NODE_BUILTINS.has(bare.split("/")[0] ?? "")
  );
}

/** Resolves a storage key argument to its literal value, or null when it is not a constant. */
function resolveKey(
  node: ts.Expression | undefined,
  constants: ReadonlyMap<string, string>,
): string | null {
  if (node === undefined) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isIdentifier(node)) return constants.get(node.text) ?? null;
  return null;
}

/** Collects top-level `const NAME = "literal"` declarations of one source file. */
export function collectStringConstants(file: string, text: string): Map<string, string> {
  const constants = new Map<string, string>();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const initializer = declaration.initializer;
      if (ts.isIdentifier(declaration.name) && initializer && ts.isStringLiteralLike(initializer)) {
        constants.set(declaration.name.text, initializer.text);
      }
    }
  }
  return constants;
}

export function scanSource(
  file: string,
  text: string,
  constants: ReadonlyMap<string, string> = new Map(),
): Violation[] {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const violations: Violation[] = [];
  const outsideProxy = !file.startsWith(PROXY_PREFIX);
  const report = (node: ts.Node, rule: RuleId): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push({ file, rule, line: line + 1 });
  };
  const checkModule = (node: ts.Node, specifier: string): void => {
    if (isForbiddenModule(specifier, file)) report(node, "forbidden-import");
    if (isLucideModule(specifier)) {
      if (file !== ICON_COMPONENT_FILE) report(node, "lucide-import-location");
      // Only named imports keep the bundle tree-shakable and the icon set auditable.
      if (specifier !== LUCIDE_MODULE || !isNamedLucideImport(node)) {
        report(node, "lucide-import-form");
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      checkModule(node, node.moduleSpecifier.text);
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      checkModule(node, node.moduleReference.expression.text);
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      if (ts.isStringLiteralLike(node.argument.literal))
        checkModule(node, node.argument.literal.text);
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const first = node.arguments[0];
      // import("x") and require("x")
      if (
        (callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && callee.text === "require")) &&
        first !== undefined &&
        ts.isStringLiteralLike(first)
      ) {
        checkModule(node, first.text);
      }
      if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text;
        if (name === "from") {
          const receiver = callee.expression;
          const safe = ts.isIdentifier(receiver) && NON_DATABASE_FROM_RECEIVERS.has(receiver.text);
          if (!safe) report(node, "database-from");
        }
        if (name === "createClient" && file !== SUPABASE_CLIENT_MODULE)
          report(node, "create-client");
        if (name === "eval") report(node, "eval");
        if (name === "getItem" || name === "setItem" || name === "removeItem") {
          const key = resolveKey(first, constants);
          if (key === null || !ALLOWED_STORAGE_KEYS.has(key)) report(node, "storage-key");
        }
      }
      if (ts.isIdentifier(callee)) {
        if (callee.text === "createClient" && file !== SUPABASE_CLIENT_MODULE) {
          report(node, "create-client");
        }
        if (callee.text === "eval") report(node, "eval");
        if (callee.text === "Function") report(node, "new-function");
      }
    }

    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "Function") report(node, "new-function");
    }

    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const member = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : null;
      if (member === "cookie") {
        const target = node.expression.getText(source);
        if (/^(window\.|globalThis\.)?document$/.test(target)) report(node, "document-cookie");
      }
      if (member === "innerHTML" || member === "outerHTML") report(node, "inner-html");
      if (member === "dangerouslySetInnerHTML" && file !== THEME_BOOTSTRAP_COMPONENT) {
        report(node, "dangerously-set-inner-html");
      }
    }

    // `dangerouslySetInnerHTML` as a JSX attribute or an object key (createElement).
    if (
      (ts.isJsxAttribute(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      node.name.getText(source) === "dangerouslySetInnerHTML" &&
      file !== THEME_BOOTSTRAP_COMPONENT
    ) {
      report(node, "dangerously-set-inner-html");
    }

    if (ts.isStringLiteralLike(node) && outsideProxy) {
      const lowered = node.text.toLowerCase();
      if (
        node.text === ANONYMOUS_COOKIE_NAME ||
        lowered === ANONYMOUS_HEADER ||
        (lowered.includes(ANONYMOUS_HEADER) && !ts.isImportDeclaration(node.parent))
      ) {
        report(node, "anonymous-credential-reference");
      }
    }

    // process.env: only NEXT_PUBLIC_* literal names and NODE_ENV may be read.
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "process" &&
      node.name.text === "env"
    ) {
      const parent = node.parent;
      let name: string | null = null;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        name = parent.name.text;
      } else if (
        ts.isElementAccessExpression(parent) &&
        parent.expression === node &&
        ts.isStringLiteralLike(parent.argumentExpression)
      ) {
        name = parent.argumentExpression.text;
      }
      if (name === null || !(name === "NODE_ENV" || name.startsWith("NEXT_PUBLIC_"))) {
        report(node, "process-env");
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

function listSourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listSourceFiles(path));
    else if (/\.(ts|tsx|mjs|js|jsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      if (!entry.name.endsWith(".d.ts")) files.push(path);
    }
  }
  return files;
}

function scanApplication(): Violation[] {
  const entries = listSourceFiles(webDir).map((path) => ({
    file: relative(webDir, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));
  // Storage keys are usually named constants imported from another module.
  const constants = new Map<string, string>();
  for (const { file, text } of entries) {
    for (const [name, value] of collectStringConstants(file, text)) constants.set(name, value);
  }
  return entries.flatMap(({ file, text }) => scanSource(file, text, constants));
}

describe("Web_Architecture_Test: apps/web source", () => {
  it("has no forbidden import, call, storage key, or environment read", () => {
    const violations = scanApplication();
    expect(violations.map((v) => `${v.file}:${v.line} ${v.rule}`)).toEqual([]);
  });
});

describe("Web_Architecture_Test: negative fixtures (each rule fails when violated)", () => {
  const rulesFor = (file: string, text: string): RuleId[] =>
    scanSource(file, text, collectStringConstants(file, text)).map((v) => v.rule);

  const cases: ReadonlyArray<readonly [string, RuleId, string, string]> = [
    [
      "supabase/ module (relative)",
      "forbidden-import",
      "features/a/A.ts",
      'import { x } from "../../../../supabase/functions/_shared/x.ts";',
    ],
    [
      "supabase/ module (bare)",
      "forbidden-import",
      "features/a/A.ts",
      'import { x } from "supabase/functions/x";',
    ],
    [
      "provider SDK",
      "forbidden-import",
      "lib/a.ts",
      'import { GoogleGenAI } from "@google/genai";',
    ],
    [
      "tavily SDK (dynamic import)",
      "forbidden-import",
      "lib/a.ts",
      'const m = await import("@tavily/core");',
    ],
    ["pg", "forbidden-import", "lib/a.ts", 'import pg from "pg";'],
    [
      "lucide-react import outside the Icon_Component",
      "lucide-import-location",
      "features/a/A.tsx",
      'import { Sun } from "lucide-react";',
    ],
    [
      "lucide-react namespace import",
      "lucide-import-form",
      "components/icons/Icon.tsx",
      'import * as Lucide from "lucide-react";',
    ],
    [
      "lucide-react default import",
      "lucide-import-form",
      "components/icons/Icon.tsx",
      'import Lucide from "lucide-react";',
    ],
    [
      "lucide-react/dynamic import",
      "lucide-import-form",
      "components/icons/Icon.tsx",
      'import { DynamicIcon } from "lucide-react/dynamic";',
    ],
    [
      "lucide-react dynamic import()",
      "lucide-import-form",
      "components/icons/Icon.tsx",
      'const m = await import("lucide-react");',
    ],
    [
      "Node built-in in client code",
      "forbidden-import",
      "features/a/A.tsx",
      'import { readFileSync } from "node:fs";',
    ],
    [
      "bare Node built-in in client code",
      "forbidden-import",
      "hooks/a.ts",
      'const fs = require("fs");',
    ],
    [
      ".from(",
      "database-from",
      "lib/a.ts",
      'const rows = client.from("research_sessions").select();',
    ],
    [
      "createClient outside the Supabase client module",
      "create-client",
      "features/a/A.ts",
      "const c = createClient(url, key);",
    ],
    ["document.cookie read", "document-cookie", "lib/a.ts", "const c = document.cookie;"],
    ["document.cookie write", "document-cookie", "lib/a.ts", 'document.cookie = "a=b";'],
    [
      "Anonymous_Cookie name outside the proxy",
      "anonymous-credential-reference",
      "lib/a.ts",
      'const n = "ph_anon";',
    ],
    [
      "x-anonymous-credential outside the proxy",
      "anonymous-credential-reference",
      "lib/a.ts",
      'const h = { "X-Anonymous-Credential": "x" };',
    ],
    [
      "unlisted localStorage key",
      "storage-key",
      "lib/a.ts",
      'window.localStorage.setItem("draft", "x");',
    ],
    ["unlisted sessionStorage key", "storage-key", "lib/a.ts", 'sessionStorage.getItem("draft");'],
    ["non-constant storage key", "storage-key", "lib/a.ts", "storage.removeItem(someKey);"],
    [
      "dangerouslySetInnerHTML outside ThemeBootstrap",
      "dangerously-set-inner-html",
      "features/a/A.tsx",
      "const A = () => <div dangerouslySetInnerHTML={{ __html: h }} />;",
    ],
    ["innerHTML", "inner-html", "lib/a.ts", 'el.innerHTML = "<b>x</b>";'],
    ["eval", "eval", "lib/a.ts", 'eval("1+1");'],
    ["new Function", "new-function", "lib/a.ts", 'const f = new Function("return 1");'],
    [
      "process.env non-public name",
      "process-env",
      "lib/a.ts",
      "const k = process.env.PRIVATE_TOKEN;",
    ],
    ["process.env dynamic read", "process-env", "lib/a.ts", "const k = process.env[name];"],
    ["process.env whole object", "process-env", "lib/a.ts", "const all = { ...process.env };"],
  ];

  it.each(cases)("%s", (_label, rule, file, text) => {
    expect(rulesFor(file, text)).toContain(rule);
  });

  it("allows the sanctioned exceptions", () => {
    const allowed: ReadonlyArray<readonly [string, string]> = [
      [
        "lib/supabase-client.ts",
        'import { createClient } from "@supabase/supabase-js"; createClient(a, b);',
      ],
      [
        "components/theme/ThemeBootstrap.tsx",
        "const A = () => <script dangerouslySetInnerHTML={{ __html: s }} />;",
      ],
      [
        "app/api/ph/_proxy/anonymous-cookie.ts",
        'const n = "ph_anon"; const h = "x-anonymous-credential";',
      ],
      ["app/api/ph/_proxy/proxy.ts", 'import { x } from "node:crypto";'],
      ["components/icons/Icon.tsx", 'import { Moon, Sun } from "lucide-react";'],
      [
        "lib/a.ts",
        'localStorage.getItem("ph-theme"); sessionStorage.setItem("ph-ownership", "x");',
      ],
      ["lib/a.ts", 'const KEY = "ph-pending-save"; storage.removeItem(KEY);'],
      [
        "lib/a.ts",
        "const a = Array.from(list); const e = process.env.NODE_ENV; const u = process.env.NEXT_PUBLIC_X;",
      ],
      [
        "lib/a.ts",
        '// document.cookie, eval(1), "ph_anon" and .from( in a comment\nconst s = "plain";',
      ],
    ];
    for (const [file, text] of allowed) expect(rulesFor(file, text)).toEqual([]);
  });
});
