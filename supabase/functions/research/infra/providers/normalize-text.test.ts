import { describe, expect, it } from "vitest";
import { stripControlCharacters, truncateText } from "./normalize-text.ts";

describe("stripControlCharacters", () => {
  it("removes control characters but keeps tab, newline, carriage return and space", () => {
    expect(stripControlCharacters("a\u0000b\u0007c\u007fd\u009fe\tf\ng\rh i")).toBe(
      "abcde\tf\ng\rh i",
    );
  });

  it("leaves other text unchanged", () => {
    const text = "Café — 日本語 😀 <b>x</b>";
    expect(stripControlCharacters(text)).toBe(text);
  });
});

describe("truncateText", () => {
  it("returns the text uncut when within the limit", () => {
    expect(truncateText("abc", 3)).toEqual({ text: "abc", truncated: false });
  });

  it("cuts to the limit and reports it", () => {
    expect(truncateText("abcdef", 4)).toEqual({ text: "abcd", truncated: true });
  });

  it("does not split a surrogate pair", () => {
    expect(truncateText("ab😀", 3)).toEqual({ text: "ab", truncated: true });
  });
});
