/**
 * Persona validator (Requirements 18.5, 18.6, 18.7).
 *
 * A Persona is an AI-synthesized profile. It must carry the `ai_synthesized`
 * label, contain no quotation (a quoted span of four or more words could pass
 * as a fabricated testimonial), and embed no URL, image reference, or markup.
 * Pure domain code: no I/O.
 */
import { PersonaViewSchema } from "@problem-hunter/contracts";
import type { PersonaView } from "@problem-hunter/contracts";

export type Persona = PersonaView;

export type PersonaRejection = "SCHEMA" | "QUOTED_SPAN" | "EMBEDDED_URL" | "MARKUP";

export type PersonaValidation =
  | { readonly ok: true; readonly persona: Persona }
  | { readonly ok: false; readonly reason: PersonaRejection };

/** A quoted span with this many words or more is rejected. */
export const QUOTED_SPAN_MIN_WORDS = 4;

const MARKUP_PATTERNS: readonly RegExp[] = [
  /<\/?[a-z!?][^>]*>?/i, // HTML tag, comment, or doctype
  /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/i, // character entity
  /!\[[^\]]*\]\s*[([]/, // markdown image
  /\[[^\]]*\]\s*\(/, // markdown link
  /`/, // code span
];

const URL_PATTERNS: readonly RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\//i, // any scheme with authority
  /\b(?:https?|ftp|mailto|javascript|data|file|vbscript):/i,
  /\bwww\./i,
  /\/\//, // protocol-relative
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|co|ai|app|dev|gov|edu|info|biz|me|us|uk|de|fr|es|mx|ar|br|cl)\b/i,
];

/** Closing delimiter for each opening delimiter. Straight `"` opens and closes. */
const CLOSER: Readonly<Record<string, string>> = {
  "\u201C": "\u201D", // “ ”
  "\u201E": "\u201C", // „ “
  "\u00AB": "\u00BB", // « »
  "\u2018": "\u2019", // ‘ ’
  "\u201A": "\u2018", // ‚ ‘
  "\u2039": "\u203A", // ‹ ›
  '"': '"',
};

function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/**
 * Detects a quoted span of four or more words. Spans may nest, so an outer
 * span counts the words of the spans inside it. An unterminated opening quote
 * spans to the end of the text. A closing `’` with no open `‘` is an
 * apostrophe and is ignored.
 */
export function hasQuotedSpan(text: string): boolean {
  const open: { closer: string; start: number }[] = [];
  const isLong = (from: number, to: number): boolean =>
    countWords(text.slice(from, to)) >= QUOTED_SPAN_MIN_WORDS;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const top = open[open.length - 1];
    if (top !== undefined && ch === top.closer) {
      open.pop();
      if (isLong(top.start, i)) return true;
      continue;
    }
    const matchIndex = open.findIndex((entry) => entry.closer === ch);
    if (matchIndex >= 0) {
      const [entry] = open.splice(matchIndex);
      if (entry !== undefined && isLong(entry.start, i)) return true;
      continue;
    }
    const closer = CLOSER[ch];
    if (closer !== undefined) open.push({ closer, start: i + 1 });
  }
  return open.some((entry) => isLong(entry.start, text.length));
}

function textFields(persona: Persona): string[] {
  return [
    persona.descriptiveLabel,
    persona.summary,
    ...persona.goals,
    ...persona.frustrations,
    ...persona.currentWorkarounds,
  ];
}

export function validatePersona(persona: unknown): PersonaValidation {
  const parsed = PersonaViewSchema.safeParse(persona);
  if (!parsed.success) return { ok: false, reason: "SCHEMA" };
  const fields = textFields(parsed.data);
  if (fields.some((text) => MARKUP_PATTERNS.some((p) => p.test(text)))) {
    return { ok: false, reason: "MARKUP" };
  }
  if (fields.some((text) => URL_PATTERNS.some((p) => p.test(text)))) {
    return { ok: false, reason: "EMBEDDED_URL" };
  }
  if (fields.some(hasQuotedSpan)) return { ok: false, reason: "QUOTED_SPAN" };
  return { ok: true, persona: parsed.data };
}
