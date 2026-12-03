// Shared text normalization for the search and extraction Adapters.

// Unicode control characters (category Cc) except tab, newline, carriage return.
// Space is not a control character, so it is kept by construction.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export const stripControlCharacters = (text: string): string =>
  text.replace(CONTROL_CHARACTERS, "");

export interface TruncatedText {
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * Cuts `text` to at most `maxLength` UTF-16 code units. A surrogate pair is never
 * split: if the cut would separate one, the dangling high surrogate is dropped.
 */
export const truncateText = (text: string, maxLength: number): TruncatedText => {
  const limit = Math.max(0, Math.floor(maxLength));
  if (text.length <= limit) {
    return { text, truncated: false };
  }
  let cut = limit;
  if (cut > 0) {
    const last = text.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      cut -= 1;
    }
  }
  return { text: text.slice(0, cut), truncated: true };
};
