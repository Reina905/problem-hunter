import { describe, expect, it } from "vitest";
import { nextTheme, parseStoredTheme, resolveTheme, toggleLabel } from "./theme";

describe("resolveTheme", () => {
  it.each([
    [null, false, "light"],
    [null, true, "dark"],
    ["light", false, "light"],
    ["light", true, "light"],
    ["dark", false, "dark"],
    ["dark", true, "dark"],
  ] as const)("stored=%s systemPrefersDark=%s -> %s", (stored, dark, expected) => {
    expect(resolveTheme(stored, dark)).toBe(expected);
  });
});

describe("parseStoredTheme", () => {
  it("accepts only light and dark", () => {
    expect(parseStoredTheme("light")).toBe("light");
    expect(parseStoredTheme("dark")).toBe("dark");
  });
  it.each(["", "Dark", "auto", null, undefined, 1, {}])("ignores %j", (value) => {
    expect(parseStoredTheme(value)).toBeNull();
  });
});

describe("nextTheme and toggleLabel", () => {
  it("switches and labels the action", () => {
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("light");
    expect(toggleLabel("light")).toBe("Switch to dark theme");
    expect(toggleLabel("dark")).toBe("Switch to light theme");
  });
});
