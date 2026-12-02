import { describe, expect, it } from "vitest";
import { SessionStatusSchema } from "./session-status";

const ALL_STATUSES = [
  "pending",
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
  "completed",
  "failed",
] as const;

describe("SessionStatusSchema round-trip (Property 1)", () => {
  // **Validates: Requirements 4.4, 4.10, 11.1, 11.2**
  it("defines exactly eleven statuses", () => {
    expect(SessionStatusSchema.options).toHaveLength(11);
    expect([...SessionStatusSchema.options]).toEqual([...ALL_STATUSES]);
  });

  it.each(ALL_STATUSES)("round-trips %s through parse and JSON", (status) => {
    const parsed = SessionStatusSchema.parse(status);
    const serialized = JSON.stringify(parsed);
    const reparsed = SessionStatusSchema.parse(JSON.parse(serialized));
    expect(reparsed).toEqual(parsed);
    expect(reparsed).toBe(status);
  });

  it.each(["unknown", "Pending", "", "archived"])("rejects unknown status %j", (value) => {
    expect(SessionStatusSchema.safeParse(value).success).toBe(false);
  });

  it.each([null, undefined, 1, {}, []])("rejects non-string %j", (value) => {
    expect(SessionStatusSchema.safeParse(value).success).toBe(false);
  });
});
