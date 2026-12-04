/* global fetch, AbortSignal */
/**
 * Deployment_Check (Requirements 33.7 to 33.9).
 *
 * Verifies the Hosted_Project without calling any paid provider. Every request is
 * unauthenticated or deliberately invalid, so no handler reaches Gemini or Tavily.
 *
 *   node scripts/deployment-check.mjs [--record]
 *
 * Inputs (environment, never printed):
 *   SUPABASE_URL           Optional. Defaults to https://<ref>.supabase.co, <ref> read from
 *                          supabase/.temp/project-ref.
 *   WEB_APP_ORIGIN         Optional. The deployed Web_App origin used as the allowed origin.
 *                          Defaults to http://localhost:3000.
 *   SUPABASE_ACCESS_TOKEN  Needed for the worker schedule and the security advisors. Without
 *                          it those checks are reported as UNVERIFIED and the run fails.
 *
 * --record writes the result (no secrets) to the Deployment_Check section of
 * doc/deployment.md, between the markers below.
 *
 * Exit code: 0 only when every check passes and every advisor finding is a known intended one.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REQUEST_TIMEOUT_MS = 15000;
const DISALLOWED_ORIGIN = "https://disallowed-origin.invalid";
const RECORD_START = "<!-- deployment-check:start -->";
const RECORD_END = "<!-- deployment-check:end -->";

/** Application_Routes and the one method each accepts; the check sends the other one. */
export const APPLICATION_ROUTES = [
  { name: "research-library", accepted: "GET", wrong: "POST" },
  { name: "research-save", accepted: "POST", wrong: "GET" },
  { name: "generate-specification", accepted: "POST", wrong: "GET" },
  { name: "export-kiro-spec", accepted: "POST", wrong: "GET" },
];

/** Advisor findings explained in doc/deployment.md (Requirement 33.9). */
export function isKnownIntendedFinding(finding) {
  const name = String(finding?.name ?? "");
  const level = String(finding?.level ?? "").toUpperCase();
  if (level === "INFO" && name === "rls_enabled_no_policy") return true;
  if (
    level === "WARN" &&
    name === "authenticated_security_definer_function_executable" &&
    JSON.stringify(finding).includes("owns_progress_topic")
  ) {
    return true;
  }
  return false;
}

/** True when a body shows a stack trace or runtime internals. */
export function looksLikeStackTrace(text) {
  return /\n\s+at\s+\S+.*(:\d+:\d+|\(<anonymous>\))|Error:.*\n\s+at |deno:\/\/|file:\/\/\//.test(
    text,
  );
}

export function readProjectRef(root = ROOT) {
  const file = resolve(root, "supabase/.temp/project-ref");
  if (!existsSync(file)) return null;
  const ref = readFileSync(file, "utf8").trim();
  return /^[a-z0-9]{10,40}$/.test(ref) ? ref : null;
}

async function call(url, init = {}) {
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...init,
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

function makeRecorder() {
  const results = [];
  return {
    results,
    pass: (name, detail = "") => results.push({ name, status: "PASS", detail }),
    fail: (name, detail) => results.push({ name, status: "FAIL", detail }),
    unverified: (name, detail) => results.push({ name, status: "UNVERIFIED", detail }),
  };
}

async function guarded(recorder, name, run) {
  try {
    await run();
  } catch (error) {
    // Only the error class and message of the transport failure; never a request header.
    recorder.fail(name, `request failed: ${error instanceof Error ? error.name : "error"}`);
  }
}

export async function runRouteChecks({ baseUrl, allowedOrigin }, recorder) {
  const fn = (name) => `${baseUrl}/functions/v1/${name}`;

  await guarded(recorder, "health responds 200", async () => {
    const r = await call(fn("health"));
    if (r.status === 200) recorder.pass("health responds 200");
    else recorder.fail("health responds 200", `status ${r.status}`);
  });

  await guarded(recorder, "research-status unknown id is controlled", async () => {
    const r = await call(`${fn("research-status")}?id=${randomUUID()}`);
    const controlled = (r.status === 404 || r.status === 401) && !looksLikeStackTrace(r.text);
    if (controlled) recorder.pass("research-status unknown id is controlled", `status ${r.status}`);
    else recorder.fail("research-status unknown id is controlled", `status ${r.status}`);
  });

  await guarded(recorder, "research-library without token is 401", async () => {
    const r = await call(`${fn("research-library")}?limit=5`);
    if (r.status === 401) recorder.pass("research-library without token is 401");
    else recorder.fail("research-library without token is 401", `status ${r.status}`);
  });

  for (const route of APPLICATION_ROUTES) {
    const name = `${route.name} wrong method is 405`;
    await guarded(recorder, name, async () => {
      const r = await call(fn(route.name), {
        method: route.wrong,
        ...(route.wrong === "POST"
          ? { body: "{}", headers: { "Content-Type": "application/json" } }
          : {}),
      });
      if (r.status === 405) recorder.pass(name);
      else recorder.fail(name, `${route.wrong} returned ${r.status}`);
    });
  }

  for (const route of APPLICATION_ROUTES) {
    const allowedName = `${route.name} preflight allows the allowed origin`;
    await guarded(recorder, allowedName, async () => {
      const r = await call(fn(route.name), {
        method: "OPTIONS",
        headers: {
          Origin: allowedOrigin,
          "Access-Control-Request-Method": route.accepted,
        },
      });
      if (r.headers.get("access-control-allow-origin") === allowedOrigin)
        recorder.pass(allowedName);
      else
        recorder.fail(allowedName, `status ${r.status}, allow-origin header missing or different`);
    });

    const deniedName = `${route.name} preflight omits allow-origin for another origin`;
    await guarded(recorder, deniedName, async () => {
      const r = await call(fn(route.name), {
        method: "OPTIONS",
        headers: {
          Origin: DISALLOWED_ORIGIN,
          "Access-Control-Request-Method": route.accepted,
        },
      });
      if (r.headers.get("access-control-allow-origin") === null) recorder.pass(deniedName);
      else recorder.fail(deniedName, "allow-origin header present");
    });
  }

  for (const name of ["cache-stats", "cache-invalidate"]) {
    const label = `${name} rejects a request without the administration secret`;
    await guarded(recorder, label, async () => {
      const r = await call(fn(name), name === "cache-stats" ? {} : { method: "POST", body: "{}" });
      if ([401, 403].includes(r.status)) recorder.pass(label, `status ${r.status}`);
      else recorder.fail(label, `status ${r.status}`);
    });
  }
}

async function managementApi(path, accessToken, init = {}) {
  return call(`https://api.supabase.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

const SCHEDULE_QUERY =
  "select jobname, schedule, command from cron.job where jobname = 'invoke-research-worker'";

/** Requirement 33.8: the schedule of migration 20261204000500 exists and targets research-worker. */
export async function runScheduleCheck({ projectRef, accessToken }, recorder) {
  const name = "worker schedule exists and targets research-worker";
  if (!accessToken) {
    recorder.unverified(name, "SUPABASE_ACCESS_TOKEN is not set");
    return;
  }
  await guarded(recorder, name, async () => {
    const r = await managementApi(`/v1/projects/${projectRef}/database/query`, accessToken, {
      method: "POST",
      body: JSON.stringify({ query: SCHEDULE_QUERY }),
    });
    if (r.status < 200 || r.status >= 300) {
      recorder.fail(name, `management API status ${r.status}`);
      return;
    }
    const rows = JSON.parse(r.text);
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (
      // The job command is read for its target only and is never printed.
      row &&
      typeof row.command === "string" &&
      row.command.includes("/functions/v1/research-worker")
    )
      recorder.pass(name, `schedule "${row.schedule}"`);
    else
      recorder.fail(
        name,
        row ? "schedule does not call research-worker" : "no invoke-research-worker job",
      );
  });
}

/** Requirement 33.9: list each WARN or ERROR finding; unexplained ones fail the run. */
export async function runAdvisorCheck({ projectRef, accessToken }, recorder) {
  const name = "security advisors have no unexplained WARN or ERROR finding";
  if (!accessToken) {
    recorder.unverified(name, "SUPABASE_ACCESS_TOKEN is not set");
    return [];
  }
  let findings = [];
  await guarded(recorder, name, async () => {
    const r = await managementApi(`/v1/projects/${projectRef}/advisors/security`, accessToken);
    if (r.status < 200 || r.status >= 300) {
      recorder.fail(name, `management API status ${r.status}`);
      return;
    }
    const body = JSON.parse(r.text);
    const lints = Array.isArray(body) ? body : (body.lints ?? []);
    findings = lints.filter((f) => ["WARN", "ERROR"].includes(String(f.level).toUpperCase()));
    for (const f of findings) {
      const known = isKnownIntendedFinding(f);
      console.log(
        `  advisor ${String(f.level).toUpperCase()} ${f.name}${known ? " (known, intended)" : " (UNEXPLAINED)"}`,
      );
      if (f.detail) console.log(`    ${String(f.detail).slice(0, 300)}`);
    }
    const unexplained = findings.filter((f) => !isKnownIntendedFinding(f));
    if (unexplained.length === 0) recorder.pass(name, `${findings.length} known finding(s)`);
    else recorder.fail(name, `${unexplained.length} unexplained finding(s)`);
  });
  return findings;
}

export function formatRecord(results, date = new Date()) {
  const lines = [
    RECORD_START,
    `Deployment_Check run on ${date.toISOString().slice(0, 10)}. No secret values are recorded.`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...results.map((r) => `| ${r.name} | ${r.status} | ${r.detail.replaceAll("|", "/")} |`),
    RECORD_END,
  ];
  return lines.join("\n");
}

function recordResult(results) {
  const file = resolve(ROOT, "doc/deployment.md");
  if (!existsSync(file)) {
    console.log("doc/deployment.md does not exist; result not recorded.");
    return;
  }
  const text = readFileSync(file, "utf8");
  const block = formatRecord(results);
  const start = text.indexOf(RECORD_START);
  const end = text.indexOf(RECORD_END);
  const next =
    start !== -1 && end > start
      ? text.slice(0, start) + block + text.slice(end + RECORD_END.length)
      : `${text.trimEnd()}\n\n${block}\n`;
  writeFileSync(file, next);
  console.log("Result recorded in doc/deployment.md.");
}

async function main() {
  const projectRef = readProjectRef();
  if (!projectRef) {
    console.error("Refusing to run: supabase/.temp/project-ref is missing or invalid.");
    process.exit(1);
  }
  const baseUrl = (process.env.SUPABASE_URL ?? `https://${projectRef}.supabase.co`).replace(
    /\/+$/,
    "",
  );
  const allowedOrigin = process.env.WEB_APP_ORIGIN ?? "http://localhost:3000";
  const accessToken = process.env.SUPABASE_ACCESS_TOKEN || undefined;

  const recorder = makeRecorder();
  await runRouteChecks({ baseUrl, allowedOrigin }, recorder);
  await runScheduleCheck({ projectRef, accessToken }, recorder);
  await runAdvisorCheck({ projectRef, accessToken }, recorder);

  for (const r of recorder.results) {
    console.log(`${r.status.padEnd(10)} ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
  }
  console.log(
    "Manual item (Requirement 33.6): confirm the hosted Auth site URL, redirect URLs, and email confirmation setting.",
  );

  if (process.argv.includes("--record")) recordResult(recorder.results);
  process.exit(recorder.results.every((r) => r.status === "PASS") ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
