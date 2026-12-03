// Boundary test for the Research Core public surface (mod.ts).
// Requires read access: deno test --allow-read=../../..  (repository root).
import * as core from "./mod.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const researchDir = new URL("./", import.meta.url);
const repoRoot = new URL("../../../", import.meta.url);

const modSource = await Deno.readTextFile(new URL("./mod.ts", import.meta.url));

async function exists(url: URL): Promise<boolean> {
  try {
    await Deno.stat(url);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

async function* walk(dir: URL, skip: ReadonlySet<string>): AsyncGenerator<URL> {
  for await (const entry of Deno.readDir(dir)) {
    if (skip.has(entry.name)) continue;
    if (entry.isDirectory) {
      yield* walk(new URL(`${entry.name}/`, dir), skip);
    } else if (entry.isFile) {
      yield new URL(entry.name, dir);
    }
  }
}

/** Module specifiers from `import`/`export ... from` statements and bare imports. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  const pattern = /(?:\bfrom\s+|\bimport\s+|\bimport\()\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) found.push(specifier);
  }
  return found;
}

Deno.test("mod.ts re-exports nothing from testing/", () => {
  const offending = specifiers(modSource).filter((s) => /(^|\/)testing(\/|$)/.test(s));
  assert(offending.length === 0, `mod.ts references testing/: ${offending.join(", ")}`);
});

Deno.test("mod.ts imports no Supabase client or provider SDK", () => {
  const forbidden = /supabase|gemini|generative-ai|tavily|openai|@google/i;
  const offending = specifiers(modSource).filter((s) => forbidden.test(s));
  assert(offending.length === 0, `mod.ts imports forbidden modules: ${offending.join(", ")}`);
  assert(!/infra\/[^"']*(supabase|repository)/i.test(modSource), "mod.ts exports a repository");
});

Deno.test("mod.ts exposes the use case factories, errorMapper, and default implementations", () => {
  const expected = [
    "makeCreateResearchSession",
    "makeGetResearchStatus",
    "makeAdvanceResearchSession",
    "makeFailResearchSession",
    "makeSaveResearchSession",
    "errorMapper",
    "ApplicationError",
    "systemClock",
    "cryptoIdGenerator",
    "cryptoCredentialGenerator",
    "subtleCredentialHasher",
    "makeStaticScopeLimitsProvider",
  ] as const;
  const exported = core as Record<string, unknown>;
  for (const name of expected) {
    assert(exported[name] !== undefined, `mod.ts does not export ${name}`);
  }
  for (const name of Object.keys(exported)) {
    assert(!/^(fake|inMemory|make(Fake|InMemory))/i.test(name), `test double exported: ${name}`);
  }
});

Deno.test("the research directory has no index.ts", async () => {
  assert(!(await exists(new URL("./index.ts", researchDir))), "research/index.ts exists");
});

Deno.test("no Supabase repository implementation exists in the research directory", async () => {
  const skip = new Set(["node_modules"]);
  const offending: string[] = [];
  for await (const file of walk(researchDir, skip)) {
    if (!file.pathname.endsWith(".ts") || file.pathname.endsWith(".test.ts")) continue;
    const baseName = file.pathname.split("/").pop() ?? "";
    if (/supabase/i.test(baseName)) {
      offending.push(file.pathname);
      continue;
    }
    const source = await Deno.readTextFile(file);
    if (specifiers(source).some((s) => /supabase-js|@supabase/i.test(s))) {
      offending.push(file.pathname);
    }
  }
  assert(offending.length === 0, `Supabase usage in research/: ${offending.join(", ")}`);
});

Deno.test("no migration was added by Research Core", async () => {
  const migrations = new URL("supabase/migrations/", repoRoot);
  const names: string[] = [];
  for await (const entry of Deno.readDir(migrations)) {
    if (entry.isFile && entry.name.endsWith(".sql")) names.push(entry.name);
  }
  const researchRelated = names.filter((n) => /research[-_]?core/i.test(n));
  assert(
    researchRelated.length === 0,
    `Research Core migration found: ${researchRelated.join(", ")}`,
  );
  // Only the Foundation migration is expected at this point.
  assert(names.length === 1, `Unexpected migrations: ${names.join(", ")}`);
});

Deno.test("apps/web contains no Research Core import", async () => {
  const webDir = new URL("apps/web/", repoRoot);
  const skip = new Set(["node_modules", ".next"]);
  const offending: string[] = [];
  for await (const file of walk(webDir, skip)) {
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(file.pathname)) continue;
    const source = await Deno.readTextFile(file);
    if (
      specifiers(source).some((s) => /supabase\/functions\/research|functions\/research\//.test(s))
    ) {
      offending.push(file.pathname);
    }
  }
  assert(offending.length === 0, `Research Core import in apps/web: ${offending.join(", ")}`);
});
