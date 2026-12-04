import { ResearchConfigurationSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { DISCOVER_PLACEHOLDERS } from "./discover-model.ts";
import { findListedRegion, REGION_LIST } from "./regions.ts";

describe("REGION_LIST (Requirement 40.2)", () => {
  it("offers the world regions only, with no countries", () => {
    expect(REGION_LIST.map((entry) => entry.label)).toEqual([
      "Latin America",
      "North America",
      "Europe",
      "Africa",
      "Middle East",
      "South Asia",
      "East and Southeast Asia",
      "Oceania",
    ]);
    expect(REGION_LIST.every((entry) => entry.group === "world-region")).toBe(true);
  });
  it("matches a typed region regardless of case, accents, and spacing, and no country", () => {
    expect(findListedRegion("  latin   AMÉRICA ")?.label).toBe("Latin America");
    expect(findListedRegion("Chile")).toBeUndefined();
    expect(findListedRegion("")).toBeUndefined();
  });
  it("has unique labels and ids of 2 to 80 characters", () => {
    expect(new Set(REGION_LIST.map((entry) => entry.label)).size).toBe(REGION_LIST.length);
    expect(new Set(REGION_LIST.map((entry) => entry.id)).size).toBe(REGION_LIST.length);
    for (const entry of REGION_LIST) {
      expect(entry.label.length).toBeGreaterThanOrEqual(2);
      expect(entry.label.length).toBeLessThanOrEqual(80);
    }
  });

  it("accepts every label under ResearchConfigurationSchema", () => {
    for (const entry of REGION_LIST) {
      const parsed = ResearchConfigurationSchema.safeParse({
        audience: "Freelance designers",
        region: entry.label,
        languages: ["en"],
      });
      expect(parsed.success, entry.label).toBe(true);
    }
  });
});

describe("DISCOVER_PLACEHOLDERS (Requirement 40.12)", () => {
  it("holds the four exact texts", () => {
    expect(DISCOVER_PLACEHOLDERS).toEqual({
      region: "Choose a region",
      audience: "Describe who you want to research",
      languages: "Choose one to five languages",
      industry: "Optional, for example creative services",
    });
  });
});
