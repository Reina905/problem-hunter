import { describe, expect, it } from "vitest";
import { ICON_COMPONENTS, ICON_IDS } from "./Icon";
import { KIND_MARKERS, STATUS_BADGES } from "../labels/label-tables";

const STAGE_IDS = [
  "stage-audience",
  "stage-discovery",
  "stage-validation",
  "stage-market",
  "stage-gaps",
  "stage-opportunity",
  "stage-evaluation",
  "stage-audit",
] as const;

describe("icon map", () => {
  it("maps each identifier to a distinct lucide component", () => {
    const components = ICON_IDS.map((id) => ICON_COMPONENTS[id]);
    expect(new Set(components).size).toBe(ICON_IDS.length);
  });

  it("contains every identifier used by the label tables", () => {
    const used = [
      ...Object.values(KIND_MARKERS).map((entry) => entry.icon),
      ...Object.values(STATUS_BADGES).map((entry) => entry.icon),
    ];
    for (const id of used) expect(ICON_IDS).toContain(id);
  });

  it("has eight distinct stage identifiers", () => {
    for (const id of STAGE_IDS) expect(ICON_IDS).toContain(id);
    expect(new Set(STAGE_IDS.map((id) => ICON_COMPONENTS[id])).size).toBe(8);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(ICON_COMPONENTS)).toBe(true);
  });
});
