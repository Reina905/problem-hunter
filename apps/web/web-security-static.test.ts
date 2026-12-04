import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Static security checks for the Web_App (Requirement 32 criteria 2, 3, and 6).
// Rules are pure functions of (relative path, source) so negative fixtures can
// prove each one fails when violated.

const WEB_ROOT = __dirname;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next"]);
const SOURCE_PATTERN = /\.(ts|tsx|js|mjs|css)$/;
// Generated declaration files (next-env.d.ts) carry documentation links and ship no code.
const TEST_PATTERN = /(\.test\.(ts|tsx)|\.d\.ts)$/;
const PROXY_PREFIX = "app/api/ph/";

interface SourceFile {
  readonly path: string;
  readonly source: string;
}

function collectSourceFiles(directory: string): SourceFile[] {
  const files: SourceFile[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...collectSourceFiles(absolute));
    } else if (SOURCE_PATTERN.test(entry.name) && !TEST_PATTERN.test(entry.name)) {
      files.push({
        path: relative(WEB_ROOT, absolute).split(sep).join("/"),
        source: readFileSync(absolute, "utf8"),
      });
    }
  }
  return files;
}

function parse(path: string, source: string): ts.SourceFile {
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

// --- Rule: route handlers only under app/api/ph/ ------------------------------

const ROUTE_FILE = /(^|\/)(route|middleware|proxy)\.(ts|tsx|js|mjs)$/;

export function findMisplacedRouteHandlers(files: readonly SourceFile[]): string[] {
  return files
    .filter(({ path }) => ROUTE_FILE.test(path) && !path.startsWith(PROXY_PREFIX))
    .map(({ path }) => `${path}: route handler outside ${PROXY_PREFIX}`);
}

// --- Rule: no Server Action ---------------------------------------------------

export function findServerActions({ path, source }: SourceFile): string[] {
  if (!/\.(ts|tsx|js|mjs)$/.test(path)) return [];
  const violations: string[] = [];
  walk(parse(path, source), (node) => {
    if (
      ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) &&
      node.expression.text === "use server"
    ) {
      violations.push(`${path}: "use server" directive`);
    }
  });
  return violations;
}

// --- Rule: no server-side reads of cookies, headers, or the user session -------

const SERVER_ONLY_CALLS = new Set(["cookies", "headers", "draftMode"]);
const SESSION_MEMBERS = new Set(["getSession", "getUser", "getClaims"]);

function hasUseClientDirective(sourceFile: ts.SourceFile): boolean {
  for (const statement of sourceFile.statements) {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
      if (statement.expression.text === "use client") return true;
    } else {
      break;
    }
  }
  return false;
}

/** Checks server code (everything outside the Credential_Proxy and without "use client"). */
export function findServerContextReads({ path, source }: SourceFile): string[] {
  if (path.startsWith(PROXY_PREFIX) || !/\.(ts|tsx)$/.test(path)) return [];
  const sourceFile = parse(path, source);
  const violations: string[] = [];
  const isClient = hasUseClientDirective(sourceFile);
  walk(sourceFile, (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "next/headers"
    ) {
      violations.push(`${path}: imports next/headers`);
    }
    if (!ts.isCallExpression(node) || isClient) return;
    const callee = node.expression;
    if (ts.isIdentifier(callee) && SERVER_ONLY_CALLS.has(callee.text)) {
      violations.push(`${path}: calls ${callee.text}() in server code`);
    }
    if (ts.isPropertyAccessExpression(callee) && SESSION_MEMBERS.has(callee.name.text)) {
      violations.push(`${path}: reads the user session (${callee.name.text}) in server code`);
    }
  });
  return violations;
}

// --- Rule: inline style values are code constants -----------------------------

/**
 * Identifiers that may appear inside an inline `style` value because they are
 * derived from code tables or loop indices, never from a response. Each entry
 * names the file and the reason.
 */
const STYLE_IDENTIFIER_ALLOW_LIST: Readonly<Record<string, readonly string[]>> = {
  // `entry` is a row of KIND_MARKERS, a constant table.
  "components/labels/KindMarker.tsx": ["entry"],
  // `entry` is a row of STANCE_MARKERS, a constant table in the same file.
  "features/evidence/EvidenceExplorer.tsx": ["entry"],
  // `progress` is a fraction computed from the fixed stage module list.
  "components/assembly-line/AssemblyLine.tsx": ["progress"],
  // `index` is the position of a word of the PRINCIPLE constant.
  "features/landing/LandingPage.tsx": ["index"],
};

function isConstantExpression(
  expression: ts.Expression,
  allowedIdentifiers: ReadonlySet<string>,
): boolean {
  if (
    ts.isStringLiteralLike(expression) ||
    ts.isNumericLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)) {
    return isConstantExpression(expression.expression, allowedIdentifiers);
  }
  if (ts.isPrefixUnaryExpression(expression)) {
    return isConstantExpression(expression.operand, allowedIdentifiers);
  }
  if (ts.isBinaryExpression(expression)) {
    return (
      isConstantExpression(expression.left, allowedIdentifiers) &&
      isConstantExpression(expression.right, allowedIdentifiers)
    );
  }
  if (ts.isTemplateExpression(expression)) {
    return expression.templateSpans.every((span) =>
      isConstantExpression(span.expression, allowedIdentifiers),
    );
  }
  if (ts.isIdentifier(expression)) return allowedIdentifiers.has(expression.text);
  if (ts.isPropertyAccessExpression(expression)) {
    return isConstantExpression(expression.expression, allowedIdentifiers);
  }
  return false;
}

export function findNonConstantInlineStyles(
  { path, source }: SourceFile,
  allowList: Readonly<Record<string, readonly string[]>> = STYLE_IDENTIFIER_ALLOW_LIST,
): string[] {
  if (!path.endsWith(".tsx")) return [];
  const allowed = new Set(allowList[path] ?? []);
  const violations: string[] = [];
  walk(parse(path, source), (node) => {
    if (!ts.isJsxAttribute(node) || node.name.getText() !== "style") return;
    const initializer = node.initializer;
    const expression =
      initializer && ts.isJsxExpression(initializer) ? initializer.expression : undefined;
    const object = expression && ts.isAsExpression(expression) ? expression.expression : expression;
    if (!object || !ts.isObjectLiteralExpression(object)) {
      violations.push(`${path}: style is not an object literal`);
      return;
    }
    for (const property of object.properties) {
      if (
        !ts.isPropertyAssignment(property) ||
        !isConstantExpression(property.initializer, allowed)
      ) {
        violations.push(`${path}: non-constant style value \`${property.getText()}\``);
      }
    }
  });
  return violations;
}

// --- Rule: no third-party host ------------------------------------------------

// XML namespace identifiers are names, not network destinations.
const NAMESPACE_URLS = new Set(["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"]);
const HOST_REFERENCE = /(?:https?:)?\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?[^\s"'`)<>]*/gi;

// Exemption (Requirement 44 criterion 2): the footer's constant repository link is a
// user-navigated anchor href, never a network fetch. It is allowed as exactly this URL
// in exactly this file; every other host, and this URL in any other file, stays rejected.
const FOOTER_REPOSITORY_LINK_PATH = "lib/product-links.ts";
const FOOTER_REPOSITORY_LINK_URL = "https://github.com/Reina905/problem-hunter";

export function findThirdPartyHosts({ path, source }: SourceFile): string[] {
  const violations: string[] = [];
  for (const [index, line] of source.split("\n").entries()) {
    for (const match of line.matchAll(HOST_REFERENCE)) {
      const start = match.index ?? 0;
      // Skip `//` that starts a line comment rather than a protocol-relative URL.
      if (match[0].startsWith("//") && line.slice(0, start).trim() === "") continue;
      if (
        match[0].startsWith("//") &&
        /\S\s*$/.test(line.slice(0, start)) &&
        !/["'`(=]\s*$/.test(line.slice(0, start))
      )
        continue;
      if (NAMESPACE_URLS.has(match[0])) continue;
      if (path === FOOTER_REPOSITORY_LINK_PATH && match[0] === FOOTER_REPOSITORY_LINK_URL) continue;
      violations.push(`${path}:${index + 1}: references host ${match[0]}`);
    }
  }
  return violations;
}

// --- Application of the rules -------------------------------------------------

const files = collectSourceFiles(WEB_ROOT);

describe("Web_App static security checks (Requirement 32)", () => {
  it("scans a non-trivial set of source files", () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.some(({ path }) => path === "app/api/ph/[route]/route.ts")).toBe(true);
  });

  it("keeps route handlers only under app/api/ph/ (32.2)", () => {
    expect(findMisplacedRouteHandlers(files)).toEqual([]);
  });

  it("contains no Server Action (32.2)", () => {
    expect(files.flatMap(findServerActions)).toEqual([]);
  });

  it("reads no cookies, request headers, or user session in server code (32.2)", () => {
    expect(files.flatMap(findServerContextReads)).toEqual([]);
  });

  it("sets inline style only from code constants (32.6)", () => {
    expect(files.flatMap((file) => findNonConstantInlineStyles(file))).toEqual([]);
  });

  it("references no third-party host in any source file (32.3)", () => {
    expect(files.flatMap(findThirdPartyHosts)).toEqual([]);
  });
});

describe("static security rules fail on violations", () => {
  it("flags a route handler outside app/api/ph/", () => {
    expect(
      findMisplacedRouteHandlers([
        { path: "app/api/other/route.ts", source: "" },
        { path: "app/api/ph/[route]/route.ts", source: "" },
      ]),
    ).toHaveLength(1);
  });

  it("flags a use server directive", () => {
    const source = `"use server";\nexport async function save() {}\n`;
    expect(findServerActions({ path: "app/actions.ts", source })).toHaveLength(1);
    expect(
      findServerActions({
        path: "app/a.ts",
        source: `export async function save() { "use server"; }\n`,
      }),
    ).toHaveLength(1);
  });

  it("flags cookies(), headers(), and session reads in server code only", () => {
    const server = `import { cookies } from "next/headers";\nexport default async function Page() { const c = await cookies(); return null; }\n`;
    expect(findServerContextReads({ path: "app/page.tsx", source: server }).length).toBe(2);
    const session = `export default async function L() { await supabase.auth.getSession(); return null; }\n`;
    expect(findServerContextReads({ path: "app/layout.tsx", source: session })).toHaveLength(1);
    const client = `"use client";\nexport function A() { void supabase.auth.getSession(); return null; }\n`;
    expect(findServerContextReads({ path: "features/auth/A.tsx", source: client })).toEqual([]);
    expect(findServerContextReads({ path: "app/api/ph/_proxy/x.ts", source: server })).toEqual([]);
  });

  it("flags inline style values that come from data", () => {
    const bad = `export const A = ({ item }: { item: { color: string } }) => <i style={{ color: item.color }} />;\n`;
    expect(findNonConstantInlineStyles({ path: "features/x/A.tsx", source: bad })).toHaveLength(1);
    const spread = `export const B = ({ s }: { s: object }) => <i style={s} />;\n`;
    expect(findNonConstantInlineStyles({ path: "features/x/B.tsx", source: spread })).toHaveLength(
      1,
    );
    const good =
      'export const C = () => <i style={{ gap: "1rem", width: `${2}px`, opacity: 0.5 }} />;\n';
    expect(findNonConstantInlineStyles({ path: "features/x/C.tsx", source: good })).toEqual([]);
  });

  it("flags third-party hosts but not namespaces or comments", () => {
    expect(
      findThirdPartyHosts({ path: "a.ts", source: `fetch("https://api.example.com/x");\n` }),
    ).toHaveLength(1);
    expect(
      findThirdPartyHosts({ path: "a.css", source: `@import url(//fonts.googleapis.com/css);\n` }),
    ).toHaveLength(1);
    expect(
      findThirdPartyHosts({
        path: "a.tsx",
        source: `const ns = "http://www.w3.org/2000/svg"; // see https://example.org\n`,
      }).length,
    ).toBe(1);
    expect(findThirdPartyHosts({ path: "a.ts", source: `// plain comment\n` })).toEqual([]);
  });

  it("allows only the footer repository link, in lib/product-links.ts only", () => {
    const link = `export const L = { repository: "https://github.com/Reina905/problem-hunter" };\n`;
    expect(findThirdPartyHosts({ path: "lib/product-links.ts", source: link })).toEqual([]);
    // Same URL in another file.
    expect(findThirdPartyHosts({ path: "components/shell/Footer.tsx", source: link })).toHaveLength(
      1,
    );
    // Another GitHub URL, or a longer path on the same repository, in the exempt file.
    const other = `export const L = { repository: "https://github.com/someone/else" };\n`;
    expect(findThirdPartyHosts({ path: "lib/product-links.ts", source: other })).toHaveLength(1);
    const longer = `export const L = "https://github.com/Reina905/problem-hunter/issues";\n`;
    expect(findThirdPartyHosts({ path: "lib/product-links.ts", source: longer })).toHaveLength(1);
    // A different host in the exempt file.
    expect(
      findThirdPartyHosts({
        path: "lib/product-links.ts",
        source: `export const X = "https://api.example.com/x";\n`,
      }),
    ).toHaveLength(1);
  });
});
