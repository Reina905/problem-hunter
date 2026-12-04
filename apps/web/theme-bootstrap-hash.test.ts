import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_BOOTSTRAP_SCRIPT } from "./components/theme/theme-bootstrap-script";

describe("theme bootstrap script hash (Requirement 32.8)", () => {
  it("matches the SHA-256 recorded in CONTRIBUTING.md", () => {
    const actual = `sha256-${createHash("sha256").update(THEME_BOOTSTRAP_SCRIPT).digest("base64")}`;
    const doc = readFileSync(resolve(__dirname, "../../CONTRIBUTING.md"), "utf8");
    const match = /THEME_BOOTSTRAP_SCRIPT_SHA256=(sha256-[A-Za-z0-9+/=]+)/.exec(doc);
    expect(match?.[1]).toBe(actual);
  });
});
