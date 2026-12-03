import { describe, expect, it } from "vitest";
import { countryCodeForRegion } from "./region-country.ts";

// **Validates: Requirements 4.9, 12.5, 14.6**
describe("countryCodeForRegion", () => {
  it("maps a single country", () => {
    expect(countryCodeForRegion("Chile")).toBe("CL");
    expect(countryCodeForRegion("United States")).toBe("US");
  });

  it.each(["Latin America", "Europe", "Southeast Asia"])(
    "returns undefined for multi-country region %s",
    (region) => {
      expect(countryCodeForRegion(region)).toBeUndefined();
    },
  );

  it("returns undefined for unknown names and empty input", () => {
    expect(countryCodeForRegion("Atlantis")).toBeUndefined();
    expect(countryCodeForRegion("")).toBeUndefined();
  });

  it.each(["MEXICO", "  mexico ", "Mexico."])(
    "tolerates case and spacing variants: %j",
    (region) => {
      expect(countryCodeForRegion(region)).toBe("MX");
    },
  );

  it("tolerates inner spacing variants", () => {
    expect(countryCodeForRegion("  Costa   Rica ")).toBe("CR");
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])(
    "does not resolve prototype name %s",
    (name) => {
      expect(countryCodeForRegion(name)).toBeUndefined();
    },
  );
});
