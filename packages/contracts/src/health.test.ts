import { describe, expect, it } from "vitest";
import { HealthResponseSchema } from "./health.ts";

const valid = {
  status: "ok",
  service: "problem-hunter-health",
  timestamp: "2025-01-01T00:00:00.000Z",
};

describe("HealthResponseSchema", () => {
  it("accepts a valid health response", () => {
    expect(HealthResponseSchema.parse(valid)).toEqual(valid);
  });

  it("accepts a timestamp produced by Date#toISOString", () => {
    const timestamp = new Date().toISOString();
    expect(HealthResponseSchema.safeParse({ ...valid, timestamp }).success).toBe(true);
  });

  it.each([
    ["wrong status", { ...valid, status: "degraded" }],
    ["wrong service", { ...valid, service: "other" }],
    ["non-ISO timestamp", { ...valid, timestamp: "yesterday" }],
    ["numeric timestamp", { ...valid, timestamp: 1735689600000 }],
    ["missing status", { service: valid.service, timestamp: valid.timestamp }],
    ["missing service", { status: valid.status, timestamp: valid.timestamp }],
    ["missing timestamp", { status: valid.status, service: valid.service }],
    ["non-object", "ok"],
    ["null", null],
  ])("rejects %s", (_name, input) => {
    expect(HealthResponseSchema.safeParse(input).success).toBe(false);
  });

  it("does not echo the rejected input in the validation failure", () => {
    const secret = "sk-super-secret-value-12345";
    const result = HealthResponseSchema.safeParse({ ...valid, status: secret, timestamp: secret });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.message).not.toContain(secret);
      expect(JSON.stringify(result.error.issues)).not.toContain(secret);
    }
  });
});
