/**
 * Secret scan and no-property-based-testing-dependency rule.
 * Validates: Requirements 9.9, 10.6
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectInputs, scanForSecrets } from "./check-secrets.ts";

// Fake secrets are assembled at runtime so this file never contains a match.
const FAKE_AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";
const FAKE_PRIVATE_KEY_HEADER = "-----BEGIN " + "RSA PRIVATE KEY-----";
const FAKE_TAVILY_KEY = "tvly-" + "abcdefghijklmnop1234";
const CLEAN_CONTENT = "LLM_API_KEY=your-api-key-here\nSEARCH_API_KEY=\nconst x = 1;\n";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "secrets-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("secret scan", () => {
  it.each([
    ["aws-access-key-id", `aws = "${FAKE_AWS_KEY}"`],
    ["private-key-block", FAKE_PRIVATE_KEY_HEADER],
    ["tavily-api-key", `key: ${FAKE_TAVILY_KEY}`],
  ])("reports a %s match with file and line", (rule, content) => {
    const findings = scanForSecrets([{ path: "fixture.txt", content: `ok\n${content}\n` }]);
    expect(findings).toEqual([{ file: "fixture.txt", line: 2, rule }]);
  });

  it("passes a clean fixture", () => {
    expect(scanForSecrets([{ path: "clean.txt", content: CLEAN_CONTENT }])).toEqual([]);
  });

  it("never includes the matched value in findings", () => {
    const findings = scanForSecrets([
      { path: "a.txt", content: FAKE_AWS_KEY },
      { path: "b.txt", content: FAKE_TAVILY_KEY },
    ]);
    expect(findings).toHaveLength(2);
    const output = JSON.stringify(findings);
    expect(output).not.toContain(FAKE_AWS_KEY);
    expect(output).not.toContain(FAKE_TAVILY_KEY);
  });

  it("scans files from disk and flags only the file holding the secret", () => {
    writeFileSync(join(dir, "bad.env"), `KEY=${FAKE_AWS_KEY}\n`);
    writeFileSync(join(dir, "good.env"), CLEAN_CONTENT);
    const findings = scanForSecrets(collectInputs(dir, [dir]));
    expect(findings.map((finding) => finding.file)).toEqual(["bad.env"]);
  });
});

const PBT_PACKAGES = [
  "fast-check",
  "@fast-check/vitest",
  "@fast-check/jest",
  "jsverify",
  "testcheck",
  "gentest",
  "js-quickcheck",
  "quickcheck",
  "hypothesis-js",
  "proptest",
];

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

describe("no property-based testing dependency", () => {
  const root = resolve(import.meta.dirname, "..");
  const manifests = ["package.json", "apps/web/package.json", "packages/contracts/package.json"];

  it.each(manifests)("%s declares no property-based testing package", (manifest) => {
    const path = join(root, manifest);
    expect(existsSync(path)).toBe(true);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const declared = DEPENDENCY_FIELDS.flatMap((field) => {
      const section = parsed[field];
      return typeof section === "object" && section !== null ? Object.keys(section) : [];
    });
    // Research Pipeline task 4.3 (Decision D17): the root manifest may declare
    // `fast-check` and nothing else; every other manifest and package stays free.
    const allowed = manifest === "package.json" ? ["fast-check"] : [];
    expect(
      declared.filter((name) => PBT_PACKAGES.includes(name) && !allowed.includes(name)),
    ).toEqual([]);
  });
});
