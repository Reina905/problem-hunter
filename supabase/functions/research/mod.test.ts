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
  // Bare package specifiers only: relative paths may legitimately name a provider adapter file.
  const offending = specifiers(modSource).filter((s) => !s.startsWith(".") && forbidden.test(s));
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
    "makeProviderFactory",
    "ProviderError",
    "providerErrorToFailureCode",
    "SOURCE_CATALOG",
    "isAcceptableExtractionUrl",
    "createGuardedHttpClient",
    "makePipelineComposition",
    "makeResultsComposition",
    "isInternalSecretValid",
    "makeRunStageJob",
    "makeRunRecoverySweep",
    "makeCacheManager",
    "makeHandlerRegistry",
    "makeBudgetEnforcer",
    "makeAgentHandlers",
    "makeEvidenceAuditHandler",
    "makeExportOpportunity",
    "makeListResearchLibrary",
    "ExportLimitExceededError",
    "makeExportOwnerResolver",
    "toApplicationSettings",
    "encodeLibraryCursor",
    "decodeLibraryCursor",
    "makeApplicationComposition",
    "opportunitySlug",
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

Deno.test(
  "Supabase implementations live only in infra/, never in domain/ or application/",
  async () => {
    // Spec 04 (Research Pipeline) legitimately adds Supabase-backed repositories and
    // adapters, but only as infrastructure. Domain, application, testing and mod.ts
    // must stay free of Supabase files and of Supabase client imports.
    const skip = new Set(["node_modules"]);
    const researchPath = researchDir.pathname;
    const offending: string[] = [];
    for await (const file of walk(researchDir, skip)) {
      if (!file.pathname.endsWith(".ts") || file.pathname.endsWith(".test.ts")) continue;
      const relative = file.pathname.slice(researchPath.length);
      if (relative.startsWith("infra/")) continue;
      const baseName = relative.split("/").pop() ?? "";
      if (/supabase/i.test(baseName)) {
        offending.push(relative);
        continue;
      }
      const source = await Deno.readTextFile(file);
      if (
        specifiers(source).some((s) => /supabase-js|@supabase|(^|\/)infra\/[^"']*supabase/i.test(s))
      ) {
        offending.push(relative);
      }
    }
    assert(offending.length === 0, `Supabase usage outside infra/: ${offending.join(", ")}`);
  },
);

Deno.test(
  "migrations are the known set: Foundation, platform hardening, Research Pipeline",
  async () => {
    const migrations = new URL("supabase/migrations/", repoRoot);
    const names: string[] = [];
    for await (const entry of Deno.readDir(migrations)) {
      if (entry.isFile && entry.name.endsWith(".sql")) names.push(entry.name);
    }
    const researchRelated = names.filter((n) => /research[-_]?core|provider/i.test(n));
    assert(
      researchRelated.length === 0,
      `Research Core or provider migration found: ${researchRelated.join(", ")}`,
    );
    // Fixed list of the migrations not owned by Research Core or Provider
    // Integration: the Foundation schema, the platform hardening that revokes API
    // access to the Supabase-provided rls_auto_enable() function, and the
    // Research Pipeline (Spec 04) migrations.
    const existing = [
      "20250101000000_initial_schema.sql",
      "20261203140000_revoke_rls_auto_enable_execute.sql",
      "20261204000000_research_pipeline_core.sql",
      "20261204000100_research_pipeline_queue.sql",
      "20261204000200_research_pipeline_cache_functions.sql",
      "20261204000300_research_pipeline_budget_pool.sql",
      "20261204000400_research_pipeline_progress_realtime.sql",
      "20261204000500_research_pipeline_worker_schedule.sql",
      "20261204000600_research_pipeline_session_functions.sql",
      "20261204000700_research_pipeline_job_scans.sql",
      "20261204000800_research_pipeline_cache_stats.sql",
      "20261204000900_research_pipeline_read_helpers.sql",
      "20261204001000_research_pipeline_realtime_policy_fix.sql",
      // Evidence and Opportunities (Spec 05) migrations.
      "20261205000000_evidence_opportunities_schema.sql",
      "20261205000100_evidence_opportunities_invariants.sql",
      "20261205000200_evidence_opportunities_functions.sql",
      "20261205000300_evidence_opportunities_store_functions.sql",
      // Application (Spec 06) migrations.
      "20261206000000_application_export_usage.sql",
      "20261206000100_application_library.sql",
      // Stopping a research: the 'cancelled' failure code.
      "20261207000000_research_cancelled_failure_code.sql",
      // Deleting a finished research: export usage keeps its rows.
      "20261208000000_application_research_delete.sql",
    ];
    assert(
      names.length === existing.length && existing.every((n) => names.includes(n)),
      `Unexpected migrations: ${names.join(", ")}`,
    );
  },
);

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

const PROVIDER_CREDENTIAL_VARIABLES = [
  "LLM_API_KEY",
  "SEARCH_API_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
];

Deno.test("apps/web reads no provider credential variable", async () => {
  const webDir = new URL("apps/web/", repoRoot);
  const skip = new Set(["node_modules", ".next"]);
  const offending: string[] = [];
  for await (const file of walk(webDir, skip)) {
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(file.pathname)) continue;
    const source = await Deno.readTextFile(file);
    if (PROVIDER_CREDENTIAL_VARIABLES.some((name) => source.includes(name))) {
      offending.push(file.pathname);
    }
  }
  assert(offending.length === 0, `Credential variable in apps/web: ${offending.join(", ")}`);
});

Deno.test(
  "no package.json gains a provider SDK or a runtime dependency beyond the allow-list",
  async () => {
    // Allow-list of runtime dependencies that existed before Provider Integration.
    const allowed: Record<string, readonly string[]> = {
      "package.json": [],
      "packages/contracts/package.json": ["zod"],
      "apps/web/package.json": [
        "@problem-hunter/contracts",
        "@supabase/supabase-js",
        "lucide-react",
        "next",
        "react",
        "react-dom",
      ],
    };
    const found: string[] = [];
    for await (const file of walk(repoRoot, new Set(["node_modules", ".next", ".git"]))) {
      if (file.pathname.endsWith("/package.json")) {
        found.push(file.pathname.slice(repoRoot.pathname.length));
      }
    }
    for (const path of found) {
      const expected = allowed[path];
      assert(expected !== undefined, `Unexpected package.json: ${path}`);
      const manifest = JSON.parse(await Deno.readTextFile(new URL(path, repoRoot)));
      for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const name of Object.keys(manifest[section] ?? {})) {
          assert(
            !/gemini|generative-ai|tavily|openai|@google/i.test(name),
            `${path} declares provider SDK ${name}`,
          );
        }
      }
      const runtime = Object.keys(manifest.dependencies ?? {}).sort();
      assert(
        JSON.stringify(runtime) === JSON.stringify([...expected].sort()),
        `${path} runtime dependencies changed: ${runtime.join(", ")}`,
      );
    }
  },
);
