import { describe, expect, it } from "vitest";
import { ResearchConfigurationSchema } from "./research-configuration.js";

const valid = { audience: "Freelance designers", region: "Chile", languages: ["es"] };

const SENTINEL = "SENTINEL-rejected-value";

interface AcceptedFixture {
  readonly name: string;
  readonly input: unknown;
  readonly expected: Record<string, unknown>;
}

interface RejectedFixture {
  readonly name: string;
  readonly input: unknown;
  /** Expected `path.join(".")` and rule name of at least one issue. */
  readonly path: string;
  readonly rule: string;
}

const nfd = "e\u0301"; // "é" decomposed
const nfc = "\u00e9";

const accepted: readonly AcceptedFixture[] = [
  { name: "plain valid input", input: valid, expected: valid },
  {
    name: "minimum lengths (2) for every text field",
    input: { audience: "ab", region: "cd", industry: "ef", languages: ["en"] },
    expected: { audience: "ab", region: "cd", industry: "ef", languages: ["en"] },
  },
  {
    name: "maximum lengths (200/100/100)",
    input: {
      audience: "a".repeat(200),
      region: "r".repeat(100),
      industry: "i".repeat(100),
      languages: ["en"],
    },
    expected: {
      audience: "a".repeat(200),
      region: "r".repeat(100),
      industry: "i".repeat(100),
      languages: ["en"],
    },
  },
  {
    name: "NFD text is normalized to NFC",
    input: { ...valid, audience: `${nfd}${nfd}`, region: `Pe${nfd}` },
    expected: { ...valid, audience: `${nfc}${nfc}`, region: `Pe${nfc}` },
  },
  {
    name: "NFC length limit is measured after normalization",
    input: { ...valid, audience: nfd.repeat(200) },
    expected: { ...valid, audience: nfc.repeat(200) },
  },
  {
    name: "whitespace runs collapse and edges are trimmed",
    input: {
      audience: "  small \t\n  business   owners ",
      region: "\u00a0Buenos   Aires\u00a0",
      industry: " retail \r\n trade ",
      languages: ["es"],
    },
    expected: {
      audience: "small business owners",
      region: "Buenos Aires",
      industry: "retail trade",
      languages: ["es"],
    },
  },
  { name: "industry omitted", input: valid, expected: valid },
  {
    name: "industry empty string is dropped",
    input: { ...valid, industry: "" },
    expected: valid,
  },
  {
    name: "industry whitespace only is dropped",
    input: { ...valid, industry: " \t\n " },
    expected: valid,
  },
  {
    name: "language codes are lowercased",
    input: { ...valid, languages: ["ES", "En"] },
    expected: { ...valid, languages: ["es", "en"] },
  },
  {
    name: "duplicate and mixed-case codes keep first occurrence order",
    input: { ...valid, languages: ["EN", "es", "en", "ES", "fr", "En"] },
    expected: { ...valid, languages: ["en", "es", "fr"] },
  },
  {
    name: "five distinct languages",
    input: { ...valid, languages: ["en", "es", "fr", "de", "pt"] },
    expected: { ...valid, languages: ["en", "es", "fr", "de", "pt"] },
  },
  {
    name: "six submitted languages that reduce to five after de-duplication",
    input: { ...valid, languages: ["en", "es", "fr", "de", "pt", "EN"] },
    expected: { ...valid, languages: ["en", "es", "fr", "de", "pt"] },
  },
  {
    name: "letter case of audience, region and industry is preserved",
    input: {
      audience: "SaaS Founders",
      region: "NEW zealand",
      industry: "FinTech",
      languages: ["en"],
    },
    expected: {
      audience: "SaaS Founders",
      region: "NEW zealand",
      industry: "FinTech",
      languages: ["en"],
    },
  },
];

const rejected: readonly RejectedFixture[] = [
  // length limits
  {
    name: "audience below minimum",
    input: { ...valid, audience: "a" },
    path: "audience",
    rule: "too_short",
  },
  {
    name: "audience above maximum",
    input: { ...valid, audience: "a".repeat(201) },
    path: "audience",
    rule: "too_long",
  },
  {
    name: "region below minimum",
    input: { ...valid, region: "r" },
    path: "region",
    rule: "too_short",
  },
  {
    name: "region above maximum",
    input: { ...valid, region: "r".repeat(101) },
    path: "region",
    rule: "too_long",
  },
  {
    name: "industry below minimum",
    input: { ...valid, industry: "i" },
    path: "industry",
    rule: "too_short",
  },
  {
    name: "industry above maximum",
    input: { ...valid, industry: "i".repeat(101) },
    path: "industry",
    rule: "too_long",
  },
  {
    name: "length measured after normalization (NFD single character)",
    input: { ...valid, audience: nfd },
    path: "audience",
    rule: "too_short",
  },
  {
    name: "whitespace-only audience is empty after normalization",
    input: { ...valid, audience: " \t \n " },
    path: "audience",
    rule: "too_short",
  },
  // languages
  {
    name: "six distinct languages",
    input: { ...valid, languages: ["en", "es", "fr", "de", "pt", "it"] },
    path: "languages",
    rule: "too_many_languages",
  },
  {
    name: "empty languages",
    input: { ...valid, languages: [] },
    path: "languages",
    rule: "too_few_languages",
  },
  {
    name: "three-letter language code",
    input: { ...valid, languages: ["eng"] },
    path: "languages.0",
    rule: "invalid_language_code",
  },
  {
    name: "non-letter language code",
    input: { ...valid, languages: ["e1"] },
    path: "languages.0",
    rule: "invalid_language_code",
  },
  {
    name: "empty language code",
    input: { ...valid, languages: [""] },
    path: "languages.0",
    rule: "invalid_language_code",
  },
  // non-string fields
  {
    name: "audience is a number",
    input: { ...valid, audience: 42 },
    path: "audience",
    rule: "invalid_type",
  },
  {
    name: "region is null",
    input: { ...valid, region: null },
    path: "region",
    rule: "invalid_type",
  },
  {
    name: "industry is a number",
    input: { ...valid, industry: 7 },
    path: "industry",
    rule: "invalid_type",
  },
  {
    name: "languages is a string",
    input: { ...valid, languages: "en" },
    path: "languages",
    rule: "invalid_type",
  },
  {
    name: "languages contains a number",
    input: { ...valid, languages: ["en", 5] },
    path: "languages.1",
    rule: "invalid_type",
  },
  { name: "input is not an object", input: "audience", path: "", rule: "invalid_type" },
  // missing fields
  {
    name: "audience missing",
    input: { region: "Chile", languages: ["es"] },
    path: "audience",
    rule: "invalid_type",
  },
  {
    name: "region missing",
    input: { audience: "Freelance designers", languages: ["es"] },
    path: "region",
    rule: "invalid_type",
  },
  {
    name: "languages missing",
    input: { audience: "Freelance designers", region: "Chile" },
    path: "languages",
    rule: "invalid_type",
  },
  // extra fields
  ...["scope", "sources", "status", "userId", "anonymousSessionId", "isSaved", "other"].map(
    (key): RejectedFixture => ({
      name: `extra field ${key}`,
      input: { ...valid, [key]: "x" },
      path: "",
      rule: "unrecognized_keys",
    }),
  ),
  // control characters (every text field)
  {
    name: "NUL in audience",
    input: { ...valid, audience: "ab\u0000cd" },
    path: "audience",
    rule: "forbidden_character",
  },
  {
    name: "ESC in region",
    input: { ...valid, region: "Ch\u001bile" },
    path: "region",
    rule: "forbidden_character",
  },
  {
    name: "DEL in industry",
    input: { ...valid, industry: "re\u007ftail" },
    path: "industry",
    rule: "forbidden_character",
  },
  {
    name: "C1 control (NEL) in audience",
    input: { ...valid, audience: "ab\u0085cd" },
    path: "audience",
    rule: "forbidden_character",
  },
  {
    name: "control character in a language",
    input: { ...valid, languages: ["e\u0001"] },
    path: "languages.0",
    rule: "forbidden_character",
  },
  // bidirectional characters
  {
    name: "RLO in audience",
    input: { ...valid, audience: "ab\u202ecd" },
    path: "audience",
    rule: "forbidden_character",
  },
  {
    name: "LRE in region",
    input: { ...valid, region: "Ch\u202ai" },
    path: "region",
    rule: "forbidden_character",
  },
  {
    name: "isolate (LRI) in industry",
    input: { ...valid, industry: "re\u2066tail" },
    path: "industry",
    rule: "forbidden_character",
  },
  {
    name: "isolate (PDI) in audience",
    input: { ...valid, audience: "ab\u2069cd" },
    path: "audience",
    rule: "forbidden_character",
  },
];

function parse(input: unknown) {
  return ResearchConfigurationSchema.safeParse(input);
}

describe("ResearchConfigurationSchema accepted fixtures", () => {
  it.each(accepted)("normalizes: $name", ({ input, expected }) => {
    const result = parse(input);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toStrictEqual(expected);
  });

  // Feature: research-core, Property 1: Normalization is idempotent
  // Validates: Requirements 4.6, 16.1
  it.each(accepted)("is idempotent: $name", ({ input }) => {
    const first = parse(input);
    expect(first.success).toBe(true);
    if (!first.success) return;
    const second = parse(first.data);
    expect(second.success).toBe(true);
    if (second.success) expect(second.data).toStrictEqual(first.data);
  });

  // Feature: research-core, Property 2: Normalization round-trips through JSON
  // Validates: Requirements 4.7, 16.1
  it.each(accepted)("round-trips through JSON: $name", ({ input }) => {
    const first = parse(input);
    expect(first.success).toBe(true);
    if (!first.success) return;
    const reparsed = parse(JSON.parse(JSON.stringify(first.data)));
    expect(reparsed.success).toBe(true);
    if (reparsed.success) expect(reparsed.data).toStrictEqual(first.data);
  });

  it("omits the industry key when it is empty", () => {
    const result = parse({ ...valid, industry: "  " });
    expect(result.success && "industry" in result.data).toBe(false);
  });
});

describe("ResearchConfigurationSchema rejected fixtures", () => {
  it.each(rejected)("rejects: $name", ({ input, path, rule }) => {
    const result = parse(input);
    expect(result.success).toBe(false);
    if (result.success) return;
    const found = result.error.issues.some(
      (issue) => issue.path.join(".") === path && issue.message === rule,
    );
    expect(found, JSON.stringify(result.error.issues)).toBe(true);
  });

  it.each(rejected)("failure details hold only paths and rule names: $name", ({ input }) => {
    const result = parse(input);
    expect(result.success).toBe(false);
    if (result.success) return;
    for (const issue of result.error.issues) {
      expect(issue.message).toMatch(/^[a-z_]+$/);
      expect("input" in issue).toBe(false);
    }
  });

  it("never echoes rejected values in failure details", () => {
    const bad: readonly unknown[] = [
      { ...valid, audience: `${SENTINEL}\u0000` },
      { ...valid, region: `${SENTINEL}\u202e` },
      { ...valid, industry: `${SENTINEL}\u2066` },
      { ...valid, languages: [`${SENTINEL}`, "e1"] },
      { ...valid, audience: "x".repeat(201) + SENTINEL },
      { ...valid, languages: [SENTINEL, "en", "es", "fr", "de", "pt"] },
      // Unknown key names are reported in `keys` (a field name, not a value); the value is not.
      { ...valid, scope: SENTINEL },
      { ...valid, audience: { nested: SENTINEL } },
      { ...valid, languages: [{ code: SENTINEL }] },
    ];
    for (const input of bad) {
      const result = parse(input);
      expect(result.success).toBe(false);
      if (result.success) continue;
      const serialized = JSON.stringify(result.error.issues);
      expect(serialized).not.toContain(SENTINEL);
      expect(result.error.message).not.toContain(SENTINEL);
    }
  });
});
