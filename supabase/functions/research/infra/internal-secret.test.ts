import { describe, expect, it } from "vitest";
import { isInternalSecretValid } from "./internal-secret.ts";

const SECRET = "s".repeat(32);

describe("isInternalSecretValid", () => {
  it("accepts only the exact secret", () => {
    expect(isInternalSecretValid(SECRET, SECRET)).toBe(true);
    expect(isInternalSecretValid(`${SECRET}x`, SECRET)).toBe(false);
    expect(isInternalSecretValid(SECRET.slice(1), SECRET)).toBe(false);
    expect(isInternalSecretValid(`${"s".repeat(31)}t`, SECRET)).toBe(false);
  });

  it("rejects a missing or empty presented value", () => {
    expect(isInternalSecretValid(null, SECRET)).toBe(false);
    expect(isInternalSecretValid(undefined, SECRET)).toBe(false);
    expect(isInternalSecretValid("", SECRET)).toBe(false);
  });

  it("never matches when the configured secret is empty", () => {
    expect(isInternalSecretValid("", "")).toBe(false);
    expect(isInternalSecretValid(null, "")).toBe(false);
  });

  it("compares multi-byte values by bytes", () => {
    expect(isInternalSecretValid("é".repeat(20), "é".repeat(20))).toBe(true);
    expect(isInternalSecretValid("é".repeat(20), "e".repeat(40))).toBe(false);
  });
});
