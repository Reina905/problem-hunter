import { ResearchConfigurationSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { DISCOVER_PLACEHOLDERS } from "./discover-model.ts";
import { REGION_LIST } from "./regions.ts";

describe("REGION_LIST (Requirement 40.2)", () => {
  const worldRegions = REGION_LIST.filter((entry) => entry.group === "world-region");
  const countries = REGION_LIST.filter((entry) => entry.group === "country");

  it("has at least 8 world regions followed by at least 40 countries", () => {
    expect(worldRegions.length).toBeGreaterThanOrEqual(8);
    expect(countries.length).toBeGreaterThanOrEqual(40);
    expect(REGION_LIST.slice(0, worldRegions.length)).toEqual(worldRegions);
  });

  it("lists countries alphabetically", () => {
    const labels = countries.map((entry) => entry.label);
    const sorted = [...labels].sort((a, b) => a.localeCompare(b, "en"));
    expect(labels).toEqual(sorted);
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
      region: "Type or choose a region or country",
      audience: "Describe who you want to research",
      languages: "Choose one to five languages",
      industry: "Optional, for example creative services",
    });
  });
});
