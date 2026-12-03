import { describe, expect, it } from "vitest";
import { observedFrequency, validationStatus } from "./frequency.ts";
import {
  dependentGroups,
  independentSourceCount,
  type SourceEvidenceInput,
} from "./source-independence.ts";

const source = (id: string, over: Partial<SourceEvidenceInput> = {}): SourceEvidenceInput => ({
  sourceId: id,
  contentHash: `hash-${id}`,
  canonicalUrl: `https://example.com/${id}`,
  content: null,
  excerpts: [`unique words only for source ${id} here`],
  ...over,
});

describe("dependentGroups", () => {
  it("keeps distinct sources apart", () => {
    expect(independentSourceCount([source("a"), source("b")])).toBe(2);
  });

  it("merges equal content hashes", () => {
    expect(
      dependentGroups([source("a", { contentHash: "x" }), source("b", { contentHash: "x" })]),
    ).toEqual([["a", "b"]]);
  });

  it("merges excerpts with containment >= 0.8", () => {
    const long = "the invoice tool keeps failing on every single export today";
    const copy = `${long} and nobody answers`;
    expect(
      independentSourceCount([
        source("a", { excerpts: [long] }),
        source("b", { excerpts: [copy] }),
      ]),
    ).toBe(1);
  });

  it("never overlaps empty shingle sets", () => {
    expect(
      independentSourceCount([
        source("a", { excerpts: ["too short"] }),
        source("b", { excerpts: ["too short"] }),
      ]),
    ).toBe(2);
  });

  it("merges when content contains the other canonical URL, transitively", () => {
    const groups = dependentGroups([
      source("a", { content: "see https://example.com/b" }),
      source("b"),
      source("c", { content: "via https://example.com/b" }),
      source("d"),
    ]);
    expect(groups).toEqual([["a", "b", "c"], ["d"]]);
  });
});

// Feature: evidence-and-opportunities, Property 4: Source independence merges duplicates and copies and keeps distinct sources apart
describe("Property 4: source independence over fixed source sets", () => {
  const words = (prefix: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `${prefix}${i}`);
  // Small excerpt: 102 words = 100 shingles. A prefix of (shared + 2) words
  // shares exactly `shared` shingles; the rest of the other excerpt is unique.
  const smallExcerpt = words("w", 102).join(" ");
  const withSharedShingles = (shared: number): string =>
    [...words("w", shared + 2), ...words("x", 30)].join(" ");

  const groupsOf = (sources: SourceEvidenceInput[]): string[][] => dependentGroups(sources);

  it("merges equal content hashes only", () => {
    const sources = [
      source("a", { contentHash: "same" }),
      source("b", { contentHash: "same" }),
      source("c"),
    ];
    expect(groupsOf(sources)).toEqual([["a", "b"], ["c"]]);
  });

  it("merges at containment 0.80 but not at 0.79", () => {
    const at80 = [
      source("a", { excerpts: [smallExcerpt] }),
      source("b", { excerpts: [withSharedShingles(80)] }),
    ];
    const at79 = [
      source("a", { excerpts: [smallExcerpt] }),
      source("b", { excerpts: [withSharedShingles(79)] }),
    ];
    expect(groupsOf(at80)).toEqual([["a", "b"]]);
    expect(groupsOf(at79)).toEqual([["a"], ["b"]]);
  });

  it("merges a source whose content cites another canonical URL", () => {
    const sources = [
      source("a", { content: "originally posted at https://example.com/b" }),
      source("b"),
      source("c"),
    ];
    expect(groupsOf(sources)).toEqual([["a", "b"], ["c"]]);
  });

  it("keeps unrelated sources apart and counts a single source as one", () => {
    expect(independentSourceCount([source("a"), source("b"), source("c")])).toBe(3);
    expect(independentSourceCount([source("a")])).toBe(1);
    expect(independentSourceCount([])).toBe(0);
  });

  it("count equals the number of groups and never exceeds the number of records", () => {
    const sets: SourceEvidenceInput[][] = [
      [source("a", { contentHash: "x" }), source("b", { contentHash: "x" }), source("c")],
      [
        source("a", { excerpts: [smallExcerpt] }),
        source("b", { excerpts: [withSharedShingles(80)] }),
      ],
      [source("a", { content: "see https://example.com/b" }), source("b"), source("c")],
      [source("a")],
      [source("a"), source("b")],
    ];
    for (const sources of sets) {
      const groups = dependentGroups(sources);
      expect(independentSourceCount(sources)).toBe(groups.length);
      expect(groups.length).toBeLessThanOrEqual(sources.length);
      expect(groups.flat().sort()).toEqual(sources.map((s) => s.sourceId).sort());
    }
  });
});

describe("frequency", () => {
  it("maps counts to frequency", () => {
    expect([1, 2, 3, 4, 9].map(observedFrequency)).toEqual([
      "isolated",
      "recurring",
      "recurring",
      "widespread",
      "widespread",
    ]);
    expect(() => observedFrequency(0)).toThrow(RangeError);
  });

  it("maps counts to validation status", () => {
    expect(validationStatus(2)).toBe("validated");
    expect(validationStatus(1)).toBe("weak");
    expect(validationStatus(1, false)).toBe("candidate");
  });
});
