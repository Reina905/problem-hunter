/**
 * The opt-in Live_Provider_Check must never run as part of `pnpm test` or `pnpm check`.
 * Validates: Requirements 16.3
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const LIVE_PATH_GLOB = "supabase/functions/research/testing/live/**";
const LIVE_TEST_GLOB = "supabase/functions/research/testing/live/**/*.live.test.ts";

interface VitestConfigShape {
  readonly test: { readonly include: readonly string[]; readonly exclude: readonly string[] };
}

const loadConfig = async (file: string): Promise<VitestConfigShape> => {
  const module = (await import(pathToFileURL(resolve(root, file)).href)) as {
    default: VitestConfigShape;
  };
  return module.default;
};

const packageScripts = (
  JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

describe("Live_Provider_Check exclusion", () => {
  it("keeps the live script out of the test and check scripts", () => {
    expect(packageScripts["test:providers:live"]).toContain("vitest.live.config.mjs");
    for (const name of ["test", "check"] as const) {
      const script = packageScripts[name] ?? "";
      expect(script).not.toBe("");
      expect(script).not.toContain("test:providers:live");
      expect(script).not.toContain("vitest.live.config");
    }
  });

  it("excludes the live path from the default vitest config", async () => {
    const config = await loadConfig("vitest.config.mjs");
    expect(config.test.exclude).toContain(LIVE_PATH_GLOB);
  });

  it("includes only the live test glob in the live config", async () => {
    const config = await loadConfig("vitest.live.config.mjs");
    expect(config.test.include).toEqual([LIVE_TEST_GLOB]);
  });
});
