/**
 * Build-output scan (DD20, Requirements 32.1, 38.15, 37.9).
 *
 * Property 8 (build output half): no credential or token appears in any browser-visible
 * output. Runs after the E2E build (`start-web.mjs`), which sets a sentinel value for every
 * server secret, so an inlined secret would be found by value as well as by name.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const NEXT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web/.next");

// Keep in sync with SERVER_SECRET_NAMES in start-web.mjs.
const SERVER_SECRET_NAMES = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "DATABASE_URL",
  "LLM_API_KEY",
  "LLM_FALLBACK_API_KEY",
  "SEARCH_API_KEY",
  "PIPELINE_WORKER_SECRET",
  "CACHE_ADMIN_SECRET",
] as const;

const SENTINELS = [
  ...SERVER_SECRET_NAMES.map((name) => `e2e-secret-sentinel-${name.toLowerCase()}`),
  "e2e-anon-credential-",
];

// Build caches hold compiler intermediates, not shipped output.
const SKIPPED_DIRECTORIES = new Set(["cache", "diagnostics"]);

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...(await listFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

/** Returns "file: kind" findings; never the sentinel value itself. */
async function scan(files: readonly string[], needles: readonly string[], kind: string) {
  const findings: string[] = [];
  for (const file of files) {
    const content = await readFile(file, "latin1");
    for (const needle of needles) {
      if (content.includes(needle)) findings.push(`${relative(NEXT_DIR, file)}: ${kind}`);
    }
  }
  return findings;
}

test.describe("build output", () => {
  test("the build output contains no server-secret name or sentinel", async () => {
    const all = await listFiles(NEXT_DIR);
    expect(all.length).toBeGreaterThan(0);

    // Browser-visible files must contain neither names nor values.
    const browserVisible = all.filter((file) => relative(NEXT_DIR, file).startsWith("static"));
    expect(browserVisible.length).toBeGreaterThan(0);
    expect(await scan(browserVisible, SERVER_SECRET_NAMES, "server-secret name")).toEqual([]);

    // Nothing shipped, server side included, may embed a secret value or credential.
    expect(await scan(all, SENTINELS, "sentinel")).toEqual([]);
  });
});
