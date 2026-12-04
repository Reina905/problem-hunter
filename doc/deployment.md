# Deployment runbook

This runbook deploys the backend of Problem Hunter to the Hosted_Project (the hosted Supabase project) and verifies it. It covers the Edge Functions of Specs 01, 04, 05, and 06, the migrations they need, the Auth settings, and the Vercel environment of the Web_App.

The repository is the source of truth. Every change to the Hosted_Project must exist as a file in `supabase/migrations/` or `supabase/functions/`, and the drift guard hooks in `.kiro/hooks/` must report "in sync" afterwards. Secrets are recorded by name only. No value appears in this file.

The maintainer deploys the Web_App to Vercel from this document. The automated tasks of the Application spec do not deploy it (Requirement 33.13).

## 1. Prerequisites

- The Supabase CLI is installed and logged in (`supabase login`, or `SUPABASE_ACCESS_TOKEN` in your shell).
- The project is linked: `supabase/.temp/project-ref` holds the 20-character project reference (`supabase link --project-ref <ref>`). `scripts/deploy-functions.mjs` and `scripts/deployment-check.mjs` refuse to run without it.
- Node.js and pnpm are installed, and `pnpm check` passes locally before you deploy.
- Deployed Web_App origin (OQ1): `<OQ1: production origin of the Web_App on Vercel, not yet supplied>`.

## 2. Deployment order

Run the steps in this order. Stop at the first failure.

1. **Apply the migrations that the Application spec added.** Migrations `20261206000000_application_export_usage.sql` and `20261206000100_application_library.sql` must be applied to the Hosted_Project before stage 1. `research-library` calls `list_user_research_sessions`, and the export routes call `record_export_usage`, so both functions must exist first. Apply them either through the Supabase power (`apply_migration`) or the Supabase CLI (`supabase db push`), always with the repository files as the source: the SQL applied must be the content of the files, and no SQL is written by hand. Do not edit an existing migration.
2. **Re-apply `public.claim_stage_job` from its migration file.** The function is defined in `supabase/migrations/20261204000100_research_pipeline_queue.sql`. Re-apply that definition from the file so the Hosted_Project matches the repository. This removes the one known pre-existing drift before the schema drift check.
3. **Set the Edge Function secrets** (section 3). Secrets are set by you, outside the repository, and never by the agent.
4. **Redeploy `research-create`, and every function that bundles changed shared code.** `research-create` returns the additive `anonymousExpiresAt` field (Decision D11), so the deployed `research-create` must be redeployed before the Web_App can follow the server expiry. `scripts/deploy-functions.mjs` includes it automatically, because its `index.ts` imports `../research/` and `../_shared/` modules. The script selects every directory of `supabase/functions/` that imports those paths.
5. **Stage 1: `research-library` alone.**

   ```bash
   node scripts/deploy-functions.mjs --confirm --stage 1
   ```

   Then run the Deployment_Check (section 6). Continue only if it passes.

6. **Stage 2: the remaining Application_Routes and the redeployed functions.**

   ```bash
   node scripts/deploy-functions.mjs --confirm --stage 2
   ```

   Running the script without `--stage` performs both stages in order, with no check in between. Prefer the two separate commands.

7. **Confirm the Auth settings** (section 4).
8. **Run the Deployment_Check again** with `--record` (section 6), then run the drift checks (section 8).
9. **Configure the Web_App on Vercel** (section 5).
10. **Run the manual live check** (section 7) when you want to see real providers working.

### Stage contents

| Stage | Functions |
| --- | --- |
| 1 | `research-library` |
| 2 | `research-save`, `generate-specification`, `export-kiro-spec`, then every other function whose `index.ts` imports a module under `../research/` or `../_shared/`, in alphabetical order (this includes `research-create`) |

The deployment script prints only function names and the project reference. It never reads or prints credentials.

`verify_jwt` of each function must equal its entry in `supabase/config.toml`. All current entries are `false`: handlers verify the Supabase Auth user token or the `x-anonymous-credential` header themselves, and the internal routes use their own shared secrets.

## 3. Edge Function secrets

Set the values from a file that is outside the repository and git-ignored:

```bash
supabase secrets set --env-file <path-to-your-private-env-file> --project-ref <ref>
```

Never print the values, commit them, or paste them into a conversation. `.env.example` lists the names with placeholders. Create distinct random values for the two shared secrets (`openssl rand -hex 32`, at least 32 characters each).

The Supabase platform injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into Edge Functions. Check with `supabase secrets list` that no value you set conflicts with them. `DATABASE_URL` is used by local database tests only and is not an Edge Function secret.

| Group | Names |
| --- | --- |
| LLM provider | `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL` |
| Search provider | `SEARCH_PROVIDER`, `SEARCH_API_KEY` |
| Provider limits | `LLM_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS`, `EXTRACTION_TIMEOUT_MS`, `ECONOMIC_DATA_TIMEOUT_MS`, `PROVIDER_MAX_RESPONSE_BYTES`, `LLM_MAX_INPUT_CHARS`, `LLM_MAX_OUTPUT_TOKENS`, optional `LLM_THINKING_LEVEL`, `EXTRACTION_MAX_CONTENT_CHARS` |
| Cache | `CACHE_ENABLED`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES` |
| CORS | `ALLOWED_ORIGINS` |
| Research Core | `ANONYMOUS_SESSION_TTL_SECONDS`, `SCOPE_STANDARD_MAX_SOURCES`, `SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_EXTRACTIONS`, `SCOPE_STANDARD_MAX_ANALYSES`, `SCOPE_STANDARD_MAX_CONCURRENCY`, `ANONYMOUS_MAX_ACTIVE_SESSIONS`, `USER_MAX_ACTIVE_SESSIONS` |
| Research Pipeline | `STAGE_LEASE_SECONDS`, `PIPELINE_WORKER_BUDGET_MS`, `STAGE_MAX_ATTEMPTS`, `STAGE_RETRY_BASE_DELAY_SECONDS`, `STAGE_RETRY_MAX_DELAY_SECONDS`, `WORKER_BATCH_SIZE`, `SESSION_STALL_TIMEOUT_SECONDS`, `RECOVERY_SWEEP_BATCH_SIZE`, `PROGRESS_MIN_INTERVAL_MS` |
| Cache TTL by category | `CACHE_TTL_SEARCH_PROBLEMS`, `CACHE_TTL_SEARCH_GENERAL`, `CACHE_TTL_SEARCH_COMPETITORS`, `CACHE_TTL_SEARCH_PRICING`, `CACHE_TTL_SEARCH_TIME_SENSITIVE`, `CACHE_TTL_EXTRACTION_COMMUNITY`, `CACHE_TTL_EXTRACTION_ARTICLE`, `CACHE_TTL_EXTRACTION_DOCUMENTATION`, `CACHE_TTL_EXTRACTION_PRICING` |
| Cache locks | `CACHE_LOCK_TTL_SECONDS`, `CACHE_LOCK_WAIT_TIMEOUT_MS`, `CACHE_LOCK_POLL_INTERVAL_MS` |
| Internal shared secrets | `PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET` |
| Evidence and Opportunities | `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX`, `EVIDENCE_EXCERPT_MAX_CHARS`, `AGENT_TIME_MARGIN_MS`, `RESULTS_PAGE_SIZE_MAX` |
| Application (new) | `EXPORT_LIMIT_ANONYMOUS_PER_PERIOD`, `EXPORT_LIMIT_USER_PER_PERIOD`, `EXPORT_LIMIT_PERIOD_SECONDS`, `EXPORT_MAX_BYTES`, `LIBRARY_PAGE_SIZE_MAX` |

`ALLOWED_ORIGINS` must contain the deployed Web_App origin (`<OQ1>`) and `http://localhost:3000`, comma separated, with no wildcard. The browser never calls an Edge Function directly (the Credential_Proxy of the Web_App does), so CORS is defense in depth and not an authorization mechanism.

The `pg_cron` schedule of migration `20261204000500_research_pipeline_worker_schedule.sql` calls `research-worker` with `PIPELINE_WORKER_SECRET`. The Vault entries it needs are compared by name only.

## 4. Hosted Auth settings

Only you can read and change these in the Supabase dashboard (Authentication). The agent cannot.

Intent, taken from `supabase/config.toml` and the requirements:

| Setting | Intended value | Confirmed value |
| --- | --- | --- |
| Site URL | the deployed Web_App origin (OQ1) | `<OQ2: not yet confirmed>` |
| Redirect URLs | the deployed Web_App origin and `http://localhost:3000` | `<OQ2: not yet confirmed>` |
| Email confirmation | enabled on the Hosted_Project (the local `config.toml` has `enable_confirmations = false` for development only) | `<OQ2: not yet confirmed>` |

The Web_App passes a constant same-origin confirmation path, so the redirect URL list must include the origin that serves it.

### Checklist item (Requirement 33.6)

- [ ] Site URL equals the deployed Web_App origin.
- [ ] Redirect URLs include the deployed Web_App origin and `http://localhost:3000`.
- [ ] Email confirmation is enabled (or the actual setting is recorded in the table above; the Web_App works with either value).
- [ ] The confirmed values are written into the "Confirmed value" column above, without secrets.

The `scripts/deployment-check.mjs` run prints this item as a manual reminder, because the settings cannot be read without the dashboard.

## 5. Vercel environment (Web_App)

The maintainer creates the Vercel project from `apps/web` and sets these environment variables. Only `NEXT_PUBLIC_*` variables belong in Vercel:

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | the Hosted_Project API URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the publishable (anon) key of the Hosted_Project |

Do not add the service role key, a provider key, `DATABASE_URL`, `PIPELINE_WORKER_SECRET`, or `CACHE_ADMIN_SECRET` to Vercel. Neither the browser nor the Credential_Proxy needs them. After the first deployment, add the Vercel origin to `ALLOWED_ORIGINS` and to the Auth settings (OQ1, section 3 and section 4), and set `WEB_APP_ORIGIN` for the Deployment_Check.

## 6. Deployment_Check

The check verifies the Hosted_Project without calling a paid provider. Every request is unauthenticated or deliberately invalid.

```bash
# SUPABASE_ACCESS_TOKEN is needed for the schedule and advisor checks.
# WEB_APP_ORIGIN defaults to http://localhost:3000.
WEB_APP_ORIGIN=<deployed origin> node scripts/deployment-check.mjs
WEB_APP_ORIGIN=<deployed origin> node scripts/deployment-check.mjs --record
```

`--record` writes the result, without secrets, between the markers at the end of this file. The run exits with `0` only when every check passes. Without `SUPABASE_ACCESS_TOKEN`, the schedule and advisor checks are `UNVERIFIED` and the run fails.

What it asserts:

- `health` responds `200`.
- `research-status` for a random UUID without a credential responds with a controlled `404` or `401` and no stack trace.
- `research-library` without a token responds `401`.
- Each Application_Route (`research-library`, `research-save`, `generate-specification`, `export-kiro-spec`) responds `405` to a wrong method.
- A preflight `OPTIONS` from an allowed origin returns the allow-origin header, and from another origin returns none.
- `cache-stats` and `cache-invalidate` reject a request without the administration secret.
- The worker schedule `invoke-research-worker` of migration `20261204000500` exists and targets `research-worker`.
- The Supabase security advisors report no WARN or ERROR finding other than the known intended ones below.

### Known intended advisor findings

| Level | Finding | Explanation |
| --- | --- | --- |
| INFO | `rls_enabled_no_policy` ("RLS enabled, no policy") on `export_usage` and the other server-only tables | These tables are reached only through `service_role` and the `SECURITY DEFINER` functions. With RLS enabled and no policy, `anon` and `authenticated` are denied by default. This is intended. |
| WARN | `authenticated` can execute `public.owns_progress_topic` | The Realtime policy of Spec 04 calls this function in the context of the signed-in user, so `authenticated` needs `EXECUTE`. The function only answers whether the caller owns a progress topic. |

Any other WARN or ERROR finding fails the check and must be explained or fixed. `scripts/deployment-check.mjs` treats only these two as known.

## 7. Manual live check with real providers

This check calls Gemini and Tavily, costs provider credits, and is **not part of the default automated suite** (`pnpm test` and `pnpm check` never run it). Run it by hand after the Deployment_Check passes:

1. Open the deployed Web_App, or run `pnpm --filter @problem-hunter/web dev` against the Hosted_Project.
2. Submit the "Discover a Problem" form (region, audience, languages, optional industry) and confirm that the response includes `anonymousExpiresAt`.
3. Watch the eight stages complete in the progress view. Anonymous visitors poll `research-status` every 2 to 3 seconds.
4. Open the results, an opportunity ("See more"), its sources, and the evidence.
5. Generate a specification, then download the opportunity file and the Kiro spec ZIP, and check that the export counts against the usage limit.
6. Register or sign in, save the research, and confirm that it appears in the Personal Library.

The automated live provider checks are separate and run only on request with `pnpm test:providers:live`.

## 8. Drift checks and exclusion list

After deployment, run the drift guard hooks of `.kiro/hooks/` (session check and after-cloud-change check) and the schema drift check:

```bash
pnpm check:schema
pnpm check:hooks
pnpm check:migrations
```

Both the hooks and the schema check must report "in sync" for migrations (compared by name), functions, and the schema. Secrets (Vault entries and Edge Function variables) are compared by name only.

Re-apply `public.claim_stage_job` from its migration file before the schema check (step 2 of section 2).

### Drift exclusion list

The check compares the whole Hosted_Project with the repository and excludes only these platform-managed objects. Any other difference fails the check, whatever its origin.

- The default `service_role` grants that the platform applies to objects.
- The function `public.rls_auto_enable()`, which the platform manages. Its `EXECUTE` revocation is in `20261203140000_revoke_rls_auto_enable_execute.sql`.

## 9. Recorded Deployment_Check result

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
