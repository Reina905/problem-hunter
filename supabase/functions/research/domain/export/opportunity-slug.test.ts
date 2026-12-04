import { describe, expect, it } from "vitest";

import { opportunitySlug, RESERVED_DEVICE_NAMES } from "./opportunity-slug.ts";

const ID = "ABCDEF12-3456-7890-abcd-ef1234567890";
const FALLBACK = "opportunity-abcdef12";
const PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// Feature: application, Property 4: The Opportunity_Slug is always a safe, pattern-conforming name
// Validates: Requirements 26.10, 26.11
const table: ReadonlyArray<{ label: string; name: string; expected?: string }> = [
  { label: "accented", name: "Café Résumé Ñandú", expected: "cafe-resume-nandu" },
  { label: "non-Latin", name: "日本語のアプリ", expected: FALLBACK },
  { label: "Cyrillic", name: "Привет", expected: FALLBACK },
  { label: "parent traversal", name: "../", expected: FALLBACK },
  { label: "backslash traversal", name: "..\\", expected: FALLBACK },
  { label: "traversal with text", name: "../../etc/passwd", expected: "etc-passwd" },
  { label: "absolute path", name: "/etc/passwd", expected: "etc-passwd" },
  { label: "control characters", name: "a\u0000b\u001f\n\tc\u007f", expected: "a-b-c" },
  { label: "empty", name: "", expected: FALLBACK },
  { label: "300 characters", name: "a".repeat(300) },
  { label: "300 words", name: "word ".repeat(60) },
  { label: "right-to-left", name: "مرحبا بالعالم", expected: FALLBACK },
  { label: "RTL mixed with Latin", name: "مرحبا Invoice שלום Tool", expected: "invoice-tool" },
  { label: "dot-only", name: "....", expected: FALLBACK },
  ...[...RESERVED_DEVICE_NAMES].map((name) => ({
    label: `reserved ${name}`,
    name,
    expected: FALLBACK,
  })),
  { label: "reserved upper case", name: "CON", expected: FALLBACK },
];

describe("opportunitySlug", () => {
  it.each(table)("returns a safe slug for $label", ({ name, expected }) => {
    const slug = opportunitySlug(name, ID);
    expect(slug).toMatch(PATTERN);
    expect(slug.length).toBeLessThanOrEqual(48);
    expect(slug).not.toContain("..");
    expect(slug).not.toContain("/");
    expect(slug).not.toContain("\\");
    if (expected !== undefined) expect(slug).toBe(expected);
  });

  it("truncates to 48 characters without a trailing hyphen", () => {
    expect(opportunitySlug("a".repeat(300), ID)).toBe("a".repeat(48));
    const slug = opportunitySlug(`${"a".repeat(47)} b`, ID);
    expect(slug).toBe("a".repeat(47));
  });

  it("falls back for a reserved name only after normalization", () => {
    expect(opportunitySlug("Com 1", ID)).toBe("com-1");
    expect(opportunitySlug("com1", ID)).toBe(FALLBACK);
  });

  it("is deterministic, including for ids without hex characters", () => {
    expect(opportunitySlug("", "zzz")).toBe(opportunitySlug("", "zzz"));
    expect(opportunitySlug("", "zzz")).toMatch(/^opportunity-[0-9a-f]{8}$/);
  });
});
