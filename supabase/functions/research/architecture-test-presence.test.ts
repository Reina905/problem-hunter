// Requirement 2.7: the suite must fail when the Architecture_Test is missing.
// A test cannot certify its own presence, so this sibling file checks it without
// re-implementing the layering scan.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const architectureTestUrl = new URL("./architecture-test.test.ts", import.meta.url);

describe("Architecture_Test presence", () => {
  it("the Architecture_Test file exists", () => {
    expect(existsSync(architectureTestUrl)).toBe(true);
  });

  it("the Architecture_Test file contains at least one test case", () => {
    const source = existsSync(architectureTestUrl) ? readFileSync(architectureTestUrl, "utf8") : "";
    expect(source).toMatch(/\b(?:it|test)(?:\.each\s*\([^)]*\))?\s*\(/);
  });
});
