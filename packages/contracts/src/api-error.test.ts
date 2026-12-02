import { describe, expect, it } from "vitest";
import { ApiErrorSchema } from "./api-error.ts";

describe("ApiErrorSchema", () => {
  it("accepts a valid error body", () => {
    const parsed = ApiErrorSchema.parse({ code: "VALIDATION_FAILED", message: "Bad input." });
    expect(parsed).toEqual({ code: "VALIDATION_FAILED", message: "Bad input." });
  });

  it.each([
    ["missing code", { message: "x" }],
    ["missing message", { code: "X" }],
    ["empty code", { code: "", message: "x" }],
    ["empty message", { code: "X", message: "" }],
    ["non-string code", { code: 500, message: "x" }],
    ["non-string message", { code: "X", message: null }],
    ["non-object", "boom"],
    ["null", null],
  ])("rejects %s", (_name, input) => {
    expect(ApiErrorSchema.safeParse(input).success).toBe(false);
  });

  it("does not echo the rejected input in the validation failure", () => {
    const secret = "sk-super-secret-value-12345";
    const result = ApiErrorSchema.safeParse({ code: 42, message: secret, stack: secret });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.message).not.toContain(secret);
      expect(JSON.stringify(result.error.issues)).not.toContain(secret);
    }
  });

  it("does not echo a rejected value of the wrong type", () => {
    const secret = "sk-super-secret-value-12345";
    const result = ApiErrorSchema.safeParse({ code: { leaked: secret }, message: "ok" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.message).not.toContain(secret);
      expect(JSON.stringify(result.error.issues)).not.toContain(secret);
    }
  });
});
