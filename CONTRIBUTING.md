# Contributing to Problem Hunter

This guide covers setup, commands, repository structure, and the rules every change must follow. The product and technical specification is [`doc/spec-project.md`](doc/spec-project.md). Architecture, coding, security, and testing guidelines are in [`.kiro/steering/`](.kiro/steering/).

## Required tool versions

| Tool         | Version                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Node.js      | `>=22.0.0` (`engines` in `package.json`). Node 22.18 or later runs the TypeScript scripts natively. |
| pnpm         | `10.33.0` (`packageManager` in `package.json`; `engines` requires `>=10.33.0`)                      |
| Deno         | `2.x` (matches `deno_version = 2` in `supabase/config.toml`)                                        |
| Docker       | Current stable, required by the local Supabase stack                                                |
| Supabase CLI | Current stable                                                                                      |

## Setup

1. Clone the repository and enter it:
   ```bash
   git clone <repository-url> problem-hunter
   cd problem-hunter
   ```
2. Install dependencies (the lockfile is committed; use `--frozen-lockfile` to guarantee it is not modified):
   ```bash
   pnpm install --frozen-lockfile
   ```
3. Copy the environment template and fill in placeholders:
   ```bash
   cp .env.example .env.local
   ```
4. Start the local Supabase stack. Docker must be running. All migrations are applied on start:
   ```bash
   supabase start
   ```
5. Start the web application:
   ```bash
   pnpm --filter @problem-hunter/web dev
   ```
   The app runs at <http://localhost:3000>.
6. Optionally serve the Health Edge Function locally and call it with a GET request:
   ```bash
   supabase functions serve health
   ```

## Root scripts

Run these from the repository root.

| Script                  | Purpose                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm typecheck`        | Type checks `packages/contracts` and `apps/web`, the root scripts, and the Edge Functions (`deno check`).                                                                      |
| `pnpm lint`             | Runs ESLint on the whole repository. Explicit `any` and unused variables are errors.                                                                                           |
| `pnpm format:check`     | Verifies Prettier formatting without changing files.                                                                                                                           |
| `pnpm format`           | Applies Prettier formatting.                                                                                                                                                   |
| `pnpm test`             | Runs Vitest unit and contract tests, then the Deno tests for Edge Functions. Needs no network or provider keys.                                                                |
| `pnpm test:db`          | Runs database tests against the local database. Refuses to run unless the target is classified local or isolated.                                                              |
| `pnpm check:migrations` | Migration safety check: fails on a data-losing statement without a preceding data-safety marker.                                                                               |
| `pnpm check:hooks`      | Hook guard check: verifies the three named drift-guard hooks exist, are valid, and are enabled.                                                                                |
| `pnpm check:changed`    | Fast check of files changed since HEAD: eslint, prettier, related tests, and the owning project's type check. Run by the Kiro quality hook. Not a substitute for `pnpm check`. |
| `pnpm check:secrets`    | Scans Git-tracked files for known secret patterns.                                                                                                                             |
| `pnpm check:schema`     | Verifies the local database schema matches the schema produced by the committed migrations.                                                                                    |
| `pnpm check`            | Aggregate quality check: runs all of the scripts above except `build` and `format`.                                                                                            |
| `pnpm build`            | Produces a production build of the web application.                                                                                                                            |

`pnpm test:db` and `pnpm check:schema` need the local Supabase stack. `DATABASE_URL` defaults to the local database (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`). If Deno is not installed, the Deno steps print a `SKIPPED` line. Install Deno so those checks run. Set `DB_TESTS_REQUIRED=1` to make a skipped database test fail, as CI should.

## Repository layout and dependency boundaries

```text
problem-hunter/
├── .kiro/                 # Kiro steering, specs, and hooks (committed, never git-ignored)
├── apps/web/              # Next.js App Router application
├── packages/contracts/    # Shared Zod schemas and inferred types
├── supabase/
│   ├── config.toml        # Local Supabase configuration (no secrets)
│   ├── migrations/        # Version-controlled PostgreSQL migrations
│   ├── functions/         # Edge Functions (Deno), one directory each
│   └── tests/db/          # Database tests
├── scripts/               # Repository-level quality check scripts
├── doc/                   # Product and technical documentation
└── .env.example           # Environment variable template
```

Dependency boundaries:

- `apps/web` may import `packages/contracts`. It must not contain research execution, agent logic, provider implementations, or cache logic, and it never reads a Server_Secret.
- `packages/contracts` depends only on Zod. It must not import Next.js, React, Supabase clients, Node.js built-ins, or provider SDKs, so it runs unchanged on Node.js and Deno.
- `supabase/functions` may import `packages/contracts` (through each function's `deno.json` import map). It must not import anything from `apps/web`.
- `apps/web` and `supabase/functions` never depend on each other.
- A dependency belongs in the `package.json` of the workspace that uses it. The root `package.json` holds only tools for repository-level workflows.

## Database migrations

Every schema change is a timestamp-ordered SQL file in `supabase/migrations/`. Merged migrations are never edited; add a new one instead.

| Task                                         | Command                         |
| -------------------------------------------- | ------------------------------- |
| Create a migration                           | `supabase migration new <name>` |
| Apply pending migrations to the local DB     | `supabase migration up`         |
| Reset the local DB and replay all migrations | `supabase db reset`             |
| Verify local schema matches the migrations   | `pnpm check:schema`             |
| Verify migration safety                      | `pnpm check:migrations`         |

Migrations must be deterministic, contain no secrets or environment-specific values, and follow the data-safety rule. A statement that can lose data (`DROP TABLE`, `DROP COLUMN`, a narrowing `ALTER COLUMN ... TYPE`, `TRUNCATE`, or `DELETE` without `WHERE`) must be preceded by a comment naming the backup or preserving step:

```sql
-- data-safety: backup copy rows to legacy_items before dropping the column
ALTER TABLE items DROP COLUMN legacy_code;
```

The marker format is `-- data-safety: <backup|preserve> <description>` and the description must not be empty.

### Cloud changes must leave repository files

The repository is the source of truth for the hosted Supabase project. Any change made to the cloud project through the Supabase power or MCP tools (schema, RLS policies, functions, triggers, queues, Realtime publications, Edge Function code) must leave a matching file in `supabase/migrations/` or `supabase/functions/`. The three drift-guard hooks in `.kiro/hooks/` enforce this and report drift. Do not remove, disable, or rename them without updating the hook guard check. Other hooks may be added freely. Secrets are recorded in `.env.example` by name only.

## Environment variables

Copy `.env.example` to `.env.local`. Real environment files (`.env`, `.env.local`, `.env.*.local`) are git-ignored. **Never commit real secrets.**

**Public_Variables** are safe for the browser and use the `NEXT_PUBLIC_` prefix:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

**Server_Secrets** stay server-side. Never give them a `NEXT_PUBLIC_` prefix and never read them from `apps/web`:

- `SUPABASE_SERVICE_ROLE_KEY`
- `DATABASE_URL`
- `LLM_API_KEY`
- `SEARCH_API_KEY`

**Other server-side configuration** (not secret, but backend-only):

- `LLM_PROVIDER` (default `gemini`), `LLM_MODEL`
- `SEARCH_PROVIDER` (default `tavily`)
- `CACHE_ENABLED`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES` (default `10000`)
- `SEARCH_CACHE_TTL` (default `604800`), `EXTRACTION_CACHE_TTL` (default `604800`), `AI_CACHE_TTL` (default `259200`), all in seconds
- `ALLOWED_ORIGINS`: comma-separated CORS origins for Edge Functions. No wildcard. CORS is not authorization.

Backend configuration is validated at startup by a Zod schema in `packages/contracts`. A failure names the variable and never prints its value. `pnpm check:secrets` fails if a tracked file matches a known secret pattern.

## Research Core

`supabase/functions/research/` holds the framework-independent Research Core (Spec 02): the research session lifecycle, configuration validation, and use cases. Entry point: `mod.ts`.

```text
supabase/functions/research/
├── domain/         # Entities, state transitions, business rules
├── application/    # Use cases and the ports (interfaces) they need
├── infra/          # Implementations of application ports
└── testing/        # In-memory doubles, fixtures, and contract suites
```

Layer rules (enforced by `architecture-test.test.ts`):

- `domain` depends on nothing.
- `application` depends only on `domain` and `packages/contracts`.
- `infra` and `testing` implement application ports. Nothing in `domain` or `application` imports them.

### Running the tests

| Command                                       | Purpose                                                                                                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm vitest run supabase/functions/research` | Runs all Research Core tests. Needs no network, database, or provider keys.                                                                                                |
| `deno-portability.test.ts` (part of above)    | Runs `deno check` on `mod.ts` and `deno test` on Deno-native tests (files using `Deno.test`) with no permissions beyond read. Prints `SKIPPED` when Deno is not installed. |
| `pnpm check`                                  | Aggregate check (typecheck, lint, format, tests, guards). Run before a pull request.                                                                                       |

In-memory doubles in `testing/` (for example `in-memory-research-session-repository.ts`) stand in for persistence. The shared contract suites in `testing/contracts/` define the behavior every port implementation must satisfy. Run a new implementation through the same suite as the in-memory double.

### Settings

Research Core settings are in the `Research Core` section of `.env.example`: `ANONYMOUS_SESSION_TTL_SECONDS`, `SCOPE_STANDARD_MAX_SOURCES`, `SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_EXTRACTIONS`, `SCOPE_STANDARD_MAX_ANALYSES`, `SCOPE_STANDARD_MAX_CONCURRENCY`, `ANONYMOUS_MAX_ACTIVE_SESSIONS`, and `USER_MAX_ACTIVE_SESSIONS`. They are validated by a Zod schema in `packages/contracts`.

### Scope boundary

Spec 02 contains no Supabase repository, no Edge Function route, no provider code, and no migration. Those belong to Spec 03 (providers) and Spec 04 (pipeline and persistence).

Spec 04 obligations:

- Read the stored session status before executing a requested stage.
- Add the Failure_Record columns by migration.

### Provider Integration

Spec 03 adds the provider layer inside the Research Core. It follows the same layer rules: ports are in `application/ports/`, Adapters are in `infra/providers/`, and nothing in `domain` or `application` imports `infra`.

**Ports and Adapters.** Each Provider_Port has one Adapter:

| Port                   | Adapter                        | Host                                |
| ---------------------- | ------------------------------ | ----------------------------------- |
| `LLMProvider`          | `gemini-adapter.ts`            | `generativelanguage.googleapis.com` |
| `SearchProvider`       | `tavily-search-adapter.ts`     | `api.tavily.com`                    |
| `ExtractionProvider`   | `tavily-extraction-adapter.ts` | `api.tavily.com`                    |
| `EconomicDataProvider` | `world-bank-adapter.ts`        | `api.worldbank.org`                 |

`provider-factory.ts` builds the Adapters from the validated configuration. Every Adapter validates what it returns with Zod, so callers never see a provider-specific field name.

**Source_Catalog.** `infra/providers/source-catalog.ts` maps each source type to its domains. Hacker News and GitHub Issues are reached through Tavily search restricted to those domains, not through a separate adapter. The catalog is exported from `mod.ts` as read-only, frozen data. Do not mutate it or copy its lists into other modules.

**Outbound allow-list.** All provider requests go through the guarded HTTP client in `infra/providers/http-client.ts`. It permits only three hosts: `generativelanguage.googleapis.com`, `api.tavily.com`, and `api.worldbank.org`. It uses HTTPS, does not follow redirects, and applies a timeout and a response size cap. Each credential is sent only to its own provider. Adding a host requires an architectural decision.

Any future direct server-side fetch of external URLs requires resolved-IP validation, redirect validation, and DNS rebinding protection, as required by `.kiro/steering/security.md` section 8. The allow-list above does not cover that case.

**Environment variables.** These are in the `Provider Integration` section of `.env.example` and are validated by a Zod schema in `packages/contracts`:

- `LLM_TIMEOUT_MS` (default `60000`), `SEARCH_TIMEOUT_MS` (default `15000`), `EXTRACTION_TIMEOUT_MS` (default `30000`), `ECONOMIC_DATA_TIMEOUT_MS` (default `10000`)
- `PROVIDER_MAX_RESPONSE_BYTES` (default `2000000`)
- `LLM_MAX_INPUT_CHARS` (default `200000`), `LLM_MAX_OUTPUT_TOKENS` (default `8192`), optional `LLM_THINKING_LEVEL` (`minimal`, `low`, `medium`, `high`)
- `EXTRACTION_MAX_CONTENT_CHARS` (default `50000`)

`LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, and `SEARCH_API_KEY` already exist (see Environment variables).

**Adapter tests.** Run them with the Research Core tests:

```bash
pnpm vitest run supabase/functions/research
```

They use a scripted fake HTTP client and fixtures in `testing/`, so they need no network or credentials. Each Adapter also runs through the shared contract suite in `testing/contracts/`.

**Live checks.** `pnpm test:providers:live` calls the real providers and is not part of `pnpm test` or `pnpm check`. It needs `LLM_API_KEY` (Gemini) and `SEARCH_API_KEY` (Tavily) in the environment. The World Bank check needs no credential. Live calls can consume provider quota.

**Scope boundary.** Spec 03 contains no cache, retry, queue, agent, Edge Function route, or migration. Caching, retries, and queues belong to Spec 04, and agents belong to Spec 05. Routes that expose results belong to Specs 04 to 06.

### Research Pipeline

Spec 04 runs research as controlled, recoverable stage jobs. A research run never executes inside one HTTP request.

**Architecture.** `research-create` creates the session and a job, then publishes the first stage to a Supabase Queue (pgmq). `pg_cron` calls `research-worker` every 5 seconds through `pg_net`. The worker reads messages, claims each job atomically, runs the registered Stage_Handler within `PIPELINE_WORKER_BUDGET_MS`, persists the result, and publishes the next stage. Retries are bounded (`STAGE_MAX_ATTEMPTS`) and a recovery sweep repairs stalled jobs. The same layer rules as the Research Core apply: Supabase code lives in `infra/` (`supabase-*.ts`, `pipeline-composition.ts`) and implements ports from `application/`. Ports have In_Memory_Doubles in `testing/`. Provider calls go through the cache layer, and a Research_Pool scoped to each session holds collected sources so stages reuse them. Progress is stored in `research_progress`. Anonymous visitors poll `research-status`; registered owners also receive private Realtime broadcasts.

**Environment variables.** The `Research Pipeline` section of `.env.example` lists them, all validated by a Zod schema in `packages/contracts`: `STAGE_LEASE_SECONDS`, `PIPELINE_WORKER_BUDGET_MS`, `STAGE_MAX_ATTEMPTS`, `STAGE_RETRY_BASE_DELAY_SECONDS`, `STAGE_RETRY_MAX_DELAY_SECONDS`, `WORKER_BATCH_SIZE`, `SESSION_STALL_TIMEOUT_SECONDS`, `RECOVERY_SWEEP_BATCH_SIZE`, the `CACHE_TTL_*` family, `CACHE_LOCK_TTL_SECONDS`, `CACHE_LOCK_WAIT_TIMEOUT_MS`, `CACHE_LOCK_POLL_INTERVAL_MS`, `PROGRESS_MIN_INTERVAL_MS`, and the secrets `PIPELINE_WORKER_SECRET` and `CACHE_ADMIN_SECRET`. Generate each secret separately (`openssl rand -hex 32`) and set it as a Supabase function secret. Never commit values.

**Migrations.** Files `20261204000000` to `20261204001000` (`research_pipeline_*`) add the core tables, queue functions, cache functions, budget and pool functions, progress Realtime policy, worker schedule, session functions, job scans, cache stats, read helpers, and a Realtime policy fix. They are applied to the hosted project with `supabase db push` (or the Supabase power, which must leave the same file in `supabase/migrations/`). Run `pnpm check:schema` to detect drift.

**One-time Vault setup (per environment).** The worker schedule migration references two Vault secrets by name only (design ID4). Create them once in the SQL editor, replacing the placeholders. Do not put real values in any file:

```sql
select vault.create_secret('<project URL, https://<ref>.supabase.co>', 'project_url');
select vault.create_secret('<same value as the PIPELINE_WORKER_SECRET function secret>', 'pipeline_worker_secret');
```

If the secrets did not exist when the migration ran, it skipped the schedule with a notice. After creating them, re-run the `DO` block in `20261204000500_research_pipeline_worker_schedule.sql`. To rotate, update both the Vault secret and the function secret.

**Edge Functions and authorization.** All five set `verify_jwt = false` in `supabase/config.toml`; each handler authorizes the request itself before reading the body or touching a table.

| Function           | Caller           | Authorization                                                                                                   |
| ------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `research-create`  | Visitor or user  | Supabase Auth user token, or `x-anonymous-credential` checked against its stored hash. Never a body identifier. |
| `research-status`  | Visitor or user  | Same as above. A foreign or missing session returns 404.                                                        |
| `research-worker`  | `pg_cron`        | `x-worker-secret` equal to `PIPELINE_WORKER_SECRET`, constant-time comparison.                                  |
| `cache-stats`      | Server-side only | `x-admin-secret` equal to `CACHE_ADMIN_SECRET`.                                                                 |
| `cache-invalidate` | Server-side only | `x-admin-secret` equal to `CACHE_ADMIN_SECRET`.                                                                 |

**Running and testing.**

```bash
pnpm test      # Vitest and Deno tests, including the pipeline; no network or provider credentials
pnpm test:db   # database tests against the local Supabase stack (supabase start)
```

Set `DB_TESTS_REQUIRED=1` so a skipped database test fails. `pnpm test:db` covers concurrency (`reserve_budget`, locks, claims), privileges, and Realtime policy. Every port implementation runs the shared suites in `testing/contracts/`.

**Testing conventions.** Use conventional example tests. `fast-check` is used only for Job_Lifecycle (state-transition invariants). Do not use it elsewhere without a concrete need. Tests inject the clock, id generator, and `sleep`, so they use no real timers.

**Residual risks.** `pg_net` queues requests in `net.http_request_queue`, which login-capable roles can read until the request is sent. The `x-worker-secret` header read from Vault is exposed there for that short window. This risk is accepted and cannot be removed by this design. Keep database access restricted and rotate the secret if exposure is suspected.

**Scope boundary.** Spec 04 ships the pipeline with no real Stage_Handlers. Spec 05 registers them (the four agents and the evidence layer). A deployment without registered handlers fails sessions closed instead of reporting them complete. Result routes belong to Specs 05 and 06.

### Evidence and Opportunities

Spec 05 registers the eight Stage_Handlers that Spec 04 left empty. They turn collected sources into evidence-backed pain points, competitors, market gaps, and opportunities. Handlers use the same layer rules as the rest of the Research Core. They reach providers only through application ports and persist only through ports.

**Agent layout.** `supabase/functions/research/application/agents/` holds `agent-handlers.ts` (`makeAgentHandlers(deps)` returns the eight handlers; the composition root passes them to `makeHandlerRegistry`, which rejects a missing or duplicated stage) and `agent-settings.ts`. Each agent has its own directory with `prompts.ts`, `schemas.ts`, and one file per stage. `shared/` holds what every handler repeats: deadline guard, allotment tracking, checkpoints, search plans, Source_Handle mapping, and discard counting. Pure rules (claim status, confidence, scores, frequency, source independence, excerpt verification, personas, allotments) are in `domain/evidence/`.

**Stage-to-agent mapping.**

| Stage                                                    | Agent                 |
| -------------------------------------------------------- | --------------------- |
| `audience_research`, `pain_discovery`, `pain_validation` | Pain Hunter           |
| `market_research`, `market_gap_analysis`                 | Market Hunter         |
| `opportunity_generation`, `opportunity_evaluation`       | Opportunity Architect |
| `evidence_audit`                                         | Evidence Auditor      |

**Stage_Allotment.** `domain/evidence/stage-allotment.ts` divides the Scope_Limits among the stages by fixed integer weights (floor, then the largest remainders, ties by table order). The sum never exceeds a limit. At the reference limits (24 queries, 20 extractions, 16 analyses, 40 sources):

| Stage                    | Queries | Extractions | Analyses | Sources |
| ------------------------ | ------- | ----------- | -------- | ------- |
| `audience_research`      | 4       | 0           | 1        | 6       |
| `pain_discovery`         | 6       | 6           | 3        | 10      |
| `pain_validation`        | 2       | 2           | 2        | 4       |
| `market_research`        | 6       | 6           | 3        | 12      |
| `market_gap_analysis`    | 2       | 0           | 1        | 2       |
| `opportunity_generation` | 0       | 0           | 2        | 0       |
| `opportunity_evaluation` | 0       | 0           | 1        | 0       |
| `evidence_audit`         | 2       | 4           | 2        | 2       |
| Reserve                  | 2       | 2           | 1        | 4       |

Handlers draw on the Reserve only for the economic data call (one query unit) and one bounded follow-up per stage in `pain_discovery`, `market_research`, and `evidence_audit`. A handler never takes the last Reserve unit.

**Evidence_Registry.** Sources, Evidence_Records, and Claims are session-scoped and independent of the cache. Cache expiry or invalidation never deletes them. Link tables connect them: `claim_evidence` (stance `supports` or `contradicts`), `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, and `opportunity_competitors`. Each link carries `research_session_id` and uses composite foreign keys, so a link between rows of two sessions is rejected. Deleting a session cascades every dependent row. Other tables are `audience_profiles`, `research_limitations`, and `stage_checkpoints`.

Database invariants:

- A Claim may have `audit_status = 'verified'` only while it has a `supports` link to an Evidence_Record whose excerpt came from extracted content and whose Source is `accessible`. A deferred constraint trigger checks this at commit, so one transaction may attach evidence, mark the source accessible, and set the status in any order.
- `claims.audit_status`, `sources.accessibility_status`, and `opportunity_audits` change only inside the SQL functions that set the transaction-local flag `ph.status_write`. This guard prevents accidental writes. It is not an authorization boundary. The boundary is that no client role can execute those functions.
- New tables have RLS enabled with no policy for `anon` or `authenticated`. Only `service_role` reads and writes them, through `SECURITY INVOKER` functions. The read functions are `STABLE`.

**Migrations.** `20261205000000_evidence_opportunities_schema.sql`, `20261205000100_evidence_opportunities_invariants.sql`, `20261205000200_evidence_opportunities_functions.sql`, and `20261205000300_evidence_opportunities_store_functions.sql`. Apply them as described under Database migrations and run `pnpm check:schema` to detect drift.

**Environment variables.** The `Evidence and Opportunities` section of `.env.example` lists six required positive integers, validated by a Zod schema in `packages/contracts`: `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX`, `EVIDENCE_EXCERPT_MAX_CHARS` (at most 2000), `AGENT_TIME_MARGIN_MS`, and `RESULTS_PAGE_SIZE_MAX`. They have no defaults.

**Routes and authorization.** Eight read-only `GET` functions, all with `verify_jwt = false` in `supabase/config.toml` because anonymous visitors hold no JWT. Each handler authorizes the request itself.

| Function             | Parameters                                                                       | Returns                                                |
| -------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `research-results`   | `sessionId`                                                                      | Overview, audience, pain points with opportunity cards |
| `pain-points`        | `sessionId`                                                                      | Pain point summaries                                   |
| `pain-point-detail`  | `sessionId`, `painPointId`                                                       | Pain point with claims, evidence, competitors, gaps    |
| `market-analysis`    | `sessionId`, optional `painPointId`                                              | Competitors, gaps, market context                      |
| `opportunities`      | `sessionId`, optional `painPointId`                                              | Opportunity cards                                      |
| `opportunity-detail` | `sessionId`, `opportunityId`                                                     | All fields, persona, eight scores, claims, evidence    |
| `evidence`           | `sessionId`, one of `claimId`, `painPointId`, `opportunityId`, `limit`, `cursor` | Page of Evidence_Records                               |
| `opportunity-audit`  | `sessionId`, `opportunityId`                                                     | Audit status, confidence, findings, per-claim status   |

Order of handling: reject non-`GET` methods; parse the query with a strict Zod schema; build the Principal from a Supabase Auth token or `x-anonymous-credential` (failure gives 401); look up the session through the owner-scoped lookup; read with every query filtered by session id; validate the response; send `Cache-Control: no-store`. A missing, foreign, or unknown resource returns the same 404. The routes write nothing and never take an owner or session identifier from the body.

**Session_Status (Decision D13).** The routes return the data persisted so far for any Session_Status, including active and `failed` sessions. The response carries `sessionStatus` and a `resultsComplete` flag that is true only for `completed`. The interface decides what to show.

**Score heuristics.** The eight Opportunity_Scores are integers from 0 to 100 or null, computed in `domain/evidence/scores.ts`. They are fixed heuristics, not measurements, and every response labels them AI estimates. `competition` is the only dimension where a higher value is less favorable. `frequency` comes from the Observed_Frequency and independent source count. `competition` comes from competitor coverage. `existing_spending` and `willingness_to_pay` stay null unless a linked Claim has commercial supporting evidence. Complaints alone never imply willingness to pay.

**Running the tests.**

```bash
pnpm exec vitest run supabase/functions/research/application/agents   # agent handlers, reliability, prompt injection, secret leaks
pnpm exec vitest run supabase/functions/research/domain/evidence      # domain rules
pnpm test                                                             # everything, with mocked LLM and search responses
pnpm test:db                                                          # needs the local Supabase stack (supabase start)
```

Agent tests use deterministic fixtures and mocked LLM responses, never real Gemini or Tavily calls. `pnpm test:db` runs `supabase/tests/db/evidence-opportunities-*.test.ts`: constraints, cross-session rejection, the `verified` invariant, the status-write guard, privileges and RLS, cache survival, and store contracts. Set `DB_TESTS_REQUIRED=1` so a skipped database test fails.

**Property-based testing (Decision D14).** This spec has exactly one property test, `supabase/functions/research/testing/evidence-integrity.property.test.ts` (evidence relationship integrity). Together with `domain/job-lifecycle.property.test.ts` from Spec 04 it is one of the two property-test areas allowed by `.kiro/steering/testing.md` section 12. Every other property is a conventional Vitest test over an explicit fixture list. `fast-check` is declared only in the root `package.json`. `scripts/check-secrets.test.ts` fails if any other manifest declares a property-based testing package, and this spec adds no dependency.

**Adding a Prompt_Version.** Each agent exports its versions from `prompts.ts` (for example `PAIN_HUNTER_PROMPT_VERSIONS`, `pain-hunter.discovery@1`). System instructions are constants built from no retrieved content, user input, or configuration. To change a prompt or a generation parameter:

1. Edit the instruction text.
2. Increment the version suffix (`@1` to `@2`) in the same change, so the AI Analysis Cache key separates old and new analyses.
3. If the output shape changed, change the output schema in `schemas.ts` and its schema version together.
4. Update the agent tests and fixtures, then run the agent tests.

**Scope boundary.** Spec 05 delivers the agents, the evidence layer, the persistence functions, and the eight read routes. It contains no web interface, no save or registration action, no `generate-specification` or `export-kiro-spec` route, no new provider, and no new dependency. Those belong to Spec 06 (application). Rate limiting, quotas, and the final RLS and security review belong to Spec 07.

### Application

Spec 06 turns `apps/web` into the full Web_App: Home, Discover a Problem, the research progress experience, the results explorers, the opportunity page, the product specification, save and export actions, optional authentication, and the personal library. It is no longer a shell.

**Web_App structure.**

```text
apps/web/
├── app/                # Routes, layout, fonts, tokens.css, and the Credential_Proxy under app/api/ph/
├── components/         # Reusable presentation: shell, theme, labels, dialog, icons, source-link, view-state
├── features/           # One directory per capability: landing, discover, progress, results, pain-points,
│                       #   market, opportunities, evidence, specification, save, export, library, auth,
│                       #   research-session
├── hooks/              # Reusable React hooks
└── lib/                # Api_Client, Supabase client module, public env, theme, download, hint store
```

Page routes: `/`, `/discover`, `/library`, `/research/<sessionId>` (progress, then results), and below it `pain-points`, `market`, `opportunities`, `evidence`, and `opportunities/<opportunityId>` with `/specification`. All data requests start in the browser and go through the Credential_Proxy. No Server Action exists, and no server component or layout reads cookies, headers, or the user session.

**Running and testing.**

```bash
pnpm --filter @problem-hunter/web dev     # http://localhost:3000
pnpm exec vitest run apps/web             # component, model, proxy, and security tests (jsdom per test file)
pnpm test:e2e                             # Playwright journeys (see "End-to-end suite")
```

The web app reads only `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`, validated at load. The default suite needs no network, database, or provider credentials. The Application section of `.env.example` adds four export settings and one library setting for the Edge Functions, all required positive integers without defaults: `EXPORT_LIMIT_ANONYMOUS_PER_PERIOD`, `EXPORT_LIMIT_USER_PER_PERIOD`, `EXPORT_LIMIT_PERIOD_SECONDS`, `EXPORT_MAX_BYTES`, and `LIBRARY_PAGE_SIZE_MAX`.

**Theme tokens.** `apps/web/app/tokens.css` is the single source of design tokens. Both Themes define the same custom properties, so components never branch on the Theme.

- Color: `--color-canvas`, `--color-surface`, `--color-surface-raised`, `--color-ink`, `--color-ink-muted`, `--color-accent`, `--color-accent-soft`, `--color-accent-text`, `--color-on-accent`, `--color-border-hairline`, `--color-border-control`, `--color-kind-border`, `--color-focus`, and the four `--color-signal-*` colors.
- Elevation: `--shadow-card` and `--shadow-raised`. Light uses stacked soft shadows. Dark uses borders and a glow.
- Type: `--font-sans` (DM Sans, a variable font committed under `apps/web/app/fonts/` with its license, loaded through `next/font/local`, no network fetch), `--text-body`, `--text-label`, `--text-small`, `--text-title`, `--text-hero`, the `--weight-*` and `--tracking-*` tokens.
- Shape and motion: `--radius-pill`, `--radius-card*`, `--radius-inner*`, `--border-hairline`, `--focus-outline`, `--focus-halo`, `--ease-out-expo`, and the `--duration-*` tokens.

The Theme follows the system preference until the visitor chooses one, and the choice persists. The inline bootstrap script sets it before first paint. Motion respects `prefers-reduced-motion`. A contrast test checks both Themes. Add colors as tokens in both Themes, never as literals in a component.

**Credential handling.** The Anonymous_Credential is held only in the `ph_anon` cookie: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/ph`, no `Domain`, expiring with the server `anonymousExpiresAt`. Browser JavaScript cannot read it, and it never appears in a URL, log, or response body after creation. The Credential_Proxy (`apps/web/app/api/ph/[route]/route.ts` with helpers in `_proxy/`) sets the cookie only from a `research-create` response, attaches it server-side to upstream requests, and clears it on `AUTHENTICATION_REQUIRED` for an anonymous request, on `ANONYMOUS_ACCESS_EXPIRED` from `research-save`, and on `credential-clear`.

The proxy forwards only the names in `_proxy/allow-list.ts` (the 14 Edge routes plus `credential-clear`), only each route's listed query parameters, a fixed set of headers, and bounded bodies. Any other name returns 404 with no upstream call. Every request must be same-origin (`Sec-Fetch-Site`, with an `Origin` fallback), and every `POST` must be `application/json`. The access token of a registered user stays in the supabase-js session. The browser sends it only in the `Authorization` header to the proxy, and the proxy forwards it without storing or logging it. `research-save` is the one route that receives both the token and the cookie credential. Non-secret Ownership_Hints (session id, kind, expiry) live in `localStorage` and authorize nothing.

**Safari and the Secure cookie.** Chromium and Firefox store a `Secure` cookie on `http://localhost`. Safari does not store `Secure` cookies over plain HTTP, so anonymous research fails there. Use Chromium or Firefox for local development, or serve the app over HTTPS.

**Application routes and authorization.** Four Edge Functions, each with `verify_jwt = false` in `supabase/config.toml` and each authorizing the request itself. They build the Principal from a verified Supabase Auth token, the `x-anonymous-credential` header, or the publishable key as an anonymous Bearer, and read no identity from the body or URL. A missing, foreign, or unknown resource returns the same `404`, and an unknown or expired credential returns `401` `AUTHENTICATION_REQUIRED`. A method other than the documented one and `OPTIONS` returns `405` with `Allow`. Bodies are JSON only, bounded, and strict (unknown fields are rejected).

| Function                 | Method and input                                                    | Authorization                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `research-save`          | `POST` `{ sessionId }`                                              | Registered user only. An anonymous caller gets `401`. The anonymous credential header is accepted only as proof of ownership for the transfer. An expired credential gives `401` `ANONYMOUS_ACCESS_EXPIRED`. |
| `research-library`       | `GET` `limit`, optional `cursor`, optional `saved=true`             | Registered user only. Rows are selected by the verified user id. Returns Session_Views only.                                                                                                                 |
| `generate-specification` | `POST` `{ sessionId, opportunityId, format: "json" or "markdown" }` | Owner of the session (user or anonymous session). `409` `RESEARCH_NOT_COMPLETE` unless the session is `completed`. Only `markdown` counts as an export.                                                      |
| `export-kiro-spec`       | `POST` `{ sessionId, opportunityId }`                               | Same as `generate-specification`. Delivers a ZIP with `requirements.md`, `design.md`, and `tasks.md`. Counts as an export.                                                                                   |

Both export routes build documents only from persisted research, validate them against their schemas before delivery, and include no excerpts or extracted content. Spec 07 verifies the export limits and the export access control against these routes.

**Export limits.** Each delivered Opportunity file or Kiro archive counts once per owner, export period, session, opportunity, and kind. Repeating the same download in the same period is allowed and is not counted again. A new combination over the limit returns `429` `LIMIT_EXCEEDED` with `Retry-After`, and delivers nothing. `json` previews, failed requests, and requests that fail validation or ownership count nothing. The count is recorded after the document is built and validated and before delivery, so a failed build consumes nothing. The reference limits are 10 per period for a visitor and 50 for a registered user, over 86400 seconds, with documents up to 262144 bytes. The visitor limit applies per Anonymous_Session. Rate limiting of repeated Anonymous_Session creation belongs to Spec 07. The web app never retries a failed or denied export automatically.

**Dependency justifications.** The Dependency justifications table below lists the packages this spec uses (`@supabase/supabase-js`, `jsdom`, the Testing Library packages, and `@playwright/test`). The spec adds no UI, CSS, animation, smooth-scroll, state, data-fetching, Markdown, ZIP, date, or analytics library. Icons and illustrations are inline SVG or CSS authored in this repository.

**Theme bootstrap script hash.** The SHA-256 of the inline Theme script is recorded in the last section of this file. Spec 07 can allow the script in a Content-Security-Policy by that hash. Update the value whenever the script changes.

**End-to-end suite.** `e2e/` holds Playwright journeys that run the real Next.js production build against a fake backend (`e2e/fake-backend/`), so they need no Supabase project or provider credentials. Install the browser once with `pnpm exec playwright install chromium`, then run `pnpm test:e2e`. The journeys cover: research without registration through all eight stages to the results (`research-journey`), opportunity, specification, and both exports including a denied export (`opportunity-export-journey`), registration and save with and without email confirmation and the library (`registration-save-journey`), first paint and Theme persistence (`theme-motion-journey`), keyboard-only navigation (`keyboard-journey`), and a scan of the build output for server secrets (`build-output`). The main journeys run in both Themes. The suite records browser requests and fails if any goes to a host other than the web origin and the Supabase origin, or directly to an Edge Function. CI runs it after `pnpm check`.

**Interface voice.** Interface text is plain English, calm, precise, in the second person, and honest about uncertainty. Do not use hype words ("revolutionary", "guaranteed", "instant"), exclamation marks in an error, empty, or limit message, or humor about a failure. Every empty, error, and limit state says what happened and gives one next step. Fixed messages are authored in the web app and never built from server text or retrieved content.

| Avoid                           | Use                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| "Oops! Something exploded!"     | "The export failed on our side. Try again later."                                        |
| "Limit reached!!"               | "You have reached the export limit. Try again after 14:30."                              |
| "Instant, guaranteed results"   | "The findings come from one type of source only, so they lack independent confirmation." |
| "Nothing here."                 | "No sources were found for part of this research."                                       |
| "Auth failed: <server message>" | "Your access to this research has ended. Sign in and try again."                         |

**Authentication note.** The app assumes email confirmation is enabled on the hosted project (the secure default), while `supabase/config.toml` sets `enable_confirmations = false` for local development. Saving works in both cases. The hosted Auth settings (site URL, redirect URLs including the deployed web origin, and the confirmation setting) are confirmed in the deployment checklist in `doc/deployment.md`.

**Scope boundary.** Spec 06 delivers the web application, the four routes above, the Credential_Proxy, and the export limits. It adds no provider, no agent change, and no change to the behavior of Specs 01 to 05. Rate limiting and usage quotas beyond the export limits, the Content-Security-Policy, the final RLS and security review, and hardening tests belong to Spec 07. Opening a spec directly in Kiro is out of scope. The Vercel deployment of the web app is a manual maintainer action.

## Deployment

The web application and the backend deploy independently:

- **Vercel** hosts `apps/web`. Set the Public_Variables there.
- **Supabase** hosts the database, Auth, Edge Functions, Realtime, and Storage. Migrations and functions deploy from `supabase/`. Set Server_Secrets as Supabase secrets, never in Vercel client variables.

## Quality checks before integration

Run `pnpm check` before opening a pull request. A change must pass:

1. Type checking (`pnpm typecheck`)
2. Linting (`pnpm lint`)
3. Format verification (`pnpm format:check`)
4. Unit and contract tests (`pnpm test`)
5. Migration consistency (`pnpm test:db`, `pnpm check:schema`, `pnpm check:migrations`)
6. Hook guard and secret scan (`pnpm check:hooks`, `pnpm check:secrets`)

GitHub Actions (`.github/workflows/ci.yml`) runs `pnpm check` on pushes to `main` and on pull requests, and is the gate for edits made outside Kiro. The Kiro hook `.kiro/hooks/quality-on-save.json` runs `pnpm check:changed` after the agent saves a TypeScript file; manual editor saves do not trigger it.

Each check exits non-zero on failure and prints the failing file and rule. Add tests for new business rules, validation boundaries, and failure scenarios. The default test suite must pass without Gemini, Tavily, or any other provider credentials.

## Dependency justifications

Dependencies are pinned by `pnpm-lock.yaml`. Before adding one, check that the platform or an existing dependency does not already cover the need.

| Dependency                                       | Workspace | Why it is there                                                                                                                                |
| ------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `zod`                                            | contracts | Runtime validation and inferred types. The only runtime dependency of the contracts package; runs on Node.js and Deno.                         |
| `next`, `react`, `react-dom`                     | web       | Web application framework and UI.                                                                                                              |
| `@problem-hunter/contracts`                      | web       | Workspace dependency (`workspace:*`) so the web app uses the same schemas as the backend.                                                      |
| `typescript`                                     | root      | Strict type checking for all workspaces.                                                                                                       |
| `eslint`, `@eslint/js`, `typescript-eslint`      | root      | One shared lint configuration; `typescript-eslint` enforces no explicit `any` and no unused variables.                                         |
| `prettier`                                       | root      | One shared formatter. Kept separate from ESLint to avoid overlapping rules.                                                                    |
| `vitest`                                         | root      | Single Node.js test runner for unit, contract, web, and database tests.                                                                        |
| `pg`, `@types/pg`                                | root      | Used by the database tests and the schema drift check to connect to local Postgres. No ORM is used.                                            |
| `@types/node`                                    | root, web | Node.js types for the repository scripts and the web app.                                                                                      |
| `@types/react`, `@types/react-dom`               | web       | React type definitions.                                                                                                                        |
| `@supabase/supabase-js`                          | web       | Official Supabase client for the browser: Auth, calling Edge Functions, and Realtime progress updates. No other data-fetching library is used. |
| `jsdom`                                          | web       | DOM environment for Vitest component tests of the web app.                                                                                     |
| `@testing-library/react`, `@testing-library/dom` | web       | Render components and query them by role and text in component tests; `@testing-library/dom` is its required peer.                             |
| `@playwright/test`                               | root      | End-to-end tests of the critical user journeys (see `.kiro/steering/testing.md`).                                                              |

No UI, CSS, animation, smooth-scroll, state, data-fetching, Markdown, ZIP, date, or analytics library is included.

No property-based testing dependency is included. It is added only when the first property test is written (see `.kiro/steering/testing.md`). Do not add Redis, Nx, Bazel, Turborepo, or other tools listed as restrictions in `.kiro/steering/tech-stack.md`.

## Foundation scope boundary

Foundation (Spec 01) delivers only the technical base: the monorepo, the Next.js web application setup (the full Web_App is described under Application), the contracts package, the Supabase structure, the complete initial schema with RLS enabled and deny-by-default, the Health Edge Function, the toolchain, and this documentation.

It deliberately leaves out, for later specs:

- The research engine and agent logic.
- Provider adapters (Gemini, Tavily, public-data APIs).
- Cache logic and cache administration endpoints.
- Authorization policies (owner-based RLS policies). Until they exist, `anon` and `authenticated` roles are denied on every table.

See the roadmap in [`.kiro/steering/spec-roadmap.md`](.kiro/steering/spec-roadmap.md).

## License

This project is licensed as stated in [`LICENSE`](LICENSE).

## Theme bootstrap script hash

The web app renders an inline script in `<head>` that sets the Theme before first paint (`apps/web/components/theme/theme-bootstrap-script.ts`). Its SHA-256 is recorded here so that any change to the script is deliberate and reviewed. When you edit the script, update this value; `apps/web/theme-bootstrap-hash.test.ts` fails otherwise.

```text
THEME_BOOTSTRAP_SCRIPT_SHA256=sha256-GWEa0fw3az8zx9QkYC0jBCW9FDUvoPnAxMtSt76Ings=
```
