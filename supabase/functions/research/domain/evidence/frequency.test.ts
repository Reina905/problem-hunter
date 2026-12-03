import { describe, expect, it } from "vitest";
import { observedFrequency, validationStatus } from "./frequency.ts";

// Feature: evidence-and-opportunities, Property 5: Derived levels follow the fixed tables
// **Validates: Requirements 13.3, 13.4**
describe("observedFrequency", () => {
  it.each([
    [1, "isolated"],
    [2, "recurring"],
    [3, "recurring"],
    [4, "widespread"],
    [5, "widespread"],
    [6, "widespread"],
  ] as const)("count %i is %s", (count, expected) => {
    expect(observedFrequency(count)).toBe(expected);
  });

  it("throws RangeError for count 0", () => {
    expect(() => observedFrequency(0)).toThrow(RangeError);
  });
});

describe("validationStatus", () => {
  it.each([
    [0, "weak"],
    [1, "weak"],
    [2, "validated"],
    [3, "validated"],
    [4, "validated"],
    [5, "validated"],
    [6, "validated"],
  ] as const)("count %i is %s", (count, expected) => {
    expect(validationStatus(count)).toBe(expected);
  });

  it("stays candidate below 2 sources before validation has run", () => {
    expect(validationStatus(1, false)).toBe("candidate");
    expect(validationStatus(2, false)).toBe("validated");
  });
});
