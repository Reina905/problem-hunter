import { describe, expect, it } from "vitest";
import { SessionViewSchema } from "./session-view";

const validView = {
  id: "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b",
  status: "pending",
  configuration: {
    audience: "freelance designers",
    region: "Chile",
    languages: ["es", "en"],
  },
  scope: "standard",
  isSaved: false,
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

describe("SessionViewSchema", () => {
  // **Validates: Requirements 10.5, 10.7**
  it("accepts a valid view", () => {
    expect(SessionViewSchema.safeParse(validView).success).toBe(true);
  });

  it("accepts a failed view with a failure code", () => {
    const result = SessionViewSchema.safeParse({
      ...validView,
      status: "failed",
      failureCode: "timeout",
    });
    expect(result.success).toBe(true);
  });

  it.each([
    ["userId", "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b"],
    ["anonymousSessionId", "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b"],
    ["credentialHash", "abc123"],
    ["cause", "boom"],
  ])("rejects the extra field %s", (field, value) => {
    expect(SessionViewSchema.safeParse({ ...validView, [field]: value }).success).toBe(false);
  });

  it("rejects a non-UUID id", () => {
    expect(SessionViewSchema.safeParse({ ...validView, id: "not-a-uuid" }).success).toBe(false);
  });

  it("rejects an unknown status", () => {
    expect(SessionViewSchema.safeParse({ ...validView, status: "archived" }).success).toBe(false);
  });

  it.each(["deep", "Standard", "", undefined])("rejects scope %j", (scope) => {
    expect(SessionViewSchema.safeParse({ ...validView, scope }).success).toBe(false);
  });
});
