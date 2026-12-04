// Pure text helpers for the Opportunity_File and Kiro spec renderers (Requirements 25.12, 1.4, 1.5).
// No clock, random source, environment, network, or infrastructure imports.

// CR LF, CRLF, and the Unicode line/paragraph separators each become one space.
const NEWLINE_PATTERN = /\r\n|[\r\n\u2028\u2029]/g;
// C0 controls, DEL, C1 controls, bidi embeddings/overrides (202A-202E), and bidi isolates (2066-2069).
// eslint-disable-next-line no-control-regex -- removing control characters is the purpose of this pattern
const FORBIDDEN_PATTERN = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const ASCII_PUNCTUATION_PATTERN = /[!-/:-@[-`{-~]/g;
const ESCAPED_PUNCTUATION_PATTERN = /\\([!-/:-@[-`{-~])/g;
const ELLIPSIS = "…";

/** Collapses CR, LF, and CRLF to one space, removes C0 and C1 controls and U+202A..U+202E, U+2066..U+2069, trims. */
export function sanitizeItemText(text: string): string {
  return text.replace(NEWLINE_PATTERN, " ").replace(FORBIDDEN_PATTERN, "").trim();
}

/** Backslash before every ASCII punctuation character. */
export function escapeMarkdownText(sanitized: string): string {
  return sanitized.replace(ASCII_PUNCTUATION_PATTERN, "\\$&");
}

/** Inverse of {@link escapeMarkdownText}. */
export function unescapeMarkdownText(escaped: string): string {
  return escaped.replace(ESCAPED_PUNCTUATION_PATTERN, "$1");
}

/** Code span with a delimiter one backtick longer than the longest backtick run, padded with one space on each side. */
export function codeSpan(sanitized: string): string {
  let longest = 0;
  for (const run of sanitized.match(/`+/g) ?? []) {
    longest = Math.max(longest, run.length);
  }
  const delimiter = "`".repeat(longest + 1);
  return `${delimiter} ${sanitized} ${delimiter}`;
}

/** Inverse of {@link codeSpan}. Returns null when the text is not exactly one code span. */
export function parseCodeSpan(rendered: string): string | null {
  const opening = /^`+/.exec(rendered);
  if (opening === null) {
    return null;
  }
  const delimiter = opening[0];
  const length = delimiter.length;
  if (rendered.length < 2 * length + 2) {
    return null;
  }
  if (!rendered.endsWith(delimiter) || rendered[length] !== " ") {
    return null;
  }
  const closingStart = rendered.length - length;
  if (rendered[closingStart - 1] !== " ") {
    return null;
  }
  const inner = rendered.slice(length + 1, closingStart - 1);
  // The delimiter must be strictly longer than every backtick run inside.
  for (const run of inner.match(/`+/g) ?? []) {
    if (run.length >= length) {
      return null;
    }
  }
  return inner;
}

/** Cut at the last whitespace before `max - 1` characters and append "…" (DD9). Shorter text is returned unchanged. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  if (max <= 0) {
    return "";
  }
  let end = max - 1;
  // Never split a surrogate pair.
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  const head = text.slice(0, end);
  let cut = head.length;
  for (let index = head.length - 1; index > 0; index -= 1) {
    if (/\s/.test(head.charAt(index))) {
      cut = index;
      break;
    }
  }
  return head.slice(0, cut).trimEnd() + ELLIPSIS;
}
