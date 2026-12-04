# Deployment runbook

This runbook deploys Problem Hunter to a hosted Supabase project (database, Auth, Realtime, queue, Edge Functions) and to Vercel (web app), and verifies the result. [`README.md`](../README.md) section 7 is the step-by-step walkthrough for a new project, including how to obtain every credential. This file is the reference for updates, the verification checks, and the known findings.

The repository is the source of truth. Every change to the hosted project must exist as a file in `supabase/migrations/` or `supabase/functions/`, and the drift guard hooks in `.kiro/hooks/` must report "in sync" afterwards. Secrets are recorded by name only. No value appears in this file.

The maintainer deploys the web app to Vercel by hand from this document. No automated task deploys it.

## 1. Prerequisites

- The Supabase CLI is installed and logged in (`supabase login`, or `SUPABASE_ACCESS_TOKEN` in your shell).
- The project is linked: `supabase/.temp/project-ref` holds the 20-character project reference (`supabase link --project-ref <ref>`). `scripts/deploy-functions.mjs` and `scripts/deployment-check.mjs` refuse to run without it.
- Node.js and pnpm are installed, and `pnpm check` passes locally before you deploy.
- You know the production origin of the web app on Vercel (referred to below as `<web origin>`, for example `https://problem-hunter.vercel.app`).

## 2. Deployment order

### First deployment of a new project

Follow `README.md` section 7. In short:

1. Create the two Vault secrets (`project_url`, `pipeline_worker_secret`) in the SQL Editor.
2. `supabase db push` applies all migrations, including the worker schedule.
3. `supabase secrets set --env-file <private file>` uploads the Edge Function secrets (section 3).
4. Deploy every function that has an `index.ts`:

   ```bash
   for entry in supabase/functions/*/index.ts; do
     supabase functions deploy "$(basename "$(dirname "$entry")")"
   done
   ```

5. Configure Auth (section 4).
6. Create the Vercel project (section 5) and add its origin to `ALLOWED_ORIGINS` and to the Auth URLs.
7. Run the deployment check (section 6) and the drift checks (section 8).
8. Run the manual live check (section 7).

### Updating an existing deployment

Run the steps in this order and stop at the first failure.

1. **Apply new migrations** with `supabase db push`, or through the Supabase power (`apply_migration`), always with the repository files as the source. The SQL applied must be the content of the files, and no SQL is written by hand. Never edit a migration that was already applied. Add a new one.
2. **Update secrets** when `.env.example` gained a name (section 3). Secrets are set by you, outside the repository, and never by an agent.
3. **Deploy the functions that changed**, and every function that bundles changed shared code under `supabase/functions/research/` or `supabase/functions/_shared/`. `scripts/deploy-functions.mjs` selects them and deploys in two stages:

   ```bash
   node scripts/deploy-functions.mjs --confirm --stage 1
   ```

   Stage 1 deploys `research-library` alone. Run the deployment check (section 6) and continue only if it passes.

   ```bash
   node scripts/deploy-functions.mjs --confirm --stage 2
   ```

   Stage 2 deploys the other application routes (`research-save`, `generate-specification`, `export-kiro-spec`) and then every other function whose `index.ts` imports a module under `../research/` or `../_shared/`, in alphabetical order. Running the script without `--stage` performs both stages with no check in between. Prefer the two separate commands. A function that imports neither (for example `health`) is deployed with `supabase functions deploy <name>`.
4. **Confirm the Auth settings** (section 4).
5. **Run the deployment check again** with `--record` (section 6), then the drift checks (section 8).
6. **Redeploy the web app.** Vercel deploys on every push to the connected branch.

The deploy script prints only function names and the project reference. It never reads or prints credentials.

`verify_jwt` of each function must equal its entry in `supabase/config.toml`. All entries are `false`: handlers verify the Supabase Auth user token or the `x-anonymous-credential` header themselves, and the internal routes use their own shared secrets.

## 3. Edge Function secrets

Set the values from a file that is outside the repository or git-ignored (`.env.production.local` matches the ignore rule `.env.*.local`):

```bash
FUNCTIONS_ENV=$(mktemp)
grep -vE '^(NEXT_PUBLIC_|SUPABASE_|DATABASE_URL)' .env.production.local > "$FUNCTIONS_ENV"
supabase secrets set --env-file "$FUNCTIONS_ENV"
rm "$FUNCTIONS_ENV"
```

Never print the values, commit them, or paste them into a conversation. `.env.example` lists the names with placeholders. Create distinct random values for the two shared secrets (`openssl rand -hex 32`, at least 32 characters each).

The Supabase platform injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into Edge Functions, so the command above filters every `SUPABASE_` name out. `DATABASE_URL` is used by local database tests only and is not an Edge Function secret. Check with `supabase secrets list` (names only).

| Group | Names |
| --- | --- |
| LLM provider | `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, optional `LLM_THINKING_LEVEL`, optional fallback `LLM_FALLBACK_PROVIDER`, `LLM_FALLBACK_API_KEY`, `LLM_FALLBACK_MODEL`, `LLM_FALLBACK_MAX_INPUT_CHARS`, `LLM_FALLBACK_MAX_OUTPUT_TOKENS` |
| Search provider | `SEARCH_PROVIDER`, `SEARCH_API_KEY` |
| Provider limits | `LLM_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS`, `EXTRACTION_TIMEOUT_MS`, `ECONOMIC_DATA_TIMEOUT_MS`, `PROVIDER_MAX_RESPONSE_BYTES`, `LLM_MAX_INPUT_CHARS`, `LLM_MAX_OUTPUT_TOKENS`, `EXTRACTION_MAX_CONTENT_CHARS` |
| Cache | `CACHE_ENABLED`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES` |
| CORS | `ALLOWED_ORIGINS` |
| Research Core | `ANONYMOUS_SESSION_TTL_SECONDS`, `SCOPE_STANDARD_MAX_SOURCES`, `SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_EXTRACTIONS`, `SCOPE_STANDARD_MAX_ANALYSES`, `SCOPE_STANDARD_MAX_CONCURRENCY`, `ANONYMOUS_MAX_ACTIVE_SESSIONS`, `USER_MAX_ACTIVE_SESSIONS` |
| Research Pipeline | `STAGE_LEASE_SECONDS`, `PIPELINE_WORKER_BUDGET_MS`, `STAGE_MAX_ATTEMPTS`, `STAGE_RETRY_BASE_DELAY_SECONDS`, `STAGE_RETRY_MAX_DELAY_SECONDS`, `WORKER_BATCH_SIZE`, `SESSION_STALL_TIMEOUT_SECONDS`, `RECOVERY_SWEEP_BATCH_SIZE`, `PROGRESS_MIN_INTERVAL_MS` |
| Cache TTL by category | `CACHE_TTL_SEARCH_PROBLEMS`, `CACHE_TTL_SEARCH_GENERAL`, `CACHE_TTL_SEARCH_COMPETITORS`, `CACHE_TTL_SEARCH_PRICING`, `CACHE_TTL_SEARCH_TIME_SENSITIVE`, `CACHE_TTL_EXTRACTION_COMMUNITY`, `CACHE_TTL_EXTRACTION_ARTICLE`, `CACHE_TTL_EXTRACTION_DOCUMENTATION`, `CACHE_TTL_EXTRACTION_PRICING` |
| Cache locks | `CACHE_LOCK_TTL_SECONDS`, `CACHE_LOCK_WAIT_TIMEOUT_MS`, `CACHE_LOCK_POLL_INTERVAL_MS` |
| Internal shared secrets | `PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET` |
| Evidence and Opportunities | `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX`, `EVIDENCE_EXCERPT_MAX_CHARS`, `AGENT_TIME_MARGIN_MS`, `RESULTS_PAGE_SIZE_MAX` |
| Application | `EXPORT_LIMIT_ANONYMOUS_PER_PERIOD`, `EXPORT_LIMIT_USER_PER_PERIOD`, `EXPORT_LIMIT_PERIOD_SECONDS`, `EXPORT_MAX_BYTES`, `LIBRARY_PAGE_SIZE_MAX` |

The `standard` scope reference values are 36 queries (`SCOPE_STANDARD_MAX_QUERIES`) and 24 analyses (`SCOPE_STANDARD_MAX_ANALYSES`). Each query costs 1 Tavily credit at `basic` depth and 2 credits at `advanced` depth (the `community` searches of `pain_discovery` and some `market_research` searches use `advanced`). Raising the queries from 24 to 36 raises the Tavily credits spent on queries per research by about 50%. Update the Supabase secrets of an existing deployment accordingly.

`ALLOWED_ORIGINS` must contain the deployed web origin and `http://localhost:3000`, comma separated, with no wildcard. The browser never calls an Edge Function directly (the Credential_Proxy of the web app does), so CORS is defense in depth and not an authorization mechanism. Change it alone with `supabase secrets set ALLOWED_ORIGINS=<web origin>,http://localhost:3000`.

`PIPELINE_WORKER_BUDGET_MS` must stay below `STAGE_LEASE_SECONDS * 1000` and below the Edge Function wall-clock limit of your plan (150 seconds on the free plan, 400 seconds on paid plans).

### Worker schedule and Vault

The `pg_cron` job `invoke-research-worker` of migration `20261204000500_research_pipeline_worker_schedule.sql` calls `research-worker` every 5 seconds. It reads two Vault secrets by name: `project_url` (`https://<project-ref>.supabase.co`) and `pipeline_worker_secret` (the same value as the `PIPELINE_WORKER_SECRET` function secret). If they did not exist when the migration ran, it skipped the schedule with a notice. Create them in the SQL Editor, then run the contents of the migration file again (it is idempotent). To rotate the worker secret, update both the Vault secret and the function secret. Vault entries and function secrets are compared by name only.

## 4. Hosted Auth settings

Only you can read and change these, in the Supabase dashboard (Authentication). Agents cannot.

| Setting | Intended value | Confirmed value |
| --- | --- | --- |
| Site URL | `<web origin>` | not recorded |
| Redirect URLs | `<web origin>/**` and `http://localhost:3000/**` | not recorded |
| Email confirmation | enabled on the hosted project (the local `config.toml` has `enable_confirmations = false` for development only) | not recorded |

The web app passes a same-origin confirmation path, so the redirect URL list must include the origin that serves it. The built-in mail sender of a hosted project is heavily rate limited. For a public demo, configure your own SMTP provider.

### Checklist

- [ ] Site URL equals the deployed web origin.
- [ ] Redirect URLs include the deployed web origin and `http://localhost:3000`.
- [ ] Email confirmation is enabled (or the actual setting is recorded in the table above; saving works with either value).
- [ ] The confirmed values are written into the "Confirmed value" column, without secrets.

`scripts/deployment-check.mjs` prints this item as a manual reminder, because the settings cannot be read without the dashboard.

## 5. Vercel environment (web app)

Create the Vercel project from the repository with Root Directory `apps/web` and "Include source files outside of the Root Directory" enabled (the app uses the workspace package `packages/contracts`). Use Node.js 22. Only `NEXT_PUBLIC_*` variables belong in Vercel:

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | the hosted project API URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the legacy `anon` key of the hosted project (the functions recognize `SUPABASE_ANON_KEY`, not the publishable key) |

Do not add the service role key, a provider key, `DATABASE_URL`, `PIPELINE_WORKER_SECRET`, or `CACHE_ADMIN_SECRET` to Vercel. Neither the browser nor the Credential_Proxy needs them. After the first deployment, add the Vercel origin to `ALLOWED_ORIGINS` and to the Auth settings (sections 3 and 4), and set `WEB_APP_ORIGIN` for the deployment check.

## 6. Deployment check

The check verifies the hosted project without calling a paid provider. Every request is unauthenticated or deliberately invalid.

```bash
# SUPABASE_ACCESS_TOKEN is needed for the schedule and advisor checks.
# WEB_APP_ORIGIN defaults to http://localhost:3000.
WEB_APP_ORIGIN=<web origin> node scripts/deployment-check.mjs
WEB_APP_ORIGIN=<web origin> node scripts/deployment-check.mjs --record
```

Create the access token at <https://supabase.com/dashboard/account/tokens>. `--record` writes the result, without secrets, between the markers at the end of this file. The run exits with `0` only when every check passes. Without `SUPABASE_ACCESS_TOKEN`, the schedule and advisor checks are `UNVERIFIED` and the run fails.

What it asserts:

- `health` responds `200`.
- `research-status` for a random UUID without a credential responds with a controlled `404` or `401` and no stack trace.
- `research-library` without a token responds `401`.
- Each application route (`research-library`, `research-save`, `generate-specification`, `export-kiro-spec`) responds `405` to a wrong method.
- A preflight `OPTIONS` from an allowed origin returns the allow-origin header, and from another origin returns none.
- `cache-stats` and `cache-invalidate` reject a request without the administration secret.
- The worker schedule `invoke-research-worker` exists and targets `research-worker`.
- The Supabase security advisors report no WARN or ERROR finding other than the known intended ones below.

### Known advisor findings

| Level | Finding | Explanation |
| --- | --- | --- |
| INFO | `rls_enabled_no_policy` on the application tables | These tables are reached only through `service_role` and the `SECURITY DEFINER` functions. With RLS enabled and no policy, `anon` and `authenticated` are denied by default. This is intended. |
| WARN | `authenticated` can execute `public.owns_progress_topic` | The Realtime policy calls this function in the context of the signed-in user, so `authenticated` needs `EXECUTE`. The function only answers whether the caller owns a progress topic. |
| WARN | `auth_leaked_password_protection`: leaked password protection is disabled | A Supabase Auth setting (checks passwords against HaveIBeenPwned) that needs a paid plan. Enable it under Authentication when your plan allows. Until then `scripts/deployment-check.mjs` reports it as unexplained, because the script treats only the first two rows as known. |

Any other WARN or ERROR finding fails the check and must be explained or fixed.

## 7. Manual live check with real providers

This check calls Gemini and Tavily, costs provider credits, and is **not part of the default automated suite** (`pnpm test` and `pnpm check` never run it). Run it by hand after the deployment check passes:

1. Open the deployed web app, or run `pnpm --filter @problem-hunter/web dev` with `apps/web/.env.local` pointing at the hosted project.
2. Submit the "Discover a Problem" form (region, audience, languages, optional industry) and confirm that research starts without signing in.
3. Watch the eight stages complete in the progress view. Anonymous visitors poll `research-status` every 2 to 3 seconds. A typical run takes one to three minutes.
4. Open the results, an opportunity ("See more"), its sources, and the evidence.
5. Open the specification, download the opportunity file and the Kiro spec ZIP, and check that the export counts against the usage limit.
6. Register or sign in, save the research, and confirm that it appears in the Personal Library.
7. Read the server-side cache statistics: `curl -H "x-admin-secret: $CACHE_ADMIN_SECRET" https://<project-ref>.supabase.co/functions/v1/cache-stats`.

The automated live provider checks are separate and run only on request with `pnpm test:providers:live`.

## 8. Drift checks and exclusion list

After deployment, run the drift guard hooks of `.kiro/hooks/` (session check and after-cloud-change check) and the schema drift check:

```bash
pnpm check:schema
pnpm check:hooks
pnpm check:migrations
```

Both the hooks and the schema check must report "in sync" for migrations (compared by name, never by version, because the hosted version is the apply time), functions, and the schema. `pnpm check:schema` compares the local database, which `supabase start` builds from the migrations, with the migrations. The hosted project is compared by the session-start hook through the Supabase power.

### Name comparison does not detect stale code

The hook compares function names only. A function can have the right name and old code, because each deployed bundle includes its own copy of `supabase/functions/research/`, `_shared/`, and `packages/contracts/`. After any change to those folders, redeploy every function that imports them (`scripts/deploy-functions.mjs` selects them). To verify, call `get_edge_function` through the Supabase power and compare each returned file with the repository file of the same path.

### Drift exclusion list

The comparison excludes only these platform-managed objects. Any other difference fails the check, whatever its origin.

- The default `service_role` grants that the platform applies to objects.
- The function `public.rls_auto_enable()`, which the platform manages. Its `EXECUTE` revocation is in `20261203140000_revoke_rls_auto_enable_execute.sql`.

## 9. Recorded deployment check result

`scripts/deployment-check.mjs --record` replaces the content between the markers. Do not edit between them by hand, and do not put a secret there.

<!-- deployment-check:start -->
Deployment_Check run on 2026-12-04. No secret values are recorded.

| Check | Result | Detail |
| --- | --- | --- |
| health responds 200 | PASS |  |
| research-status unknown id is controlled | PASS | status 401 |
| research-library without token is 401 | PASS |  |
| research-library wrong method is 405 | PASS |  |
| research-save wrong method is 405 | PASS |  |
| generate-specification wrong method is 405 | PASS |  |
| export-kiro-spec wrong method is 405 | PASS |  |
| research-library preflight allows the allowed origin | PASS |  |
| research-library preflight omits allow-origin for another origin | PASS |  |
| research-save preflight allows the allowed origin | PASS |  |
| research-save preflight omits allow-origin for another origin | PASS |  |
| generate-specification preflight allows the allowed origin | PASS |  |
| generate-specification preflight omits allow-origin for another origin | PASS |  |
| export-kiro-spec preflight allows the allowed origin | PASS |  |
| export-kiro-spec preflight omits allow-origin for another origin | PASS |  |
| cache-stats rejects a request without the administration secret | PASS | status 403 |
| cache-invalidate rejects a request without the administration secret | PASS | status 403 |
| worker schedule exists and targets research-worker | UNVERIFIED | SUPABASE_ACCESS_TOKEN is not set |
| security advisors have no unexplained WARN or ERROR finding | UNVERIFIED | SUPABASE_ACCESS_TOKEN is not set |
<!-- deployment-check:end -->
