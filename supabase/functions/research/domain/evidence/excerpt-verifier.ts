/**
 * Pure verifier for excerpts and fact numbers (Requirements 10.3 to 10.6, 10.10).
 *
 * Matching runs on whitespace-normalized text; the stored span is taken from the
 * original text, with its original case and spacing. Rejections carry only a
 * code, never the rejected text (Requirement 10.10).
 *
 * The excerpt hash is a SHA-256 of the whitespace-collapsed span, implemented
 * here in pure TypeScript so the domain imports nothing from Node or Deno. It
 * matches the SQL rule of design INT-2: collapse runs of whitespace, trim,
 * SHA-256 of the UTF-8 bytes, lower-case hex.
 */
import type { ExcerptOrigin } from "@problem-hunter/contracts";
import { normalizeWhitespace } from "./text-normalize.ts";

export type ExcerptRejection = "EMPTY" | "TOO_LONG" | "NOT_IN_SOURCE" | "NOT_IN_SNIPPET";

export type ExcerptVerdict =
  | { readonly ok: true; readonly span: string; readonly excerptHash: string }
  | { readonly ok: false; readonly reason: ExcerptRejection };

export interface VerifyExcerptInput {
  readonly excerpt: string;
  readonly origin: ExcerptOrigin;
  readonly extractedContent: string | null;
  readonly snippets: readonly string[];
  readonly maxChars: number;
}

interface NormalizedText {
  readonly text: string;
  /** One entry per token: normalized range and original range. */
  readonly tokens: readonly {
    readonly normStart: number;
    readonly normEnd: number;
    readonly origStart: number;
    readonly origEnd: number;
    readonly exact: boolean;
  }[];
}

/** Whitespace-normalized text (NFC per token, single spaces) with an offset map. */
function normalizeWithMap(original: string): NormalizedText {
  const tokens: {
    normStart: number;
    normEnd: number;
    origStart: number;
    origEnd: number;
    exact: boolean;
  }[] = [];
  let text = "";
  for (const match of original.matchAll(/\S+/gu)) {
    const origStart = match.index;
    const raw = match[0];
    const normalizedToken = raw.normalize("NFC");
    if (text !== "") text += " ";
    const normStart = text.length;
    text += normalizedToken;
    tokens.push({
      normStart,
      normEnd: text.length,
      origStart,
      origEnd: origStart + raw.length,
      exact: normalizedToken.length === raw.length,
    });
  }
  return { text, tokens };
}

/** Original span covering the normalized range [start, end). */
function mapToOriginal(
  source: string,
  map: NormalizedText,
  start: number,
  end: number,
): string | null {
  const first = map.tokens.find((token) => start < token.normEnd);
  const last = [...map.tokens].reverse().find((token) => end > token.normStart);
  if (first === undefined || last === undefined) return null;
  const origStart = first.exact ? first.origStart + (start - first.normStart) : first.origStart;
  const origEnd = last.exact ? last.origStart + (end - last.normStart) : last.origEnd;
  return source.slice(origStart, origEnd);
}

function findSpan(excerptNormalized: string, source: string): string | null {
  const map = normalizeWithMap(source);
  const at = map.text.indexOf(excerptNormalized);
  if (at >= 0) return mapToOriginal(source, map, at, at + excerptNormalized.length);
  return findLenientSpan(excerptNormalized, source);
}

/** Shortest excerpt segment, in words, that the lenient match accepts. */
const LENIENT_MIN_WORDS = 5;

/**
 * Comparison form of one word: compatibility-normalized, lower case, with typographic quotes,
 * dashes, and surrounding punctuation removed. Only the comparison is lenient: the span that is
 * returned is always the source's original text, so no quote is ever altered or invented.
 */
function comparisonWord(word: string): string {
  return word
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/gu, '"')
    .replace(/[\u2010-\u2015]/gu, "-")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

interface SourceWord {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

function sourceWords(source: string): SourceWord[] {
  const words: SourceWord[] = [];
  for (const match of source.matchAll(/\S+/gu)) {
    const key = comparisonWord(match[0]);
    if (key !== "") words.push({ key, start: match.index, end: match.index + match[0].length });
  }
  return words;
}

function excerptWords(text: string): string[] {
  return (text.match(/\S+/gu) ?? []).map(comparisonWord).filter((word) => word !== "");
}

/**
 * Lenient fallback (Decision D19 amendment): matches the excerpt word by word, ignoring case,
 * punctuation, and typographic quote or dash differences. When the model shortened a quote with
 * an ellipsis, the longest segment of at least LENIENT_MIN_WORDS words must match. Returns the
 * original source span, or null.
 */
function findLenientSpan(excerpt: string, source: string): string | null {
  const segments = excerpt
    .split(/\u2026|\.{3}|\[\u2026\]|\[\.\.\.\]/u)
    .map(excerptWords)
    .filter((words) => words.length > 0)
    .sort((a, b) => b.length - a.length);
  const target = segments[0];
  if (target === undefined) return null;
  const whole = segments.length === 1;
  if (!whole && target.length < LENIENT_MIN_WORDS) return null;
  const words = sourceWords(source);
  outer: for (let i = 0; i + target.length <= words.length; i += 1) {
    for (let j = 0; j < target.length; j += 1) {
      if ((words[i + j] as SourceWord).key !== target[j]) continue outer;
    }
    const first = words[i] as SourceWord;
    const last = words[i + target.length - 1] as SourceWord;
    return source.slice(first.start, last.end);
  }
  return null;
}

export function verifyExcerpt(input: VerifyExcerptInput): ExcerptVerdict {
  const normalized = normalizeWhitespace(input.excerpt);
  if (normalized === "") return { ok: false, reason: "EMPTY" };
  if (normalized.length > input.maxChars) return { ok: false, reason: "TOO_LONG" };

  let span: string | null = null;
  if (input.origin === "extracted_content") {
    if (input.extractedContent !== null) span = findSpan(normalized, input.extractedContent);
    if (span === null) return { ok: false, reason: "NOT_IN_SOURCE" };
  } else {
    for (const snippet of input.snippets) {
      span = findSpan(normalized, snippet);
      if (span !== null) break;
    }
    if (span === null) return { ok: false, reason: "NOT_IN_SNIPPET" };
  }
  return { ok: true, span, excerptHash: excerptHash(span) };
}

export type LocatedExcerptVerdict =
  | {
      readonly ok: true;
      readonly span: string;
      readonly excerptHash: string;
      readonly origin: ExcerptOrigin;
    }
  | { readonly ok: false; readonly reason: ExcerptRejection };

/**
 * Verifies an Excerpt wherever it really appears and reports that place as its origin:
 * the extracted content first, then the search snippets. The origin a model claims is not
 * trusted. A quote copied from a snippet is labeled `search_snippet` even when the model
 * said `extracted_content`, so it is kept as evidence but can never make a claim
 * `verified` (that still requires extracted content).
 */
export function locateExcerpt(input: Omit<VerifyExcerptInput, "origin">): LocatedExcerptVerdict {
  const fromContent = verifyExcerpt({ ...input, origin: "extracted_content" });
  if (fromContent.ok) return { ...fromContent, origin: "extracted_content" };
  if (fromContent.reason === "EMPTY" || fromContent.reason === "TOO_LONG") return fromContent;
  const fromSnippet = verifyExcerpt({ ...input, origin: "search_snippet" });
  if (fromSnippet.ok) return { ...fromSnippet, origin: "search_snippet" };
  return { ok: false, reason: "NOT_IN_SOURCE" };
}

/** SHA-256 hex of the whitespace-collapsed, trimmed text (design INT-2). */
export function excerptHash(text: string): string {
  return sha256Hex(text.replace(/\s+/gu, " ").trim());
}

// ---------------------------------------------------------------------------
// Numbers (Decision D19)

const NUMERIC_TOKEN = /\d+(?:[.,]\d+)*/gu;

/** Accepted spellings of one numeric token: as written, and without comma grouping. */
function numericForms(token: string): readonly string[] {
  return [token, token.replace(/,/gu, "")];
}

function numericTokens(text: string): string[] {
  return text.normalize("NFKC").match(NUMERIC_TOKEN) ?? [];
}

/**
 * True when every numeric token of the statement (integers, decimals, grouped
 * digits, and the numbers inside percentages and currency amounts) appears in at
 * least one excerpt. Currency symbols and percent signs are not compared; the
 * number is. A statement without numbers is true.
 */
export function verifyFactNumbers(statement: string, excerpts: readonly string[]): boolean {
  const required = numericTokens(statement);
  if (required.length === 0) return true;
  const available = new Set<string>();
  for (const excerpt of excerpts) {
    for (const token of numericTokens(excerpt)) {
      for (const form of numericForms(token)) available.add(form);
    }
  }
  return required.every((token) => numericForms(token).some((form) => available.has(form)));
}

// ---------------------------------------------------------------------------
// SHA-256 (FIPS 180-4), pure.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) {
      // Lone surrogates encode as U+FFFD, like TextEncoder.
      const scalar = code >= 0xd800 && code <= 0xdfff ? 0xfffd : code;
      bytes.push(0xe0 | (scalar >> 12), 0x80 | ((scalar >> 6) & 0x3f), 0x80 | (scalar & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(text: string): string {
  const message = utf8Bytes(text);
  const bitLength = message.length * 8;
  const paddedLength = (((message.length + 9 + 63) >> 6) << 6) >>> 0;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] as number;
      const w2 = w[i - 2] as number;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + choice + (K[i] as number) + (w[i] as number)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i += 1) h[i] = ((h[i] as number) + (next[i] as number)) >>> 0;
  }
  return Array.from(h, (word) => word.toString(16).padStart(8, "0")).join("");
}
