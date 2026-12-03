import { SOURCE_TYPES } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { SEARCHABLE_SOURCE_TYPES, SearchRequestSchema } from "./search-provider.ts";

describe("SEARCHABLE_SOURCE_TYPES", () => {
  it("equals SOURCE_TYPES minus official_statistics", () => {
    const expected = SOURCE_TYPES.filter((type) => type !== "official_statistics");
    expect([...SEARCHABLE_SOURCE_TYPES]).toEqual(expected);
    expect(SEARCHABLE_SOURCE_TYPES).not.toContain("official_statistics");
  });
});

describe("SearchRequestSchema", () => {
  const base = { query: "invoice pain", sourceType: "community" } as const;

  it("applies defaults maxResults 10 and searchDepth basic", () => {
    const parsed = SearchRequestSchema.parse(base);
    expect(parsed.maxResults).toBe(10);
    expect(parsed.searchDepth).toBe("basic");
  });

  it("trims the query", () => {
    expect(SearchRequestSchema.parse({ ...base, query: "  hello  " }).query).toBe("hello");
  });

  it("rejects empty and whitespace-only queries", () => {
    expect(SearchRequestSchema.safeParse({ ...base, query: "" }).success).toBe(false);
    expect(SearchRequestSchema.safeParse({ ...base, query: "   " }).success).toBe(false);
  });

  it("enforces the 400-character query bound after trimming", () => {
    expect(SearchRequestSchema.safeParse({ ...base, query: "a".repeat(400) }).success).toBe(true);
    expect(SearchRequestSchema.safeParse({ ...base, query: "a".repeat(401) }).success).toBe(false);
    expect(SearchRequestSchema.safeParse({ ...base, query: ` ${"a".repeat(400)} ` }).success).toBe(
      true,
    );
  });

  it("enforces maxResults between 1 and 20 as integers", () => {
    for (const ok of [1, 20]) {
      expect(SearchRequestSchema.safeParse({ ...base, maxResults: ok }).success).toBe(true);
    }
    for (const bad of [0, 21, 1.5]) {
      expect(SearchRequestSchema.safeParse({ ...base, maxResults: bad }).success).toBe(false);
    }
  });

  it("rejects official_statistics, unknown keys, and invalid country codes", () => {
    expect(
      SearchRequestSchema.safeParse({ ...base, sourceType: "official_statistics" }).success,
    ).toBe(false);
    expect(SearchRequestSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(SearchRequestSchema.safeParse({ ...base, countryCode: "us" }).success).toBe(false);
    expect(SearchRequestSchema.safeParse({ ...base, countryCode: "US" }).success).toBe(true);
  });
});
