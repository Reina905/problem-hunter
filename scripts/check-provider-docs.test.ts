/**
 * Provider documentation consistency.
 * Validates: Requirements 17.2, 17.3, 17.4, 17.5
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");

function listMarkdown(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const full = join(path, entry.name);
    if (entry.isDirectory()) return listMarkdown(full);
    return entry.name.endsWith(".md") ? [full] : [];
  });
}

const read = (relativePath: string): string => readFileSync(join(ROOT, relativePath), "utf8");

const scanned = ["doc", ".kiro/steering", "README.md", "CONTRIBUTING.md"].flatMap((p) =>
  listMarkdown(join(ROOT, p)),
);

describe("provider documentation", () => {
  it("scans a non-empty set of documents", () => {
    expect(scanned.length).toBeGreaterThan(3);
  });

  it.each(["Algolia", "GitHub Search API"])("no document mentions %s", (term) => {
    const offenders = scanned.filter((file) => readFileSync(file, "utf8").includes(term));
    expect(offenders).toEqual([]);
  });

  it("CONTRIBUTING.md documents the provider layer, live tests, and host allow-list", () => {
    const contributing = read("CONTRIBUTING.md");
    expect(contributing).toContain("infra/providers/");
    expect(contributing).toContain("test:providers:live");
    expect(contributing).toMatch(/allow-list/i);
    for (const host of [
      "generativelanguage.googleapis.com",
      "api.tavily.com",
      "api.worldbank.org",
    ]) {
      expect(contributing).toContain(host);
    }
  });

  it("tech-stack.md names World Bank as the only keyless public-data addition", () => {
    const techStack = read(".kiro/steering/tech-stack.md");
    expect(techStack).toMatch(/World Bank[^\n]*only permitted keyless public-data addition/);
  });

  it("architecture.md names EconomicDataProvider", () => {
    expect(read(".kiro/steering/architecture.md")).toContain("EconomicDataProvider");
  });
});
