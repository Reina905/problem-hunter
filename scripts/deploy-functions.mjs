/**
 * Deploys the Edge Functions to the hosted Supabase project in stages
 * (Requirement 33.1, 33.2, 33.11, 33.12; design DD23).
 *
 * Usage: node scripts/deploy-functions.mjs --confirm [--stage 1|2]
 *
 * - Refuses to run without `--confirm`.
 * - Refuses to run without `supabase/.temp/project-ref`.
 * - Stage 1 deploys `research-library` alone. Run the deployment check, then run
 *   stage 2: the remaining Application_Routes and every function whose
 *   `index.ts` imports a module under `../research/` or `../_shared/`.
 *   Without `--stage`, both stages run in order.
 * - Stops on the first failure. Prints function names and the project
 *   reference only; the CLI authenticates through its own login or
 *   SUPABASE_ACCESS_TOKEN, which this script never reads or prints.
 *
 * The pure helpers are exported for tests; the CLI runs only when this file is
 * executed directly.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The four routes added by the Application spec, in deployment order. */
export const APPLICATION_ROUTES = [
  "research-library",
  "research-save",
  "generate-specification",
  "export-kiro-spec",
];

/** The route deployed alone in stage 1. */
export const FIRST_STAGE_FUNCTION = "research-library";

const SHARED_IMPORT = /\bfrom\s+["'](?:\.\.\/research\/|\.\.\/_shared\/)[^"']*["']/;
const SIDE_EFFECT_SHARED_IMPORT = /\bimport\s+["'](?:\.\.\/research\/|\.\.\/_shared\/)[^"']*["']/;
const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

/** True when the source imports a module under `../research/` or `../_shared/`. */
export function importsSharedCode(source) {
  return SHARED_IMPORT.test(source) || SIDE_EFFECT_SHARED_IMPORT.test(source);
}

/**
 * Names of the functions that must be redeployed because they bundle shared
 * code. `entries` is a list of `{ name, source }` for each directory that has
 * an `index.ts`.
 */
export function computeRedeploymentSet(entries) {
  return entries
    .filter((entry) => importsSharedCode(entry.source))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Orders the deployment into stages: `research-library` alone, then the other
 * Application_Routes (in their fixed order) followed by the redeployed
 * functions (alphabetical). Names are never duplicated.
 */
export function orderStages(redeploymentSet) {
  const stage1 = [FIRST_STAGE_FUNCTION];
  const seen = new Set(stage1);
  const stage2 = [];
  for (const name of [...APPLICATION_ROUTES, ...[...redeploymentSet].sort()]) {
    if (!seen.has(name)) {
      seen.add(name);
      stage2.push(name);
    }
  }
  return [stage1, stage2];
}

/** Returns the project reference or throws a controlled error. */
export function parseProjectRef(raw) {
  const ref = (raw ?? "").trim();
  if (!PROJECT_REF_PATTERN.test(ref)) {
    throw new Error("supabase/.temp/project-ref does not hold a valid project reference.");
  }
  return ref;
}

/**
 * Validates the arguments and the project-reference file. Returns the plan or
 * throws an Error whose message is safe to print.
 */
export function prepareDeployment({ argv, repoRoot }) {
  if (!argv.includes("--confirm")) {
    throw new Error("Refusing to deploy without --confirm.");
  }
  const stageIndex = argv.indexOf("--stage");
  let stages = null;
  if (stageIndex !== -1) {
    const value = argv[stageIndex + 1];
    if (value !== "1" && value !== "2") {
      throw new Error("--stage must be 1 or 2.");
    }
    stages = [Number(value) - 1];
  }

  const refPath = join(repoRoot, "supabase", ".temp", "project-ref");
  if (!existsSync(refPath)) {
    throw new Error(
      "Refusing to deploy: supabase/.temp/project-ref is missing (link the project).",
    );
  }
  const projectRef = parseProjectRef(readFileSync(refPath, "utf8"));

  const functionsDir = join(repoRoot, "supabase", "functions");
  const entries = readdirSync(functionsDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name)
    .filter((name) => existsSync(join(functionsDir, name, "index.ts")))
    .map((name) => ({ name, source: readFileSync(join(functionsDir, name, "index.ts"), "utf8") }));

  const missing = APPLICATION_ROUTES.filter(
    (route) => !entries.some((entry) => entry.name === route),
  );
  if (missing.length > 0) {
    throw new Error(`Application routes missing from supabase/functions: ${missing.join(", ")}.`);
  }

  const allStages = orderStages(computeRedeploymentSet(entries));
  const selected = stages === null ? allStages : stages.map((index) => allStages[index]);
  return { projectRef, stages: selected };
}

function deployStages({ projectRef, stages, run }) {
  for (const [stageIndex, names] of stages.entries()) {
    console.log(`[deploy] stage ${stageIndex + 1}/${stages.length}: ${names.join(", ")}`);
    for (const name of names) {
      console.log(`[deploy] supabase functions deploy ${name} --project-ref ${projectRef}`);
      const result = run("supabase", ["functions", "deploy", name, "--project-ref", projectRef]);
      if (result.error || result.status !== 0) {
        throw new Error(`Deployment of "${name}" failed; stopping.`);
      }
    }
  }
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const plan = prepareDeployment({ argv: process.argv.slice(2), repoRoot });
    deployStages({
      ...plan,
      run: (command, args) => spawnSync(command, args, { cwd: repoRoot, stdio: "inherit" }),
    });
    console.log("[deploy] done. Run scripts/deployment-check.mjs next.");
  } catch (error) {
    console.error(`[deploy] ${error instanceof Error ? error.message : "Unexpected failure."}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
