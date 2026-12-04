/**
 * WCAG 2.x contrast computation and a small parser for the Design_Tokens stylesheet.
 * Pure functions, no DOM. Used by theme-contrast.test.ts (Requirement 3.5).
 */

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface Rgba extends Rgb {
  readonly a: number;
}

export type TokenMap = Readonly<Record<string, string>>;

const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_PATTERN =
  /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[/,]\s*(\d*\.?\d+%?))?\s*\)$/i;

function parseAlpha(raw: string | undefined): number {
  if (raw === undefined) return 1;
  const value = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Invalid alpha: ${raw}`);
  }
  return value;
}

/** Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(r g b)` and `rgb(r g b / a)`. */
export function parseColor(input: string): Rgba {
  const text = input.trim();
  const hex = HEX_PATTERN.exec(text);
  if (hex?.[1] !== undefined) {
    let digits = hex[1];
    if (digits.length === 3) {
      digits = [...digits].map((digit) => digit + digit).join("");
    }
    const channel = (offset: number): number => parseInt(digits.slice(offset, offset + 2), 16);
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: digits.length === 8 ? channel(6) / 255 : 1,
    };
  }
  const rgb = RGB_PATTERN.exec(text);
  if (rgb !== null) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number) as [number, number, number];
    if (r > 255 || g > 255 || b > 255) throw new Error(`Invalid color: ${input}`);
    return { r, g, b, a: parseAlpha(rgb[4]) };
  }
  throw new Error(`Unsupported color: ${input}`);
}

/** Composites a (possibly translucent) foreground over an opaque background. */
export function composite(foreground: Rgba, background: Rgb): Rgb {
  const mix = (front: number, back: number): number =>
    foreground.a * front + (1 - foreground.a) * back;
  return {
    r: mix(foreground.r, background.r),
    g: mix(foreground.g, background.g),
    b: mix(foreground.b, background.b),
  };
}

export function relativeLuminance(color: Rgb): number {
  const linear = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** WCAG 2.x contrast ratio between two opaque colors, from 1 to 21. */
export function contrastRatio(first: Rgb, second: Rgb): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Contrast of a foreground token value over a background token value. A translucent
 * foreground is composited over the background first. A translucent background is
 * composited over `base` (an opaque color, normally the canvas).
 */
export function contrastOf(foreground: string, background: string, base?: Rgb): number {
  const back = parseColor(background);
  const opaqueBack = back.a < 1 ? composite(back, base ?? { r: 255, g: 255, b: 255 }) : back;
  return contrastRatio(composite(parseColor(foreground), opaqueBack), opaqueBack);
}

export interface TokenBlocks {
  /** `:root` declarations (light Theme, plus the Theme-independent tokens). */
  readonly light: TokenMap;
  /** `[data-theme="dark"]` declarations. */
  readonly dark: TokenMap;
  /** `:root:not([data-theme])` declarations inside the prefers-color-scheme media query. */
  readonly darkFallback: TokenMap;
}

function parseDeclarations(body: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) {
      declarations[name] = value.replace(/\s+/g, " ").trim();
    }
  }
  return declarations;
}

/** Splits the token stylesheet into its three Theme blocks. Comments are ignored. */
export function parseTokenBlocks(css: string): TokenBlocks {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  const darkFallback: Record<string, string> = {};
  // Innermost rule blocks only: the selector is the text between the previous brace and "{".
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? "").trim();
    const declarations = parseDeclarations(match[2] ?? "");
    if (selector === ":root") Object.assign(light, declarations);
    else if (selector === '[data-theme="dark"]') Object.assign(dark, declarations);
    else if (selector === ":root:not([data-theme])") Object.assign(darkFallback, declarations);
  }
  return { light, dark, darkFallback };
}

/** Resolves a token to a literal value, following `var(--name)` references. */
export function resolveToken(tokens: TokenMap, name: string, depth = 0): string {
  const value = tokens[name];
  if (value === undefined) throw new Error(`Missing token ${name}`);
  const reference = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
  if (reference?.[1] === undefined) return value;
  if (depth > 8) throw new Error(`Token reference cycle at ${name}`);
  return resolveToken(tokens, reference[1], depth + 1);
}
