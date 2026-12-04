/** The Region_List offered by the Region_Combobox (Requirement 40.2). */
export interface RegionOption {
  readonly id: string;
  readonly label: string;
  readonly group: "world-region" | "country";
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

/** Countries in alphabetical order by display name. */
const COUNTRIES: readonly string[] = [
  "Argentina",
  "Australia",
  "Austria",
  "Bangladesh",
  "Belgium",
  "Brazil",
  "Canada",
  "Chile",
  "China",
  "Colombia",
  "Denmark",
  "Egypt",
  "Finland",
  "France",
  "Germany",
  "Ghana",
  "Greece",
  "India",
  "Indonesia",
  "Ireland",
  "Israel",
  "Italy",
  "Japan",
  "Kenya",
  "Malaysia",
  "México",
  "Netherlands",
  "New Zealand",
  "Nigeria",
  "Norway",
  "Pakistan",
  "Peru",
  "Philippines",
  "Poland",
  "Portugal",
  "Saudi Arabia",
  "Singapore",
  "South Africa",
  "South Korea",
  "Spain",
  "Sweden",
  "Switzerland",
  "Thailand",
  "Turkey",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
  "Vietnam",
];

export const REGION_LIST: readonly RegionOption[] = [
  ...build(WORLD_REGIONS, "world-region"),
  ...build(COUNTRIES, "country"),
];
