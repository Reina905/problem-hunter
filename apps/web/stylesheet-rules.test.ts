import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Stylesheet rules over the text of every `.css` file under `apps/web`.
 * Rules: no color literal outside `app/tokens.css`, transitions limited to the allowed properties,
 * and no `--color-stage-*` token as a `color` value.
 * The spacing rule (46.10) and the reduced-motion counterpart rule (47.5) are added by task 22.15.
 * **Validates: Requirements 41.6, 46.9, 47.1, 47.6, 3.1**
 */

const webDir = dirname(fileURLToPath(import.meta.url));
const TOKENS_FILE = "app/tokens.css";

export interface Declaration {
  readonly property: string;
  readonly value: string;
  /** Preludes (selectors and at-rules) of the enclosing blocks, outermost first. */
  readonly context: readonly string[];
}

/** Removes comments, keeping the length of nothing else; strings are left intact. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** Small tokenizer: yields every declaration with its block context. No CSS parser dependency. */
export function declarationsOf(text: string): Declaration[] {
  const source = stripComments(text);
  const result: Declaration[] = [];
  const preludes: string[] = [];
  let buffer = "";
  let parenDepth = 0;
  let quote: string | null = null;

  const flushDeclaration = (): void => {
    const colon = buffer.indexOf(":");
    if (preludes.length > 0 && colon > 0) {
      const property = buffer.slice(0, colon).trim().toLowerCase();
      const value = buffer.slice(colon + 1).trim();
      if (property !== "" && !/\s/.test(property)) {
        result.push({ property, value, context: [...preludes] });
      }
    }
    buffer = "";
  };

  for (const char of source) {
    if (quote !== null) {
      buffer += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
    } else if (char === "(") {
      parenDepth += 1;
      buffer += char;
    } else if (char === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      buffer += char;
    } else if (parenDepth > 0) {
      buffer += char;
    } else if (char === "{") {
      preludes.push(buffer.trim());
      buffer = "";
    } else if (char === ";") {
      flushDeclaration();
    } else if (char === "}") {
      flushDeclaration();
      preludes.pop();
    } else {
      buffer += char;
    }
  }
  return result;
}

/* ---------- Rule 1: no color literal outside tokens.css (Requirement 41.6) ---------- */

const NAMED_COLORS = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown " +
    "burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
    "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid " +
    "darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
    "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro " +
    "ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow " +
    "lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
    "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
    "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab " +
    "orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru " +
    "pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
    "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
  ).split(" "),
);
const COLOR_FUNCTIONS =
  /\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;

/** Properties whose value is never a color keyword even when it spells one (font names, custom idents). */
const NON_COLOR_PROPERTIES = new Set([
  "font-family",
  "font",
  "animation-name",
  "content",
  "grid-area",
]);

export function colorLiteralViolations(file: string, text: string): string[] {
  if (file === TOKENS_FILE) return [];
  const violations: string[] = [];
  for (const { property, value } of declarationsOf(text)) {
    if (NON_COLOR_PROPERTIES.has(property)) continue;
    // Drop strings, url(...) and custom-property names inside var(...) before looking for literals.
    const cleaned = value
      .replace(/(["'])(?:(?!\1).)*\1/g, " ")
      .replace(/url\([^)]*\)/gi, " ")
      .replace(/var\(\s*--[\w-]+/g, "var(");
    const found: string[] = [];
    for (const match of cleaned.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) found.push(match[0]);
    const fn = COLOR_FUNCTIONS.exec(cleaned);
    if (fn) found.push(fn[0]);
    for (const word of cleaned.toLowerCase().match(/(?<![\w-])[a-z]+(?![\w(-])/g) ?? []) {
      if (NAMED_COLORS.has(word)) found.push(word);
    }
    if (found.length > 0)
      violations.push(`${file}: ${property}: ${value} (color literal ${found.join(", ")})`);
  }
  return violations;
}

/* ---------- Rule 2: transition properties (Requirement 46.9) ---------- */

const ALLOWED_TRANSITION_PROPERTIES = new Set([
  "transform",
  "opacity",
  "color",
  "background-color",
  "border-color",
  "box-shadow",
]);
/**
 * Line-draw and SVG paint transitions never change layout. Requirement 5 criterion 3 requires the
 * `stroke-dashoffset` line draw, and the assembly line modules change `fill` and `stroke` by state.
 */
const SVG_PAINT_EXCEPTIONS = new Set(["stroke-dashoffset", "fill", "stroke"]);
const TRANSITION_KEYWORDS = new Set([
  "none",
  "initial",
  "inherit",
  "unset",
  "revert",
  "revert-layer",
]);

/** Names the properties that a `transition` or `transition-property` value transitions. */
export function transitionedProperties(property: string, value: string): string[] {
  const topLevel = value
    .replace(/\([^)]*\)/g, "(")
    .replace(/!\s*important/gi, "")
    .toLowerCase();
  if (property === "transition-property") {
    return topLevel
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
  }
  return topLevel
    .split(",")
    .map((layer) => layer.trim().split(/\s+/)[0] ?? "")
    .filter((part) => part !== "")
    .filter((part) => !/^[\d.]/.test(part)); // a layer that starts with a duration names no property
}

export function transitionViolations(file: string, text: string): string[] {
  const violations: string[] = [];
  for (const { property, value } of declarationsOf(text)) {
    if (property !== "transition" && property !== "transition-property") continue;
    for (const name of transitionedProperties(property, value)) {
      if (TRANSITION_KEYWORDS.has(name)) continue;
      if (ALLOWED_TRANSITION_PROPERTIES.has(name) || SVG_PAINT_EXCEPTIONS.has(name)) continue;
      violations.push(`${file}: ${property}: ${value} (transitions "${name}")`);
    }
  }
  return violations;
}

/* ---------- Rule 3: no stage token as a text color (Requirement 47.6) ---------- */

export function stageColorTextViolations(file: string, text: string): string[] {
  if (file === TOKENS_FILE) return [];
  return declarationsOf(text)
    .filter(({ property, value }) => property === "color" && /--color-stage-/.test(value))
    .map(({ value }) => `${file}: color: ${value} (stage token used as a text color)`);
}

/* ---------- Scan of the real stylesheets ---------- */

function cssFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name.startsWith("."))
      continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...cssFiles(path));
    else if (entry.name.endsWith(".css")) files.push(path);
  }
  return files;
}

const stylesheets = cssFiles(webDir).map((path) => ({
  file: relative(webDir, path).split(sep).join("/"),
  text: readFileSync(path, "utf8"),
}));

describe("stylesheet scan inventory", () => {
  it("finds the token stylesheet and the module stylesheets", () => {
    const names = stylesheets.map((sheet) => sheet.file);
    expect(names).toContain(TOKENS_FILE);
    expect(names).toContain("app/globals.css");
    expect(names.length).toBeGreaterThan(3);
  });
});

describe("rule: no color literal outside app/tokens.css (Requirement 41.6)", () => {
  it("passes a stylesheet that uses tokens, transparent, and currentColor", () => {
    const css =
      ".a { color: var(--color-ink); background: transparent; border-color: currentColor; box-shadow: 0 0 0 1px var(--color-border-hairline); font-family: var(--font-sans), system-ui, sans-serif; }";
    expect(colorLiteralViolations("x.css", css)).toEqual([]);
  });
  it("fails hexadecimal, functional, and named color literals", () => {
    expect(colorLiteralViolations("x.css", ".a { background: #fff; }")).toHaveLength(1);
    expect(colorLiteralViolations("x.css", ".a { color: #111111; }")).toHaveLength(1);
    expect(
      colorLiteralViolations("x.css", ".a { box-shadow: 0 0 4px rgb(0 0 0 / 0.2); }"),
    ).toHaveLength(1);
    expect(colorLiteralViolations("x.css", ".a { color: hsl(10 20% 30%); }")).toHaveLength(1);
    expect(colorLiteralViolations("x.css", ".a { border: 1px solid white; }")).toHaveLength(1);
    expect(
      colorLiteralViolations("x.css", "@media (min-width: 1px) { .a { color: Red; } }"),
    ).toHaveLength(1);
  });
  it("allows literals inside tokens.css only", () => {
    expect(colorLiteralViolations(TOKENS_FILE, ":root { --color-ink: #111111; }")).toEqual([]);
  });
  it("ignores names inside identifiers, strings, and url()", () => {
    const css =
      '.a { background: url("white.svg#fff"); animation-name: red-flash; content: "red"; color: var(--color-red-x); white-space: nowrap; }';
    expect(colorLiteralViolations("x.css", css)).toEqual([]);
  });
  it("reports no violation in any real stylesheet", () => {
    expect(stylesheets.flatMap(({ file, text }) => colorLiteralViolations(file, text))).toEqual([]);
  });
});

describe("rule: transitions list only allowed properties (Requirement 46.9)", () => {
  it("passes the allowed properties, token durations, and none", () => {
    const css = `.a { transition: color 180ms var(--ease-color); }
      .b { transition: transform var(--duration-move) var(--ease-out-expo), opacity 300ms ease, box-shadow 1s; }
      .c { transition: background-color 1s, border-color 1s; }
      .d { transition-property: opacity, color; }
      .e { transition: none !important; }`;
    expect(transitionViolations("x.css", css)).toEqual([]);
  });
  it("fails all, layout properties, and unlisted properties", () => {
    expect(transitionViolations("x.css", ".a { transition: all 1s; }")).toHaveLength(1);
    expect(transitionViolations("x.css", ".a { transition: width 1s, opacity 1s; }")).toHaveLength(
      1,
    );
    expect(
      transitionViolations("x.css", ".a { transition-property: margin, padding, top; }"),
    ).toHaveLength(3);
    expect(transitionViolations("x.css", ".a { transition: filter 1s; }")).toHaveLength(1);
    expect(transitionViolations("x.css", ".a { transition-property: all; }")).toHaveLength(1);
  });
  it("allows the line-draw stroke-dashoffset transition (Requirement 5.3)", () => {
    expect(
      transitionViolations(
        "x.css",
        ".s { transition: stroke-dashoffset var(--duration-move) var(--ease-out-expo); }",
      ),
    ).toEqual([]);
  });
  it("reports no violation in any real stylesheet", () => {
    expect(stylesheets.flatMap(({ file, text }) => transitionViolations(file, text))).toEqual([]);
  });
});

describe("rule: no --color-stage-* token as a color value (Requirement 47.6)", () => {
  it("passes stage tokens used as fills, borders, and backgrounds", () => {
    const css =
      ".a { background-color: var(--color-stage-1); border-color: var(--color-stage-2); fill: var(--color-stage-3); background: var(--color-stage-4-tint); color: var(--color-on-stage); }";
    expect(stageColorTextViolations("x.css", css)).toEqual([]);
  });
  it("fails a stage token or tint used as the text color", () => {
    expect(stageColorTextViolations("x.css", ".a { color: var(--color-stage-5); }")).toHaveLength(
      1,
    );
    expect(
      stageColorTextViolations("x.css", ".a { color: var(--color-stage-6-tint); }"),
    ).toHaveLength(1);
    expect(
      stageColorTextViolations("x.css", ".a:hover { color: var(--color-stage-7, red); }"),
    ).toHaveLength(1);
  });
  it("reports no violation in any real stylesheet", () => {
    expect(stylesheets.flatMap(({ file, text }) => stageColorTextViolations(file, text))).toEqual(
      [],
    );
  });
});
