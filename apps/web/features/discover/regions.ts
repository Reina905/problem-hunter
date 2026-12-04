/** The Region_List offered by the Region_Combobox (Requirement 40.2). */
export interface RegionOption {
  readonly id: string;
  readonly label: string;
  readonly group: "world-region";
}

function slug(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function build(labels: readonly string[], group: RegionOption["group"]): RegionOption[] {
  return labels.map((label) => ({ id: `${group}-${slug(label)}`, label, group }));
}

const WORLD_REGIONS: readonly string[] = [
  "Latin America",
  "North America",
  "Europe",
  "Africa",
  "Middle East",
  "South Asia",
  "East and Southeast Asia",
  "Oceania",
];

/**
 * Research runs by world region only, so the list offers no countries and the form accepts
 * only a listed region.
 */
export const REGION_LIST: readonly RegionOption[] = build(WORLD_REGIONS, "world-region");

/** The listed region whose label matches `text` (case, accents, and spacing ignored), if any. */
export function findListedRegion(text: string): RegionOption | undefined {
  const key = regionKey(text);
  return REGION_LIST.find((option) => regionKey(option.label) === key);
}

function regionKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
