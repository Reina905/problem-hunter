import { describe, expect, it } from "vitest";
import { validatePersona } from "./persona.ts";

const valid = {
  label: "ai_synthesized",
  descriptiveLabel: "Solo freelance designer",
  summary: "Works alone and tracks invoices by hand.",
  goals: ["Get paid on time"],
  frustrations: ["Chasing late payments"],
  currentWorkarounds: ["Spreadsheet reminders"],
};

const withSummary = (summary: string) => ({ ...valid, summary });

describe("validatePersona", () => {
  it("accepts a valid persona", () => {
    expect(validatePersona(valid)).toEqual({ ok: true, persona: valid });
  });

  it.each([
    ["missing label", { ...valid, label: undefined }],
    ["wrong label", { ...valid, label: "real_person" }],
    ["extra field", { ...valid, quote: "x" }],
    ["not an object", "persona"],
  ])("rejects %s with SCHEMA", (_name, input) => {
    expect(validatePersona(input)).toEqual({ ok: false, reason: "SCHEMA" });
  });

  it("accepts a three-word quoted span", () => {
    expect(validatePersona(withSummary('Calls it "a total mess" often.')).ok).toBe(true);
  });

  it.each([
    ["straight", 'Says "I never get paid on time" daily.'],
    ["curly", "Says \u201CI never get paid on time\u201D daily."],
    ["nested", 'Says "he told me \u201Cwait\u201D again" daily.'],
    ["unterminated", 'Says "I never get paid on time'],
  ])("rejects a four-word %s quotation with QUOTED_SPAN", (_name, text) => {
    expect(validatePersona(withSummary(text))).toEqual({ ok: false, reason: "QUOTED_SPAN" });
  });

  it("rejects a quotation inside a list field", () => {
    const input = { ...valid, goals: ['"get paid on every single job"'] };
    expect(validatePersona(input)).toEqual({ ok: false, reason: "QUOTED_SPAN" });
  });

  it("does not treat apostrophes as quotation", () => {
    expect(
      validatePersona(withSummary("Doesn\u2019t trust tools that don\u2019t sync reliably.")).ok,
    ).toBe(true);
  });

  it.each([
    "See https://example.com/page",
    "Visit www.example.org",
    "Open example.com now",
    "Run javascript:alert(1)",
  ])("rejects URL %s with EMBEDDED_URL", (text) => {
    expect(validatePersona(withSummary(text))).toEqual({ ok: false, reason: "EMBEDDED_URL" });
  });

  // Feature: evidence-and-opportunities, Property 9: The Persona validator rejects quotations, URLs, and markup
  // **Validates: Requirements 18.5, 18.6, 18.7**
  it.each([
    ["valid persona", valid, { ok: true, persona: valid }],
    [
      "three-word quotation in a frustration",
      { ...valid, frustrations: ['Hates "waiting for payment" always'] },
      { ok: true, persona: { ...valid, frustrations: ['Hates "waiting for payment" always'] } },
    ],
    [
      "four-word quotation in a workaround",
      { ...valid, currentWorkarounds: ['Tells clients "pay me by Friday"'] },
      { ok: false, reason: "QUOTED_SPAN" },
    ],
    [
      "nested quotation with short inner span",
      { ...valid, summary: 'Says "she said \u2018soon\u2019 to me twice"' },
      { ok: false, reason: "QUOTED_SPAN" },
    ],
    [
      "URL in descriptive label",
      { ...valid, descriptiveLabel: "Designer at https://evil.test" },
      { ok: false, reason: "EMBEDDED_URL" },
    ],
    [
      "HTML tag in a goal",
      { ...valid, goals: ["<img src=x onerror=1>"] },
      { ok: false, reason: "MARKUP" },
    ],
    [
      "missing label",
      (({ label: _label, ...rest }) => rest)(valid),
      { ok: false, reason: "SCHEMA" },
    ],
    ["extra field", { ...valid, avatarUrl: "x" }, { ok: false, reason: "SCHEMA" }],
  ])("Property 9 fixture: %s", (_name, input, expected) => {
    expect(validatePersona(input)).toEqual(expected);
  });

  it.each([
    "<b>bold</b>",
    "<script>x</script>",
    "![img](a)",
    "[link](b)",
    "a &lt; b",
    "use `code`",
  ])("rejects markup %s with MARKUP", (text) => {
    expect(validatePersona(withSummary(text))).toEqual({ ok: false, reason: "MARKUP" });
  });
});
