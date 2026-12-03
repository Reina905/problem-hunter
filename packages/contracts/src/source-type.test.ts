import { describe, expect, it } from "vitest";
import * as contracts from "./index.ts";
import { SOURCE_TYPES, SourceTypeSchema } from "./source-type.ts";

describe("SourceTypeSchema", () => {
  it("defines exactly the six source types", () => {
    expect([...SOURCE_TYPES]).toEqual([
      "community",
      "tech_community",
      "developer_issues",
      "reviews",
      "web",
      "official_statistics",
    ]);
  });

  it.each(SOURCE_TYPES)("accepts %s", (value) => {
    expect(SourceTypeSchema.parse(value)).toBe(value);
  });

  it("rejects an unknown value", () => {
    expect(SourceTypeSchema.safeParse("forum").success).toBe(false);
    expect(SourceTypeSchema.safeParse("").success).toBe(false);
    expect(SourceTypeSchema.safeParse(undefined).success).toBe(false);
  });

  it("exports SOURCE_TYPES and the schema through the package entry point", () => {
    expect(contracts.SOURCE_TYPES).toBe(SOURCE_TYPES);
    expect(contracts.SourceTypeSchema).toBe(SourceTypeSchema);
  });
});
