import { describe, expect, it } from "vitest";
import { normalizeKey, normalizeWhitespace, wordShingles } from "./text-normalize.ts";

// **Validates: Requirements 4.9, 12.5, 14.6**
describe("normalizeWhitespace", () => {
  it("collapses runs of whitespace and trims", () => {
    expect(normalizeWhitespace("  a \t\n  b   c  ")).toBe("a b c");
  });

  it("composes Unicode to NFC", () => {
    expect(normalizeWhitespace("e\u0301")).toBe("\u00e9");
  });

  it("returns empty for whitespace only", () => {
    expect(normalizeWhitespace(" \n\t ")).toBe("");
  });
});

describe("normalizeKey", () => {
  it("ignores case", () => {
    expect(normalizeKey("Hello World")).toBe("hello world");
  });

  it("removes punctuation and symbols", () => {
    expect(normalizeKey("Hello, World! $5 + 3")).toBe("hello world 5 3");
  });

  it("maps compatibility forms with NFKC", () => {
    expect(normalizeKey("\uFB01ne \uFF21")).toBe("fine a");
    expect(normalizeKey("e\u0301")).toBe(normalizeKey("\u00e9"));
  });

  it("cuts at 200 characters", () => {
    expect(normalizeKey("a".repeat(250))).toBe("a".repeat(200));
  });

  it("does not split a surrogate pair at the cut", () => {
    const key = normalizeKey("a".repeat(199) + "\u{10400}\u{10400}");
    expect(Array.from(key).length).toBe(200);
    expect(key.endsWith("\u{10428}")).toBe(true);
  });

  it("does not leave a trailing space after the cut", () => {
    expect(normalizeKey("a".repeat(199) + " b")).toBe("a".repeat(199));
  });
});

describe("wordShingles", () => {
  it.each(["", "   ", "one", "one two"])(
    "yields an empty set for fewer than 3 words: %j",
    (text) => {
      expect(wordShingles(text).size).toBe(0);
    },
  );

  it("yields one shingle for exactly 3 words", () => {
    expect([...wordShingles("One Two Three")]).toEqual(["one two three"]);
  });

  it("yields overlapping lower-cased shingles", () => {
    expect([...wordShingles("a b  c\nd")]).toEqual(["a b c", "b c d"]);
  });
});
