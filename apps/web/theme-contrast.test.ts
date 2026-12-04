import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  composite,
  contrastOf,
  contrastRatio,
  parseColor,
  parseTokenBlocks,
  resolveToken,
  type TokenMap,
} from "./lib/contrast.ts";

/**
 * Property 11 (contrast half): both Themes meet the contrast minimums.
 * **Validates: Requirements 3.4, 3.5, 4.7, 37.7**
 */

const webDir = dirname(fileURLToPath(import.meta.url));
const tokensCss = readFileSync(join(webDir, "app", "tokens.css"), "utf8");
const blocks = parseTokenBlocks(tokensCss);

const SURFACES = ["--color-canvas", "--color-surface", "--color-surface-raised"] as const;

interface Pair {
  readonly foreground: string;
  readonly background: string;
  readonly minimum: number;
}

function pairs(foreground: string, backgrounds: readonly string[], minimum: number): Pair[] {
  return backgrounds.map((background) => ({ foreground, background, minimum }));
}

// The design table of "Contrast pairs computed by theme-contrast.test.ts".
const PAIRS: readonly Pair[] = [
  ...pairs("--color-ink", SURFACES, 4.5),
  ...pairs("--color-ink-muted", SURFACES, 4.5),
  ...pairs("--color-accent-text", SURFACES, 4.5),
  ...pairs("--color-on-accent", ["--color-accent"], 4.5),
  ...pairs("--color-on-inverse", ["--color-inverse-surface"], 4.5),
  // Inverted light pill over dark sections.
  ...pairs("--color-ink", ["--color-surface"], 4.5),
  // Large text only.
  ...pairs("--color-accent-soft", ["--color-canvas", "--color-surface"], 3),
  ...pairs("--color-border-control", SURFACES, 3),
  ...pairs("--color-kind-border", SURFACES, 3),
  ...pairs("--color-focus", [...SURFACES, "--color-inverse-surface"], 3),
];

const STAGES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const POLISH_TEXT = ["--color-ink", "--color-ink-muted"] as const;

// Property 15: the polish pair table (stage, placeholder, tooltip, footer). Gradients are below.
const POLISH_PAIRS: readonly Pair[] = [
  ...STAGES.flatMap((n) => [
    ...POLISH_TEXT.flatMap((text) => pairs(text, [`--color-stage-${n}-tint`], 4.5)),
    ...pairs("--color-on-stage", [`--color-stage-${n}`], 4.5),
    ...pairs(`--color-stage-${n}`, [`--color-stage-${n}-tint`, "--color-surface"], 3),
  ]),
  ...pairs("--color-placeholder", ["--color-surface", "--color-surface-tint"], 4.5),
  // Tooltip_Label.
  ...pairs("--color-on-inverse", ["--color-inverse-surface"], 4.5),
  // Footer text and links sit on the canvas.
  ...pairs("--color-ink-muted", ["--color-canvas"], 4.5),
  ...pairs("--color-accent-text", ["--color-canvas"], 4.5),
];

// Dark is declared by [data-theme="dark"] over the Theme-independent base of :root.
const themes: readonly (readonly [string, TokenMap])[] = [
  ["light", blocks.light],
  ["dark", { ...blocks.light, ...blocks.dark }],
  ["dark (prefers-color-scheme fallback)", { ...blocks.light, ...blocks.darkFallback }],
];

describe("contrast computation", () => {
  it("returns 21:1 for black on white and 1:1 for identical colors", () => {
    expect(contrastRatio(parseColor("#000"), parseColor("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseColor("#5150ff"), parseColor("#5150ff"))).toBeCloseTo(1, 5);
  });

  it("parses hex, rgb with slash alpha, and percentage alpha", () => {
    expect(parseColor("#fafafc")).toEqual({ r: 250, g: 250, b: 252, a: 1 });
    expect(parseColor("rgb(81 80 255 / 0.34)")).toEqual({ r: 81, g: 80, b: 255, a: 0.34 });
    expect(parseColor("rgb(0 0 0 / 50%)").a).toBe(0.5);
  });

  it("rejects unsupported or out-of-range colors", () => {
    expect(() => parseColor("red")).toThrow();
    expect(() => parseColor("rgb(300 0 0)")).toThrow();
  });

  it("composites a translucent color over its background", () => {
    const result = composite(parseColor("rgb(0 0 0 / 0.5)"), { r: 255, g: 255, b: 255 });
    expect(result.r).toBeCloseTo(127.5, 5);
  });

  it("composites an alpha foreground before measuring", () => {
    // 34% accent over white is lighter than the solid accent, so it has less contrast.
    const solid = contrastOf("#5150ff", "#ffffff");
    const halo = contrastOf("rgb(81 80 255 / 0.34)", "#ffffff");
    expect(halo).toBeLessThan(solid);
    expect(halo).toBeGreaterThan(1);
  });
});

describe("token stylesheet parsing", () => {
  it("finds the light, dark, and fallback blocks", () => {
    expect(blocks.light["--color-canvas"]).toBe("#fafafc");
    expect(blocks.dark["--color-canvas"]).toBe("#111111");
    expect(blocks.darkFallback["--color-canvas"]).toBe("#111111");
  });

  it("keeps the no-JavaScript fallback identical to the dark block for colors", () => {
    const colorsOf = (map: TokenMap): Record<string, string> =>
      Object.fromEntries(Object.entries(map).filter(([name]) => name.startsWith("--color-")));
    expect(colorsOf(blocks.darkFallback)).toEqual(colorsOf(blocks.dark));
  });

  it("defines every pair token in both Themes", () => {
    for (const [, tokens] of themes) {
      for (const pair of PAIRS) {
        expect(() => resolveToken(tokens, pair.foreground)).not.toThrow();
        expect(() => resolveToken(tokens, pair.background)).not.toThrow();
      }
    }
  });
});

describe.each(themes)("%s Theme contrast", (_name, tokens) => {
  const canvas = parseColor(resolveToken(tokens, "--color-canvas"));

  it.each(PAIRS.map((pair) => [`${pair.foreground} on ${pair.background}`, pair] as const))(
    "%s",
    (_label, pair) => {
      const ratio = contrastOf(
        resolveToken(tokens, pair.foreground),
        resolveToken(tokens, pair.background),
        canvas,
      );
      expect(ratio, `${pair.foreground} on ${pair.background}`).toBeGreaterThanOrEqual(
        pair.minimum,
      );
    },
  );
});

describe.each(themes)("%s Theme polish tokens (Property 15)", (_name, tokens) => {
  const value = (name: string): string => resolveToken(tokens, name);
  const canvas = parseColor(value("--color-canvas"));
  const textColors = [...POLISH_TEXT, "--color-accent-text"] as const;

  it.each(POLISH_PAIRS.map((pair) => [`${pair.foreground} on ${pair.background}`, pair] as const))(
    "%s",
    (_label, pair) => {
      const ratio = contrastOf(value(pair.foreground), value(pair.background), canvas);
      expect(ratio, `${pair.foreground} on ${pair.background}`).toBeGreaterThanOrEqual(
        pair.minimum,
      );
    },
  );

  it("keeps text readable on both stops of --gradient-surface", () => {
    const stops = [...(tokens["--gradient-surface"] ?? "").matchAll(/var\((--[\w-]+)\)/g)].map(
      (match) => match[1] as string,
    );
    expect(stops).toEqual(["--color-surface", "--color-surface-tint"]);
    for (const stop of stops) {
      for (const text of textColors) {
        expect(
          contrastOf(value(text), value(stop), canvas),
          `${text} on ${stop}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps text readable on the composite of --gradient-wash, with accent opacity at most 12%", () => {
    const wash = tokens["--gradient-wash"] ?? "";
    const alphas = [...wash.matchAll(/rgb\([^)]*\)/g)].map((match) => parseColor(match[0]));
    expect(alphas.length).toBeGreaterThan(0);
    for (const accent of alphas) {
      expect(accent.a).toBeLessThanOrEqual(0.12);
      const washed = composite(accent, canvas);
      const background = `rgb(${washed.r.toFixed(0)} ${washed.g.toFixed(0)} ${washed.b.toFixed(0)})`;
      for (const text of textColors) {
        expect(contrastOf(value(text), background), `${text} on wash`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("gives the eight stage fills pairwise distinct values", () => {
    const fills = STAGES.map((n) => value(`--color-stage-${n}`).toLowerCase());
    expect(new Set(fills).size).toBe(8);
  });

  it("defines the shadow, motion, and layout polish tokens", () => {
    for (const name of [
      "--shadow-inset",
      "--shadow-card-hover",
      "--nav-offset",
      "--press-scale",
      "--lift-card",
      "--lift-stage",
    ]) {
      expect(tokens[name], name).toBeTruthy();
    }
  });
});

describe("signal colors (Requirement 3.4)", () => {
  const ALLOWED = [
    join("components", "assembly-line"),
    join("components", "icons"),
    join("features", "landing"),
  ].map((folder) => folder + sep);
  const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", "e2e", "coverage"]);
  const SOURCE_FILE = /\.(css|tsx?|mjs|js)$/;
  const TEST_FILE = /\.test\.tsx?$/;

  function listSources(directory: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name))
          files.push(...listSources(join(directory, entry.name)));
      } else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
        files.push(join(directory, entry.name));
      }
    }
    return files;
  }

  const sources = listSources(webDir)
    .map((path) => ({ path: relative(webDir, path), text: readFileSync(path, "utf8") }))
    .filter(
      (file) => file.path !== join("app", "tokens.css") && file.path !== join("lib", "contrast.ts"),
    );

  it("never uses a signal token as a text color", () => {
    // A `color` property (not background-color, border-color, ...) whose value mentions a signal token.
    const textColor = /(^|[^\w-])color["']?\s*:\s*[^;}\n]*--color-signal-/;
    const offenders = sources.filter((file) => textColor.test(file.text)).map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("references signal tokens only in the allowed folders", () => {
    const offenders = sources
      .filter((file) => file.text.includes("--color-signal-"))
      .map((file) => file.path)
      .filter((path) => !ALLOWED.some((prefix) => path.startsWith(prefix)));
    expect(offenders).toEqual([]);
  });

  it("detects a violation in the scanning pattern", () => {
    const textColor = /(^|[^\w-])color["']?\s*:\s*[^;}\n]*--color-signal-/;
    expect(textColor.test(".a { color: var(--color-signal-red); }")).toBe(true);
    expect(textColor.test(".a { background-color: var(--color-signal-red); }")).toBe(false);
  });
});
