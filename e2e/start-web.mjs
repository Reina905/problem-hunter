// Web launcher for the E2E suite (Decision D15).
// Builds apps/web with NEXT_PUBLIC_SUPABASE_URL pointing at the Fake_Backend,
// then runs `next start`. Public values only; no server secret is set here.
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webPort = process.env.E2E_WEB_PORT ?? "3100";
const fakeBackendPort = process.env.E2E_FAKE_BACKEND_PORT ?? "3101";

// Server-secret sentinels (Requirement 32.1, DD20). Each server secret gets a recognizable
// fake value for the build and the server, so `build-output.spec.ts` can prove none is
// inlined into the build output. Keep the value rule in sync with that spec.
const SERVER_SECRET_NAMES = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "DATABASE_URL",
  "LLM_API_KEY",
  "LLM_FALLBACK_API_KEY",
  "SEARCH_API_KEY",
  "PIPELINE_WORKER_SECRET",
  "CACHE_ADMIN_SECRET",
];
const secretSentinels = Object.fromEntries(
  SERVER_SECRET_NAMES.map((name) => [name, `e2e-secret-sentinel-${name.toLowerCase()}`]),
);

const env = {
  ...process.env,
  ...secretSentinels,
  NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${fakeBackendPort}`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-anon-key",
};

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const build = spawnSync(pnpm, ["--filter", "@problem-hunter/web", "run", "build"], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (build.status !== 0) {
  console.error("E2E web build failed.");
  process.exit(build.status ?? 1);
}

const server = spawn(
  pnpm,
  [
    "--filter",
    "@problem-hunter/web",
    "exec",
    "next",
    "start",
    "--hostname",
    "127.0.0.1",
    "--port",
    webPort,
  ],
  { cwd: root, env, stdio: "inherit" },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
