import { describe, expect, it } from "vitest";

import { TAVILY_COUNTRY_BY_CODE } from "./country-codes.ts";

describe("TAVILY_COUNTRY_BY_CODE", () => {
  it("is frozen and has one entry per Tavily country (166)", () => {
    expect(Object.isFrozen(TAVILY_COUNTRY_BY_CODE)).toBe(true);
    expect(Object.keys(TAVILY_COUNTRY_BY_CODE)).toHaveLength(166);
  });

  it("uses uppercase alpha-2 keys and unique lowercase values", () => {
    for (const code of Object.keys(TAVILY_COUNTRY_BY_CODE)) {
      expect(code).toMatch(/^[A-Z]{2}$/);
    }
    const values = Object.values(TAVILY_COUNTRY_BY_CODE);
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) expect(value).toBe(value.toLowerCase());
  });

  it("maps known codes and has no entry for unsupported ones", () => {
    expect(TAVILY_COUNTRY_BY_CODE["BR"]).toBe("brazil");
    expect(TAVILY_COUNTRY_BY_CODE["US"]).toBe("united states");
    expect(TAVILY_COUNTRY_BY_CODE["GB"]).toBe("united kingdom");
    expect(TAVILY_COUNTRY_BY_CODE["XX"]).toBeUndefined();
  });

  it("maps CG to congo and leaves CD unmapped (fails closed)", () => {
    expect(TAVILY_COUNTRY_BY_CODE["CG"]).toBe("congo");
    expect(TAVILY_COUNTRY_BY_CODE["CD"]).toBeUndefined();
    expect(Object.hasOwn(TAVILY_COUNTRY_BY_CODE, "CD")).toBe(false);
  });
});
