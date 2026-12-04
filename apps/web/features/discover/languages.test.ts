import { describe, expect, it } from "vitest";

import { DISCOVER_LANGUAGES } from "./languages.ts";

/** Codes are checked against the authored name-to-code table below and the two-letter shape. */
const EXPECTED_ORDER = [
  "English",
  "Spanish",
  "Portuguese",
  "French",
  "German",
  "Italian",
  "Dutch",
  "Polish",
  "Swedish",
  "Turkish",
  "Russian",
  "Arabic",
  "Hindi",
  "Indonesian",
  "Vietnamese",
  "Chinese",
  "Japanese",
  "Korean",
];

describe("Language_List", () => {
  it("keeps the authored order", () => {
    expect(DISCOVER_LANGUAGES.map((language) => language.name)).toEqual(EXPECTED_ORDER);
  });

  it("uses unique two-letter lower-case ISO 639-1 codes", () => {
    const codes = DISCOVER_LANGUAGES.map((language) => language.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[a-z]{2}$/);
  });

  it("maps each name to its ISO 639-1 code", () => {
    const byName = Object.fromEntries(DISCOVER_LANGUAGES.map((l) => [l.name, l.code]));
    expect(byName).toEqual({
      English: "en",
      Spanish: "es",
      Portuguese: "pt",
      French: "fr",
      German: "de",
      Italian: "it",
      Dutch: "nl",
      Polish: "pl",
      Swedish: "sv",
      Turkish: "tr",
      Russian: "ru",
      Arabic: "ar",
      Hindi: "hi",
      Indonesian: "id",
      Vietnamese: "vi",
      Chinese: "zh",
      Japanese: "ja",
      Korean: "ko",
    });
  });
});
