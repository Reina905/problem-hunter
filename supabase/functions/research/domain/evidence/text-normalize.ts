const KEY_MAX_CHARACTERS = 200;
const SHINGLE_SIZE = 3;

/** Unicode NFC, runs of whitespace collapsed to one space, trimmed. */
export function normalizeWhitespace(text: string): string {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

/**
 * Dedupe key (DD6): NFKC, lower case, punctuation and symbols removed,
 * whitespace collapsed, first 200 characters. Counts code points so a
 * surrogate pair is never split.
 */
export function normalizeKey(text: string): string {
  const collapsed = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return Array.from(collapsed).slice(0, KEY_MAX_CHARACTERS).join("").trimEnd();
}

/**
 * Word 3-shingles over the whitespace-normalized, lower-cased text (DD7).
 * Fewer than 3 words yields an empty set.
 */
export function wordShingles(text: string, size: 3 = SHINGLE_SIZE): ReadonlySet<string> {
  const normalized = normalizeWhitespace(text).toLowerCase();
  const shingles = new Set<string>();
  if (normalized === "") return shingles;
  const words = normalized.split(" ");
  for (let start = 0; start + size <= words.length; start += 1) {
    shingles.add(words.slice(start, start + size).join(" "));
  }
  return shingles;
}
