import { describe, expect, it } from "vitest";
import {
  excerptHash,
  locateExcerpt,
  verifyExcerpt,
  verifyFactNumbers,
} from "./excerpt-verifier.ts";

const base = { extractedContent: null, snippets: [] as string[], maxChars: 100 };

describe("verifyExcerpt", () => {
  it("accepts a whitespace-different excerpt and returns the original span with its case", () => {
    const content = "Intro.\n  Invoicing   is\tSLOW and painful.\nOutro";
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: content,
      excerpt: "Invoicing is SLOW and painful.",
    });
    expect(verdict).toMatchObject({ ok: true, span: "Invoicing   is\tSLOW and painful." });
  });

  it("matches case, quote, and punctuation differences but stores the original text", () => {
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: "Honestly, Invoicing is SLOW \u2014 \u201cclients\u201d pay late.",
      excerpt: 'invoicing is slow - "clients" pay late',
    });
    expect(verdict).toMatchObject({
      ok: true,
      span: "Invoicing is SLOW \u2014 \u201cclients\u201d pay late.",
    });
  });

  it("accepts the longest segment of an ellipsis-shortened quote only when it is long enough", () => {
    const source = "Clients always pay sixty days late and I cannot plan my rent at all.";
    const long = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: source,
      excerpt: "Clients always pay sixty days late ... rent",
    });
    expect(long).toMatchObject({ ok: true, span: "Clients always pay sixty days late" });
    const short = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: source,
      excerpt: "Clients always ... rent",
    });
    expect(short).toEqual({ ok: false, reason: "NOT_IN_SOURCE" });
  });

  it("still rejects words that are not in the source", () => {
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: "Invoicing is slow",
      excerpt: "Invoicing is very slow",
    });
    expect(verdict).toEqual({ ok: false, reason: "NOT_IN_SOURCE" });
  });

  it("maps a mid-token match to the exact original characters", () => {
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: "abcdef ghijkl",
      excerpt: "cdef ghi",
    });
    expect(verdict).toMatchObject({ ok: true, span: "cdef ghi" });
  });

  it("checks snippets only for the search_snippet origin", () => {
    const input = {
      ...base,
      excerpt: "slow invoices",
      snippets: ["x", "Many say slow   invoices hurt"],
    };
    expect(verifyExcerpt({ ...input, origin: "search_snippet" })).toMatchObject({
      ok: true,
      span: "slow   invoices",
    });
    expect(verifyExcerpt({ ...input, origin: "extracted_content" })).toEqual({
      ok: false,
      reason: "NOT_IN_SOURCE",
    });
    expect(verifyExcerpt({ ...input, origin: "search_snippet", snippets: ["other"] })).toEqual({
      ok: false,
      reason: "NOT_IN_SNIPPET",
    });
  });

  it("rejects empty and too long excerpts without echoing the text", () => {
    expect(verifyExcerpt({ ...base, origin: "extracted_content", excerpt: " \n\t " })).toEqual({
      ok: false,
      reason: "EMPTY",
    });
    const secret = "x".repeat(101);
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: secret,
      excerpt: secret,
    });
    expect(verdict).toEqual({ ok: false, reason: "TOO_LONG" });
    expect(JSON.stringify(verdict)).not.toContain("xxx");
  });

  it("rejects when extracted content is missing", () => {
    expect(verifyExcerpt({ ...base, origin: "extracted_content", excerpt: "a" })).toEqual({
      ok: false,
      reason: "NOT_IN_SOURCE",
    });
  });

  it("hashes the collapsed span like SHA-256 over UTF-8", () => {
    const verdict = verifyExcerpt({
      ...base,
      origin: "extracted_content",
      extractedContent: "caf\u00e9   cr\u00e8me \u{1F600}",
      excerpt: "caf\u00e9 cr\u00e8me \u{1F600}",
    });
    const expected = "19a381b5f4af17256145bf7521e962b2fececad840fc408e47f0914dba6d0efa";
    expect(verdict).toMatchObject({ ok: true, excerptHash: expected });
  });
});

// Feature: evidence-and-opportunities, Property 3: Excerpt and number verification accepts only verbatim, bounded text
describe("verifyExcerpt fixed table (Property 3)", () => {
  const SECRET = "Zq7-confidential-phrase";
  const content = "Teams report that Zq7-confidential-phrase appears in every export.";
  const unrelated = "A different page about gardening tools.";

  type Row = {
    name: string;
    input: Parameters<typeof verifyExcerpt>[0];
    expected: { ok: true; span: string } | { ok: false; reason: string };
  };

  const rows: Row[] = [
    {
      name: "exact span",
      input: { ...base, origin: "extracted_content", extractedContent: content, excerpt: SECRET },
      expected: { ok: true, span: SECRET },
    },
    {
      name: "present only in an unrelated source (snippet holds it, content does not)",
      input: {
        ...base,
        origin: "extracted_content",
        extractedContent: unrelated,
        snippets: [content],
        excerpt: SECRET,
      },
      expected: { ok: false, reason: "NOT_IN_SOURCE" },
    },
    {
      name: "absent from content",
      input: {
        ...base,
        origin: "extracted_content",
        extractedContent: unrelated,
        excerpt: SECRET,
      },
      expected: { ok: false, reason: "NOT_IN_SOURCE" },
    },
    {
      name: "empty after normalization",
      input: { ...base, origin: "extracted_content", extractedContent: content, excerpt: "\n \t" },
      expected: { ok: false, reason: "EMPTY" },
    },
    {
      name: "over the maximum after normalization",
      input: {
        ...base,
        maxChars: SECRET.length - 1,
        origin: "extracted_content",
        extractedContent: content,
        excerpt: SECRET,
      },
      expected: { ok: false, reason: "TOO_LONG" },
    },
    {
      name: "exactly at the maximum",
      input: {
        ...base,
        maxChars: SECRET.length,
        origin: "extracted_content",
        extractedContent: content,
        excerpt: SECRET,
      },
      expected: { ok: true, span: SECRET },
    },
    {
      name: "snippet-origin span present",
      input: { ...base, origin: "search_snippet", snippets: [unrelated, content], excerpt: SECRET },
      expected: { ok: true, span: SECRET },
    },
    {
      name: "snippet-origin span absent (only in extracted content)",
      input: {
        ...base,
        origin: "search_snippet",
        extractedContent: content,
        snippets: [unrelated],
        excerpt: SECRET,
      },
      expected: { ok: false, reason: "NOT_IN_SNIPPET" },
    },
  ];

  it.each(rows)("$name", ({ input, expected }) => {
    const verdict = verifyExcerpt(input);
    if (expected.ok) {
      expect(verdict).toMatchObject({ ok: true, span: expected.span });
      expect(verdict.ok && verdict.excerptHash).toMatch(/^[0-9a-f]{64}$/);
    } else {
      expect(verdict).toEqual({ ok: false, reason: expected.reason });
      expect(JSON.stringify(verdict)).not.toContain("Zq7");
      expect(JSON.stringify(verdict)).not.toContain("confidential");
    }
  });
});

describe("verifyFactNumbers fixed statements (Property 3)", () => {
  it.each([
    ["integer", "Served 42 teams", ["42 teams"], ["43 teams"]],
    ["decimal", "Rating of 4.7", ["rated 4.7 stars"], ["rated 4.8 stars"]],
    ["percentage", "Churn hit 18%", ["churn: 18 percent"], ["churn: 81 percent"]],
    ["currency", "Costs $29", ["$29 per month"], ["$290 per month"]],
    ["grouped digits", "About 1,250,000 users", ["1250000 users"], ["1,250 users"]],
  ])("%s: accepted when present, rejected when absent", (_name, statement, good, bad) => {
    expect(verifyFactNumbers(statement, good)).toBe(true);
    expect(verifyFactNumbers(statement, bad)).toBe(false);
  });

  it("a statement with no numbers is true even with unrelated excerpts", () => {
    expect(verifyFactNumbers("Users dislike manual entry", ["costs $5"])).toBe(true);
  });
});

describe("locateExcerpt", () => {
  const snippet =
    "It's a pain to always keep types updated.\n\nEach time I change my DB models, I need to change the type.";
  const base = { extractedContent: null, snippets: [snippet], maxChars: 500 };

  it("labels a quote found only in a snippet as search_snippet, whatever the model claimed", () => {
    const verdict = locateExcerpt({
      ...base,
      excerpt: "It's a pain to always keep types updated. Each time I change my DB models",
    });
    expect(verdict).toMatchObject({ ok: true, origin: "search_snippet" });
  });

  it("prefers the extracted content when the quote is there", () => {
    const verdict = locateExcerpt({
      ...base,
      extractedContent: `Intro. ${snippet}`,
      excerpt: "keep types updated",
    });
    expect(verdict).toMatchObject({
      ok: true,
      origin: "extracted_content",
      span: "keep types updated",
    });
  });

  it("rejects a quote that appears in neither place, and an empty or too long one", () => {
    expect(locateExcerpt({ ...base, excerpt: "types are always up to date" })).toEqual({
      ok: false,
      reason: "NOT_IN_SOURCE",
    });
    expect(locateExcerpt({ ...base, excerpt: "   " })).toEqual({ ok: false, reason: "EMPTY" });
    expect(locateExcerpt({ ...base, maxChars: 5, excerpt: "keep types updated" })).toEqual({
      ok: false,
      reason: "TOO_LONG",
    });
  });
});

describe("excerptHash", () => {
  it("matches known SHA-256 vectors, including a full block", () => {
    expect(excerptHash("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(excerptHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(excerptHash("a".repeat(64))).toBe(
      "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb",
    );
  });
});

describe("verifyFactNumbers", () => {
  it("accepts statements whose numbers all appear in some excerpt", () => {
    expect(
      verifyFactNumbers("Plans cost $1,200 and 45.5% churn", [
        "costs 1200 per year",
        "churn is 45.5 percent",
      ]),
    ).toBe(true);
  });

  it("rejects a number no excerpt contains", () => {
    expect(verifyFactNumbers("Costs $15", ["costs $150"])).toBe(false);
    expect(verifyFactNumbers("Churn is 1.200", ["churn 1.2"])).toBe(false);
  });

  it("accepts a statement with no numbers and rejects numbers with no excerpts", () => {
    expect(verifyFactNumbers("No figures here", [])).toBe(true);
    expect(verifyFactNumbers("30% of users", [])).toBe(false);
  });
});
