import { normalizeKey } from "./text-normalize.ts";

/**
 * Single-country region names (normalized with `normalizeKey`) mapped to
 * ISO 3166-1 alpha-2 codes. Multi-country regions such as "Latin America"
 * are deliberately absent: guessing a country would present false context
 * as fact (INT-5, OQ5).
 */
export const REGION_COUNTRY_CODES: Readonly<Record<string, string>> = Object.freeze({
  argentina: "AR",
  australia: "AU",
  austria: "AT",
  belgium: "BE",
  bolivia: "BO",
  brazil: "BR",
  canada: "CA",
  chile: "CL",
  china: "CN",
  colombia: "CO",
  "costa rica": "CR",
  cuba: "CU",
  denmark: "DK",
  "dominican republic": "DO",
  ecuador: "EC",
  egypt: "EG",
  "el salvador": "SV",
  finland: "FI",
  france: "FR",
  germany: "DE",
  ghana: "GH",
  greece: "GR",
  guatemala: "GT",
  honduras: "HN",
  india: "IN",
  indonesia: "ID",
  ireland: "IE",
  israel: "IL",
  italy: "IT",
  japan: "JP",
  kenya: "KE",
  mexico: "MX",
  netherlands: "NL",
  "new zealand": "NZ",
  nicaragua: "NI",
  nigeria: "NG",
  norway: "NO",
  panama: "PA",
  paraguay: "PY",
  peru: "PE",
  philippines: "PH",
  poland: "PL",
  portugal: "PT",
  "puerto rico": "PR",
  "south africa": "ZA",
  "south korea": "KR",
  spain: "ES",
  sweden: "SE",
  switzerland: "CH",
  turkey: "TR",
  "united kingdom": "GB",
  "united states": "US",
  uruguay: "UY",
  venezuela: "VE",
  vietnam: "VN",
});

/** Country code for an exact single-country region name, else `undefined`. */
export function countryCodeForRegion(region: string): string | undefined {
  const key = normalizeKey(region);
  return Object.hasOwn(REGION_COUNTRY_CODES, key) ? REGION_COUNTRY_CODES[key] : undefined;
}
