import { describe, expect, it } from "vitest";
import {
  SCORE_DIMENSIONS,
  ScoreViewSchema,
  type Coverage,
  type ObservedFrequency,
  type ScoreDimension,
} from "@problem-hunter/contracts";
import {
  SCORE_DIRECTION,
  commercialScoresAllowed,
  competitionScore,
  frequencyScore,
} from "./scores.ts";

// Feature: evidence-and-opportunities, Property 8: Score rules keep estimates labeled and null without evidence
// **Validates: Requirements 18.9, 18.10, 18.11, 18.13**

const frequencies: ObservedFrequency[] = ["isolated", "recurring", "widespread"];

describe("frequencyScore", () => {
  it.each(frequencies.flatMap((f) => [0, 1, 2, 3, 4, 5, 6, 50].map((n) => [f, n] as const)))(
    "returns an integer from 0 to 100 for %s with %i independent sources",
    (observed, count) => {
      const value = frequencyScore(observed, count);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    },
  );

  it("equals the base value at the expected count", () => {
    expect(frequencyScore("isolated", 1)).toBe(20);
    expect(frequencyScore("recurring", 2)).toBe(55);
    expect(frequencyScore("widespread", 4)).toBe(85);
  });

  it("moves 3 points per source and caps the count at 6", () => {
    expect(frequencyScore("recurring", 3)).toBe(58);
    expect(frequencyScore("recurring", 1)).toBe(52);
    expect(frequencyScore("widespread", 6)).toBe(91);
    expect(frequencyScore("widespread", 600)).toBe(91);
  });

  it("clamps at 0 and handles negative or fractional counts", () => {
    expect(frequencyScore("isolated", -5)).toBe(17);
    expect(frequencyScore("recurring", 2.9)).toBe(55);
  });
});

describe("competitionScore", () => {
  it("is null with no linked competitors", () => {
    expect(competitionScore([])).toBeNull();
  });

  it("maps each coverage to its pressure", () => {
    expect(competitionScore(["none"])).toBe(15);
    expect(competitionScore(["partial"])).toBe(55);
    expect(competitionScore(["full"])).toBe(90);
  });

  it("rises with stronger coverage and uses the strongest competitor", () => {
    const none = competitionScore(["none"]) as number;
    const partial = competitionScore(["partial"]) as number;
    const full = competitionScore(["full"]) as number;
    expect(none).toBeLessThan(partial);
    expect(partial).toBeLessThan(full);
    expect(competitionScore(["none", "full", "partial"])).toBe(full);
    expect(competitionScore(["none", "partial"])).toBe(partial);
  });

  it("is independent of order and duplicates", () => {
    const a: Coverage[] = ["partial", "none"];
    expect(competitionScore(a)).toBe(competitionScore([...a].reverse()));
    expect(competitionScore(["partial", "partial", "none"])).toBe(competitionScore(a));
  });
});

describe("commercialScoresAllowed", () => {
  it("allows commercial dimensions only with commercial support", () => {
    expect(commercialScoresAllowed(true)).toBe(true);
    expect(commercialScoresAllowed(false)).toBe(false);
  });
});

describe("SCORE_DIRECTION", () => {
  it("covers every dimension and only competition is higher_is_worse", () => {
    expect(Object.keys(SCORE_DIRECTION).sort()).toEqual([...SCORE_DIMENSIONS].sort());
    for (const dimension of SCORE_DIMENSIONS) {
      expect(SCORE_DIRECTION[dimension]).toBe(
        dimension === "competition" ? "higher_is_worse" : "higher_is_better",
      );
    }
  });
});

describe("response mapping", () => {
  const toView = (dimension: ScoreDimension, value: number | null) => ({
    dimension,
    value,
    direction: SCORE_DIRECTION[dimension],
    rationale: null,
    label: "ai_estimate" as const,
  });

  it("accepts every dimension with the ai_estimate label, with a value or null", () => {
    for (const dimension of SCORE_DIMENSIONS) {
      expect(ScoreViewSchema.safeParse(toView(dimension, 42)).success).toBe(true);
      expect(ScoreViewSchema.safeParse(toView(dimension, null)).success).toBe(true);
    }
  });

  it("accepts computed scores and rejects a missing or different label", () => {
    expect(
      ScoreViewSchema.safeParse(toView("frequency", frequencyScore("recurring", 3))).success,
    ).toBe(true);
    expect(
      ScoreViewSchema.safeParse(toView("competition", competitionScore(["full"]))).success,
    ).toBe(true);
    const { label: _label, ...unlabeled } = toView("frequency", 50);
    expect(ScoreViewSchema.safeParse(unlabeled).success).toBe(false);
    expect(
      ScoreViewSchema.safeParse({ ...toView("frequency", 50), label: "measured" }).success,
    ).toBe(false);
  });
});
