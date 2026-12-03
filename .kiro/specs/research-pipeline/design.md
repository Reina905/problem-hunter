# Design Document

## Overview

Research Pipeline (Spec 04) is the execution infrastructure that turns a Research_Session's eight stages into controlled, recoverable, idempotent jobs. It adds, inside the existing Research_Core at `supabase/functions/research/`:

- A pure Job_Lifecycle (`domain/job-lifecycle.ts`), the first area in this codebase to use property-based testing (`fast-check`, Decision D17), reserved for job state transition invariants only.
- The `QueueStageScheduler`, the first implementation of the Spec 02 `StageScheduler` Port, backed by one pgmq queue (`research_stages`) and one atomic database function per operation.
- The Stage_Runner: re-reads the stored session status before running a handler, performs the `pending` → `audience_research` first-stage entry, and advances the session only after the stage result is persisted.
- The Stage_Worker (`research-worker` Edge Function): bounded batches, leases, a worker-invocation abort budget, retries with backoff, failure classification, and the Recovery_Sweep.
- The `StageHandler` Port and a `HandlerRegistry`; this spec ships only test handlers (Decision D28/D29 — Spec 05 registers the four real agents).
- The cache layer: `CacheProvider`, `SupabaseCacheProvider`, the Cache_Manager (dedup locks, TTL by category, metrics, fail-safe behavior), and three Facades that wrap the Spec 03 Provider_Ports.
- URL canonicalization, the session-scoped Shared Research Pool (`sources`), and the Budget_Enforcer for the `standard` Scope_Limits.
- Progress data (`ProgressViewSchema`) published through a private, RLS-authorized Supabase Realtime channel for registered owners, with `research-status` polling as the complete mechanism for anonymous visitors (Decision D23).
- Five Edge Function routes: `research-create`, `research-status`, `research-worker`, `cache-stats`, `cache-invalidate`.
- Supabase repositories for the Spec 02 Ports (proven against the existing Port_Contract_Suites), six migration files, a `PipelineEnvSchema`, and the project's first `fast-check` property tests.

It adds **no** Redis, no second queue technology, no additional worker host, and no new workspace package. `@supabase/supabase-js` becomes a dependency of `infra/` only (Requirement 1.7); `fast-check` becomes a root dev dependency used only by the Job_Lifecycle property tests (Requirement 1.8, Decision D17).

Design goals, in priority order, mirroring `research-core/design.md` and `provider-integration/design.md`:

1. **Correct under concurrency and failure.** Every operation two callers, two retries, or a crash can race for is one atomic database statement or function. Stale, duplicated, and out-of-order message delivery are modeled as first-class inputs, not edge cases.
2. **Secure by construction.** `research-worker`, `cache-stats`, and `cache-invalidate` trust only a constant-time-compared Internal_Secret; `research-create`/`research-status` trust only verified Supabase Auth tokens or a hashed Anonymous_Credential. No route derives identity or configuration from a Stage_Message.
3. **Portable where Spec 02/03 already are.** `domain/` and `application/` add no Supabase, pgmq, or Node import; they still pass `deno check`. `infra/` is the only layer that imports `@supabase/supabase-js`.
4. **Minimal.** Every new table column, function, and route is named directly by a requirement. No speculative abstraction beyond what Spec 05's agents are already documented (by Spec 02/03) to need.

### Verified platform facts

These facts were confirmed against current Supabase/PostgreSQL documentation during design (not assumed), because the requirements depend on their exact behavior:

| Fact | Source | Design consequence |
| --- | --- | --- |
| `pgmq.send(queue, msg, delay)` returns the message id; `pgmq.read(queue, vt, qty)` hides a message for `vt` seconds and increments `read_ct`; `pgmq.set_vt(queue, msg_id, vt_offset)` moves the visibility timeout; `pgmq.archive(queue, msg_id)` moves a message to the archive table; there is no built-in dead-letter queue or attempt limit. | `supabase.com/docs/guides/queues/pgmq` | The Stage_Worker's own `research_jobs.attempts`/`max_attempts` is the only retry bound (confirms Decision D2's reasoning); `requestStage` uses `pgmq.send`; the retry path uses `pgmq.set_vt`, never a second `pgmq.send`. |
| `pgmq`'s own schema and the `pgmq_public` PostgREST wrapper exist so **client-side** consumers can reach a queue; granting `pgmq_public` to `anon`/`authenticated` is an opt-in step a project must take. | `supabase.com/docs/guides/queues/quickstart` | The Research_Pipeline never enables `pgmq_public` and never adds `pgmq` to `api.schemas`. All queue access goes through `SECURITY DEFINER` functions in `public`, schema-qualifying `pgmq.*` calls directly — this satisfies Requirement 22.4 without any PostgREST exposure decision. |
| Edge Function wall-clock limit: 150 s (free plan), 400 s (paid plans); CPU time 2 s per request; `EdgeRuntime.waitUntil` extends only background work within the same invocation lifetime, not past the wall-clock cap. | `supabase.com/docs/guides/functions/limits`, `.../background-tasks` | `PIPELINE_WORKER_BUDGET_MS` (Decision D26, reference 100000 ms) must stay below 150000 ms so the design works unmodified on the free plan; the Stage_Worker never relies on `waitUntil` to run past its own abort signal. |
| `pg_net.http_post(url, body, params, headers, timeout_milliseconds)` is `SECURITY DEFINER`; requests queue in `net.http_request_queue`, readable by any login-capable role until sent; responses live 6 hours in `net._http_response`. | `supabase.com/docs/database/extensions/pg_net` | Matches Decision D22's note that Vault-stored secrets have a documented, bounded exposure window inside `pg_net`'s own queue table — recorded as a residual risk operators accept, not something this design can remove. |
| `pg_cron` accepts a `'N seconds'` schedule string (1–59) for sub-minute jobs, in addition to standard cron syntax. | `supabase.com/docs/guides/cron/quickstart`, `supabase.com/modules/cron` | Confirms Decision D5/D24's 5-second reference cadence is directly expressible as `cron.schedule('invoke-research-worker', '5 seconds', ...)`, with no auxiliary looping needed. |
| `realtime.messages` already has Row Level Security **enabled** by the platform; running `ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY` fails with `must be owner of table messages` and aborts the whole migration transaction. `realtime.send(payload, event, topic, private)` inserts into `realtime.messages`; a private (`true`, default) message reaches only clients on a channel opened with `{ private: true }` whose RLS `select` policy passes. | `supabase.com/docs/guides/realtime/authorization`, `.../broadcast` | The migration that adds the Requirement 19.10/19.15 policy defines **only** the `CREATE POLICY` statement — it must never emit `ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY` (Interpretation INT-9 below). |
| `fast-check@4.11.0` runs correctly under `vitest@5.1.2` (verified locally: 100-run property passes, a failing property's thrown error includes the reproducing `seed:`) and under `deno run` via the `npm:fast-check@4.11.0` specifier (verified locally: identical 100-run property passes under Deno 2.9). `fast-check`'s only runtime dependency is `pure-rand`. | Local verification against the pinned toolchain | Confirms Decision D17 is implementable exactly as written: one root dev dependency, no Vitest-version conflict, and the Job_Lifecycle property tests can be collected by the existing Deno-portability convention if ever written as `Deno.test` (this spec keeps them as ordinary `*.test.ts` Vitest files, consistent with every other Research_Core test, so no new Deno test file is introduced). |
| `INSERT ... ON CONFLICT (col) DO UPDATE ... WHERE condition` updates (and returns via `RETURNING`) a conflicting row **only when `condition` is true for that row**; when `condition` is false the statement performs no write and `RETURNING` yields zero rows for it. `UPDATE ... WHERE id = $1 AND <state-guard>` is atomic per row under the default `READ COMMITTED` isolation: a second concurrent `UPDATE` targeting the same row blocks until the first commits, then re-evaluates its own `WHERE` against the now-committed row. | PostgreSQL 17 `INSERT`/`SELECT` reference | This is the exact mechanism behind `acquire_cache_lock` (Requirement 16.1) and every `claim_stage_job`/`complete_stage_job`/`fail_stage_job` function: a conditional `UPDATE`/`INSERT ... ON CONFLICT` by primary key or unique key needs no explicit `SELECT ... FOR UPDATE` or advisory lock to be race-free. |

### Resolved decisions (from `requirements.md`)

Decisions D1–D29 are already final (no Open Questions remain). The table below records only the handful of implementation choices those decisions leave open, each with its own rationale, so a later reader finds every genuinely new call in one place.

| Id | Topic | Resolution | Rationale |
| --- | --- | --- | --- |
| ID1 | Where pgmq lives. | `pgmq` extension installed in the `extensions` schema (not `public`, matching the Provider_Integration precedent of keeping extensions out of `public`); every pipeline database function schema-qualifies `pgmq.*` and is itself defined in `public`. No schema is added to `api.schemas` in `supabase/config.toml`. | Keeps `pgmq`'s tables and functions unreachable through the Data API by construction (Requirement 22.4) without relying on a grant that could later be loosened. |
| ID2 | How the worker reads and claims in two steps (Requirement 7.1 then 7.2) without a gap an unrelated crash could exploit. | `read_stage_messages` (thin `pgmq.read` wrapper) and `claim_stage_job` (the atomic job claim) are two separate `SECURITY DEFINER` functions, called back-to-back by the Stage_Worker for each message read. If the worker crashes between them, the message's own pgmq visibility timeout (set by `read_stage_messages` to `STAGE_LEASE_SECONDS`) redelivers it; the next reader's `claim_stage_job` call finds the job still `queued` (never claimed) and claims it normally. No job or message is lost; Requirement 7.3/7.4's archiving rules cover every other case the second reader can observe. | Keeps each database function single-purpose and independently contract-testable, while the redelivery-on-crash property falls out of pgmq's own visibility timeout rather than needing a third function. |
| ID3 | Whether `request_stage`'s `max_attempts` is a column default or a parameter. | `request_stage(session_id, stage, schema_version, max_attempts)` takes `max_attempts` as a parameter, supplied by the composition root from the validated `STAGE_MAX_ATTEMPTS` setting on every call. The `research_jobs.max_attempts` column has no default. | `ScopeLimitsProvider`'s existing convention (Research Core) is that limits come from validated settings, never a schema default a future migration could silently change the meaning of. |
| ID4 | Vault secret creation and the `pg_cron` schedule are not expressible as ordinary, idempotent, value-free migration SQL (`vault.create_secret` takes the literal secret value as an argument). | The migration that defines the worker's `cron.schedule(...)` call is written to reference its two Vault secrets **by name only** (`pipeline_worker_secret`, `project_url`) and is wrapped in a guard that raises a `NOTICE` and skips scheduling when either named secret does not yet exist, rather than failing the migration. Creating the two secrets with real values is a one-time, per-environment operational step documented in `CONTRIBUTING.md`, run directly against the target project (never committed). | `security.md` §6 forbids committing a secret value; `architecture.md` requires migrations to be the source of truth for schema, not for secret material. This matches Requirement 3.14's own "WHERE the database provides `pg_cron`, `pg_net`, and Vault" conditional phrasing. |
| ID5 | Budget_Enforcer counter selection without dynamic SQL (which `coding-standards.md` §12 forbids building from input). | `reserve_budget` takes a `p_counter` argument restricted by a `CHECK`-equivalent `CASE` branch to the three literal values `'query'`, `'extraction'`, `'analysis'`; each branch is a separate, statically-written `UPDATE research_progress SET <fixed column> = <fixed column> + 1 ... WHERE <fixed column> < p_limit`. | Avoids `EXECUTE format(...)` entirely while still sharing one function signature across the three counters. |
| ID6 | `cache_get`/`cache_set` per `Cache_Kind`, given the three cache tables have different columns. | Three function pairs (`cache_get_search`/`cache_set_search`, `cache_get_extraction`/`cache_set_extraction`, `cache_get_analysis`/`cache_set_analysis`), each operating on its own table, sharing the same eviction and hit-count logic shape. The `CacheProvider` Port exposes one `get`/`set` pair parameterized by `Cache_Kind`; the Supabase implementation dispatches to the matching function pair internally. | Keeps every SQL statement static (no dynamic table name) while the Port stays `Cache_Kind`-generic, matching Requirement 15.1's single-Port requirement. |

### Interpretations of the requirements

Smaller tensions resolved without a user question, in the style of the two prior designs. Each keeps every requirement satisfied; none changes `requirements.md`.

| Id | Topic | Reading | Reason |
| --- | --- | --- | --- |
| INT-1 | Requirement 1.1 places "the Stage_Runner" in `application/`, but the Stage_Runner must call `AdvanceResearchSession`/`FailResearchSession` (Spec 02 use cases, already in `application/use-cases/`) and resolve a `StageHandler` from the `HandlerRegistry`. | The Stage_Runner is a new use-case-shaped factory, `application/use-cases/run-stage-job.ts`, taking the existing Spec 02 use case factories as part of its dependencies — exactly like any other `application/` module depending on another. It is not itself a Spec 02 Engine_Entry_Point and is never called with a `Principal` from outside; it always acts as the System_Principal internally. | Keeps the dependency direction inside `application/` (nothing new points into `infra/` or `testing/`) and reuses the Spec 02 use cases verbatim rather than re-implementing their authorization and conditional-update logic. |
| INT-2 | Requirement 9.2 says the `StageContext` carries "no owner identifier, credential, or Principal", but the Stage_Runner itself must know the session's `Owner` to resolve `Research_Configuration` and to decide whether to publish a Progress_Event to a private channel. | The Stage_Runner reads the full `ResearchSession` (including `Owner`) for its own orchestration use, but constructs the `StageContext` it hands to a `StageHandler` from only the fields Requirement 9.2 lists, explicitly omitting `owner`. `Owner` never crosses the `StageContext` boundary. | Satisfies the letter of 9.2 (which constrains the `StageContext` shape, not everything the Stage_Runner itself may read) while still letting the Stage_Runner do its job. |
| INT-3 | Requirement 6.2's `ON CONFLICT (research_session_id, stage) DO NOTHING` needs a matching `UNIQUE` constraint; the Initial_Schema already has `research_jobs_session_stage_unique UNIQUE (research_session_id, stage)` (Foundation spec). | This spec's migration reuses that existing constraint as the `ON CONFLICT` target; no new unique constraint is added for this purpose. | Avoids a redundant constraint; the Initial_Schema's naming already matches what `request_stage` needs. |
| INT-4 | Requirement 5.2 lists "`running` to `running` through a lease takeover" as a transition, which is unusual (same state on both sides). | Modeled as a distinct `JobEvent` (`lease_takeover`) from `claim` (used only for `queued` → `running`), both producing the `running` state, so the Job_Lifecycle's transition table has two *events* that can produce `running`, not one event valid from two states. The exhaustive 25-pair test of Requirement 5.9 checks state pairs; the property tests of 5.8 additionally cover both events. | `requirements.md`'s own phrasing ("through a lease takeover") already implies a distinct event, not an ordinary `(from, to)` pair; modeling it as its own `JobEvent` keeps `canTransition(from, to)` meaningful as a pair-level check while the richer per-event rules (attempt increment, lease-expiry precondition) live in `applyJobEvent`. |
| INT-5 | Requirement 9.1 says a `StageHandler` "resolves with `completed` only after every output of the stage is persisted" — a property the Stage_Runner cannot verify by inspecting the resolved value. | Treated as a documented contractual obligation on every `StageHandler` implementation (enforced by code review and the Spec 05 agents' own tests), not a runtime check the Stage_Runner performs. The Stage_Runner's own obligation (Requirement 8.6) is to call `AdvanceResearchSession` only after the Research_Job itself is marked `completed`, which **is** mechanically checkable and is what the design verifies. | Matches `architecture.md`'s precedent of trusting a Port's documented contract (e.g., `ResearchSessionRepository.conditionalUpdateStatus`'s atomicity) rather than re-verifying it from outside. |
| INT-6 | Requirement 11.1 bounds the Recovery_Sweep "to a fixed maximum number of rows per category" without naming the number. | `RECOVERY_SWEEP_BATCH_SIZE`, reference value 50, added to the Pipeline_Env_Schema as an additional operational setting beyond Decision D5's table (it governs an internal loop bound, not a protocol value any other component depends on, so it does not conflict with any decision's fixed variable list). | A hardcoded literal would violate `coding-standards.md`'s "no fallback value in code" convention already established for `ScopeLimitsProvider`; an env-configured bound keeps the Recovery_Sweep tunable without a code change. |
| INT-7 | Requirement 15.11 says "the Cache_Manager SHALL hold no lock across a database transaction that waits on a provider response", but `acquire_cache_lock`/`release_cache_lock` are each their own database statement. | The Cache_Manager never wraps a lock acquisition and a provider call in one client-side transaction (no `BEGIN`/`COMMIT` spans both); `acquire_cache_lock` commits immediately, the provider call happens entirely outside any open transaction, and `release_cache_lock` is its own later statement. | This is the natural shape once lock acquisition and release are two independent `rpc` calls rather than a single wrapping transaction; the interpretation makes explicit that this spec never introduces a longer-lived transaction to "hold" the lock. |
| INT-8 | Requirement 17.4 names the `Economic_Data_Facade`'s cache category as `official documentation`'s 30-day TTL (Decision D27) but Requirement 15.2's Search Cache key already includes a `Source_Type` field, and `official_statistics` is excluded from the searchable `Source_Type` enum (Spec 03 Decision/Interpretation). | The Economic_Data_Facade's cache key omits the `sourceType` component of the general Search Cache key formula (Requirement 15.2) and instead fixes it structurally by storing under the `world_bank` provider name only, with its own key material (indicator code, sorted codes, year range, provider configuration version) exactly as Decision D19 specifies. The `search_cache.source_type` column (new, see Data Models) is set to `NULL` for `world_bank` rows, distinguishing them from genuine searchable-source-type rows without changing the cache key formula's applicability to the category that does use it. | Keeps one `search_cache` table serving two call shapes (Tavily search results and World Bank indicators) without forcing World Bank rows through a key field that does not apply to them. |
| INT-9 | The verified platform fact that `realtime.messages` already has RLS enabled (see table above) appears to conflict with Requirement 3.15's informal phrasing ("THE migrations SHALL create the Row Level Security policy ... on `realtime.messages`"), which could be misread as requiring an `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` statement. | The migration emits only `CREATE POLICY`. A code comment directly above the statement records the verified fact and warns against ever adding the `ALTER TABLE` line, and the database test for Requirement 23.16 asserts `pg_class.relrowsecurity` is `true` for `realtime.messages` *without the migration ever having set it* (i.e., it asserts the platform's own default, not a change this migration makes). | Requirement 3.15 is satisfied exactly ("create the ... policy") without the literal `ALTER TABLE` reading, which would otherwise abort the migration transaction per the verified platform fact. |
| INT-10 | Requirement 9.5's test handlers (no-op, failing, slow, partial-persistence, continuation) need somewhere to "partially persist" without a real evidence table (Spec 05 territory). | The partial-persistence test handler writes a single marker row to a dedicated, pipeline-owned `testing/`-only in-memory structure (not a database table) exposed through the same `StageServices.researchPool` the real agents will use — concretely, it adds one `Pool_Source` via the Research_Pool before throwing, so the test can assert that source survives the failed attempt. No schema object is added solely for test handlers. | Keeps `testing/` test handlers exercising the same Stage_Services real handlers will use, rather than a parallel fixture mechanism, and adds no schema surface Spec 05 would have to account for. |


## Architecture

### Layout

```text
supabase/functions/research/                  # existing Research_Core (Spec 02/03), extended
├── mod.ts                                     # +pipeline exports; still no testing/ export
├── deno.json                                  # unchanged (no new import map entry: pgmq/Supabase
│                                               #  access lives only in infra/, which Deno never
│                                               #  type-checks beyond mod.ts's own import graph)
├── domain/
│   ├── job-lifecycle.ts                       # JobState, JobEvent, applyJobEvent (pure)
│   └── url-canonicalizer.ts                   # canonicalizeUrl (pure)
├── application/
│   ├── ports/
│   │   ├── job-repository.ts                  # JobRepository Port
│   │   ├── cache-provider.ts                  # CacheProvider Port
│   │   ├── research-pool.ts                   # ResearchPool Port
│   │   ├── progress-reporter.ts               # ProgressReporter Port
│   │   ├── stage-queue-gateway.ts             # StageQueueGateway Port (pgmq read/archive, worker-side)
│   │   └── stage-handler.ts                   # StageHandler Port, StageContext, StageServices, StageOutcome
│   ├── cache/
│   │   ├── cache-key.ts                       # buildSearchCacheKey/buildExtractionCacheKey/buildAnalysisCacheKey
│   │   ├── cache-category.ts                  # CACHE_CATEGORIES, defaultCategoryFor
│   │   └── cache-manager.ts                   # makeCacheManager (dedup, TTL, CACHE_ENABLED/REFRESH, metrics)
│   ├── facades/
│   │   ├── search-facade.ts                   # makeSearchFacade
│   │   ├── extraction-facade.ts                # makeExtractionFacade
│   │   ├── analysis-facade.ts                  # makeAnalysisFacade
│   │   └── economic-data-facade.ts             # makeEconomicDataFacade
│   ├── budget-enforcer.ts                      # makeBudgetEnforcer, BudgetExceededError
│   ├── concurrency-limiter.ts                  # makeConcurrencyLimiter
│   ├── handler-registry.ts                     # makeHandlerRegistry
│   ├── pipeline-settings.ts                    # PipelineSettings type, toPipelineSettings(env)
│   └── use-cases/
│       ├── run-stage-job.ts                    # Stage_Runner: makeRunStageJob
│       └── run-recovery-sweep.ts               # makeRunRecoverySweep
├── infra/
│   ├── supabase-client.ts                      # makeServiceRoleClient(url, key) — the only @supabase/supabase-js import site
│   ├── supabase-research-session-repository.ts # Spec 02 Port, Supabase-backed
│   ├── supabase-anonymous-session-repository.ts # Spec 02 Port, Supabase-backed
│   ├── supabase-job-repository.ts
│   ├── queue-stage-scheduler.ts                 # QueueStageScheduler (StageScheduler Port impl)
│   ├── supabase-stage-queue-gateway.ts          # worker-side pgmq read/archive wrapper
│   ├── supabase-cache-provider.ts               # CacheProvider Port impl
│   ├── supabase-research-pool.ts                # ResearchPool Port impl
│   ├── supabase-progress-reporter.ts            # ProgressReporter Port impl (realtime.send via rpc)
│   └── pipeline-composition.ts                  # makePipelineComposition(env, httpClient) — wires everything
└── testing/
    ├── in-memory-job-repository.ts
    ├── in-memory-cache-provider.ts
    ├── in-memory-research-pool.ts
    ├── in-memory-progress-reporter.ts
    ├── in-memory-stage-queue-gateway.ts
    ├── test-stage-handlers.ts                   # no-op, failing, slow, partial-persistence, continuation
    ├── arbitraries/
    │   └── job-state.arbitrary.ts               # fast-check arbitraries for JobSnapshot/JobEvent
    └── contracts/
        ├── job-repository.contract.ts
        ├── cache-provider.contract.ts
        ├── research-pool.contract.ts
        ├── progress-reporter.contract.ts
        └── stage-queue-gateway.contract.ts

supabase/functions/
├── research-create/{index.ts, index.test.ts, deno.json}
├── research-status/{index.ts, index.test.ts, deno.json}
├── research-worker/{index.ts, index.test.ts, deno.json}
├── cache-stats/{index.ts, index.test.ts, deno.json}
└── cache-invalidate/{index.ts, index.test.ts, deno.json}

packages/contracts/src/
├── pipeline-env.ts        # PipelineEnvSchema, parsePipelineEnv
├── progress-view.ts        # ProgressViewSchema
└── index.ts                 # +exports

supabase/migrations/
├── 20250115000000_research_pipeline_core.sql
├── 20250115000100_research_pipeline_queue.sql
├── 20250115000200_research_pipeline_cache_functions.sql
├── 20250115000300_research_pipeline_budget_pool.sql
├── 20250115000400_research_pipeline_progress_realtime.sql
└── 20250115000500_research_pipeline_worker_schedule.sql

supabase/tests/db/
├── research-pipeline-constraints.test.ts
├── research-pipeline-concurrency.test.ts
├── research-pipeline-privileges.test.ts
├── research-pipeline-cache-evidence.test.ts        # extends the existing evidence-survival property
└── research-pipeline-realtime-rls.test.ts
```

No file is added to `domain/` beyond the two pure modules above; nothing in `domain/` or `application/` imports `@supabase/supabase-js`, `pgmq`, `node:*`, or `Deno` (Requirement 1.2), extending the same `architecture-test.test.ts` scan Spec 02/03 already run (see "Architecture_Test additions" below). `*.test.ts` files sit beside their implementation, per convention.

### Layering

```mermaid
graph LR
    subgraph research_core["supabase/functions/research/"]
        domain["domain/ (+job-lifecycle, +url-canonicalizer)"]
        application["application/ (+ports, cache/, facades/, budget-enforcer,\nconcurrency-limiter, handler-registry, use-cases/run-stage-job,\nuse-cases/run-recovery-sweep)"]
        infra["infra/ (+Supabase repos, QueueStageScheduler,\nSupabaseCacheProvider, SupabaseResearchPool,\nSupabaseProgressReporter, pipeline-composition)"]
        testing["testing/ (+doubles, test Stage_Handlers,\nfast-check arbitraries, contract suites)"]
    end
    routes["research-create/ research-status/ research-worker/\ncache-stats/ cache-invalidate/ (thin entry points)"]
    contracts["packages/contracts (+pipeline-env, +progress-view)"]
    provider_integration["Spec 03 Provider_Ports (LLMProvider, SearchProvider,\nExtractionProvider, EconomicDataProvider, ProviderError)"]
    application --> domain
    application --> provider_integration
    infra --> application
    testing --> application
    routes --> application
    routes --> infra
    domain --> contracts
    application --> contracts
```

This extends, unchanged, the layering `architecture-test.test.ts` already enforces: `domain`/`application` import nothing from `infra`/`testing`, no circular imports, explicit `.ts` extensions. Three additions to that scan, parallel to Provider Integration's own additions (Requirement 1.9, 9.4):

- No `domain/` or `application/` file contains the literal `@supabase/supabase-js`, `pgmq`, or a `Deno.` reference (extends Provider Integration's `scanProviderCoupling` pattern with pipeline-specific forbidden tokens).
- No `StageContext`/`StageServices` type alias in `application/ports/stage-handler.ts` structurally includes a `SupabaseClient`-shaped member or a `ResearchSessionRepository`/`JobRepository` Port directly (Requirement 1.4) — checked by a focused unit test on the type's declared members, since a general import scan cannot see through a type alias.
- `mod.ts` exports nothing from `testing/` (existing check, extended to the new test doubles and arbitraries automatically since it scans every specifier).

### Request-stage flow: atomic enqueue, idempotent on retry

```mermaid
sequenceDiagram
    participant UC as AdvanceResearchSession / CreateResearchSession (Spec 02, unchanged)
    participant QSS as QueueStageScheduler (infra)
    participant DB as request_stage() (SECURITY DEFINER)
    UC->>QSS: requestStage(sessionId, stage)
    QSS->>DB: rpc("request_stage", {session_id, stage, schema_version, max_attempts})
    DB->>DB: INSERT research_jobs(...) ON CONFLICT (research_session_id, stage) DO NOTHING RETURNING id
    alt row inserted (first request)
        DB->>DB: pgmq.send('research_stages', {sessionId, stage, schemaVersion})  -- same transaction
        DB->>DB: UPDATE research_jobs SET message_id = <msg_id> WHERE id = <job_id>
        DB-->>QSS: {applied: true, jobId, messageId}
    else row already existed (duplicate request, Requirement 6.3)
        DB-->>QSS: {applied: false, jobId: <existing>, messageId: null}
    end
    QSS-->>UC: {ok: true}
```

Everything inside `request_stage()` runs as one PL/pgSQL function invocation, hence one transaction: the `INSERT ... ON CONFLICT DO NOTHING`, the conditional `pgmq.send`, and the `message_id` write either all commit or all roll back together, which is what makes Requirement 6.4 ("concurrent `requestStage` calls... create exactly one Research_Job and publish exactly one Stage_Message") hold under `Promise.all`-driven concurrency: the second caller's `INSERT` blocks behind the first's uncommitted row, then sees the conflict once the first commits, and inserts nothing.

### Worker invocation: recovery, bounded claim, bounded execution

```mermaid
sequenceDiagram
    participant Cron as pg_cron + pg_net (every STAGE_LEASE_SECONDS/n, reference 5s)
    participant Worker as research-worker (Edge Function)
    participant Sweep as run-recovery-sweep (application)
    participant Runner as run-stage-job (Stage_Runner)
    participant DB as Postgres (research_jobs, research_sessions, pgmq)
    Cron->>Worker: POST (x-worker-secret)
    Worker->>Worker: constant-time secret compare (Requirement 21.1)
    Worker->>Sweep: runRecoverySweep(systemPrincipal)
    Sweep->>DB: repair expired leases, stranded completions, missing stage requests, stalled sessions, orphaned jobs of terminal sessions (bounded by RECOVERY_SWEEP_BATCH_SIZE per category)
    Worker->>DB: read_stage_messages(WORKER_BATCH_SIZE, STAGE_LEASE_SECONDS)  -- pgmq.read wrapper
    DB-->>Worker: up to WORKER_BATCH_SIZE Stage_Messages
    loop for each message, up to WORKER_BATCH_SIZE concurrently
        Worker->>Worker: validate against Stage_Message schema; unrecognized schemaVersion -> archive, skip
        Worker->>DB: claim_stage_job(sessionId, stage, leaseOwner, STAGE_LEASE_SECONDS, maxAttempts)
        alt not applied (already running under a valid lease, or Terminal_Job_State)
            Worker->>DB: archive_stage_message(msgId)  -- only when Terminal_Job_State (Requirement 7.4)
            Note over Worker: otherwise leave the message; the Visibility_Timeout governs redelivery (7.3)
        else applied
            Worker->>Runner: runStageJob(jobId, sessionId, stage, attempt, abortSignal[PIPELINE_WORKER_BUDGET_MS])
            Runner->>DB: re-read Research_Session; pending->audience_research first-entry advance if needed
            Runner->>Runner: resolve StageHandler, execute with StageContext
            alt handler resolves "completed"
                Runner->>DB: complete_stage_job(jobId, leaseOwner)
                Runner->>DB: AdvanceResearchSession(sessionId, stage, system)  -- requests next stage itself
                Worker->>DB: archive_stage_message(msgId)
            else handler resolves "continue"
                Runner->>DB: requeue_stage_job(jobId, messageId, vtOffset=0, leaseOwner)  -- Decision D26, no AdvanceResearchSession
            else handler throws / aborts / Retry_Policy says retry
                Runner->>DB: requeue_stage_job(jobId, messageId, vtOffset=backoff, leaseOwner)
            else handler throws / Retry_Policy says no retry / attempts exhausted
                Runner->>DB: fail_stage_job(jobId, failureCode, leaseOwner)
                Runner->>DB: FailResearchSession(sessionId, failureCode, system)
                Worker->>DB: archive_stage_message(msgId)
            end
        end
    end
    Worker-->>Cron: 200 {read, executed, retried, failed, skipped}  -- counts only (Requirement 7.9)
```

### First-stage entry and the completion non-atomic gap (Decisions D6, D7)

`AdvanceResearchSession`'s own `conditionalUpdateStatus` call (Spec 02, unchanged) and `complete_stage_job`/`fail_stage_job` are necessarily two separate database round trips from the Stage_Runner's point of view — Requirement 8.6 requires the job marked `completed` strictly *before* the session is advanced, so they cannot be merged into one statement without losing that ordering guarantee. The gap between them is exactly what the Recovery_Sweep's `AdvanceResearchSession` re-call (Requirement 11.4) repairs: if the worker is killed after `complete_stage_job` commits but before `AdvanceResearchSession` runs, the Research_Job is `completed` while the Research_Session is still at that job's stage; the next sweep finds that mismatch and calls `AdvanceResearchSession` again, which is itself idempotent (`already_advanced` is a defined, harmless outcome, Requirement 8.11).


## Components and Interfaces

### Contracts_Package additions

```ts
// packages/contracts/src/pipeline-env.ts
const positiveSafeInt = /* same shape as ResearchCoreEnvSchema's helper, duplicated per package boundary
                            (packages/contracts has no internal-only submodule to share it from without
                            widening env.ts's public surface; both copies are tested for equal behavior) */;
const secretAtLeast32Chars = z.string().min(32);

export const PipelineEnvSchema = z.object({
  // Job and worker (Decision D5, D26; INT-6)
  STAGE_LEASE_SECONDS: positiveSafeInt,
  PIPELINE_WORKER_BUDGET_MS: positiveSafeInt,
  STAGE_MAX_ATTEMPTS: positiveSafeInt,
  STAGE_RETRY_BASE_DELAY_SECONDS: positiveSafeInt,
  STAGE_RETRY_MAX_DELAY_SECONDS: positiveSafeInt,
  WORKER_BATCH_SIZE: positiveSafeInt,
  SESSION_STALL_TIMEOUT_SECONDS: positiveSafeInt,
  RECOVERY_SWEEP_BATCH_SIZE: positiveSafeInt,
  // Cache categories (Decision D10)
  CACHE_TTL_SEARCH_PROBLEMS: positiveSafeInt,
  CACHE_TTL_SEARCH_GENERAL: positiveSafeInt,
  CACHE_TTL_SEARCH_COMPETITORS: positiveSafeInt,
  CACHE_TTL_SEARCH_PRICING: positiveSafeInt,
  CACHE_TTL_SEARCH_TIME_SENSITIVE: positiveSafeInt,
  CACHE_TTL_EXTRACTION_COMMUNITY: positiveSafeInt,
  CACHE_TTL_EXTRACTION_ARTICLE: positiveSafeInt,
  CACHE_TTL_EXTRACTION_DOCUMENTATION: positiveSafeInt,
  CACHE_TTL_EXTRACTION_PRICING: positiveSafeInt,
  // Locks (Decision D12)
  CACHE_LOCK_TTL_SECONDS: positiveSafeInt,
  CACHE_LOCK_WAIT_TIMEOUT_MS: positiveSafeInt,
  CACHE_LOCK_POLL_INTERVAL_MS: positiveSafeInt,
  // Progress (Decision D23)
  PROGRESS_MIN_INTERVAL_MS: positiveSafeInt,
  // Internal secrets (Decision D22)
  PIPELINE_WORKER_SECRET: secretAtLeast32Chars,
  CACHE_ADMIN_SECRET: secretAtLeast32Chars,
})
  .refine((v) => v.PIPELINE_WORKER_BUDGET_MS < v.STAGE_LEASE_SECONDS * 1000, {
    message: "PIPELINE_WORKER_BUDGET_MS must be smaller than STAGE_LEASE_SECONDS * 1000",
  }) // Requirement 2.4
  .refine((v) => v.STAGE_RETRY_MAX_DELAY_SECONDS >= v.STAGE_RETRY_BASE_DELAY_SECONDS, {
    message: "STAGE_RETRY_MAX_DELAY_SECONDS must not be smaller than STAGE_RETRY_BASE_DELAY_SECONDS",
  }) // Requirement 2.5 (first clause)
  .refine((v) => v.SESSION_STALL_TIMEOUT_SECONDS > v.STAGE_LEASE_SECONDS, {
    message: "SESSION_STALL_TIMEOUT_SECONDS must be greater than STAGE_LEASE_SECONDS",
  }); // Requirement 2.5 (second clause)
export type PipelineEnv = z.infer<typeof PipelineEnvSchema>;
export function parsePipelineEnv(raw: Record<string, string | undefined>): PipelineEnv { /* names-only error */ }
```

`PIPELINE_WORKER_SECRET`/`CACHE_ADMIN_SECRET` validate length only; the Edge Function composition root additionally runs the Requirement 2.6 check (`CACHE_LOCK_TTL_SECONDS * 1000` must exceed the largest Spec 03 provider timeout) once at startup, because that check needs `ProviderEnvSchema`'s output too and so cannot live inside `PipelineEnvSchema` itself without creating a Contracts_Package dependency from pipeline env parsing onto provider env parsing (kept as two independent schemas, composed only by the composition root — Requirement 2.7).

```ts
// packages/contracts/src/progress-view.ts
export const RESEARCH_STAGE_NAMES = [
  "audience_research", "pain_discovery", "pain_validation", "market_research",
  "market_gap_analysis", "opportunity_generation", "opportunity_evaluation", "evidence_audit",
] as const; // mirrors domain/lifecycle.ts's RESEARCH_STAGES; duplicated here because application-layer
            // types are not importable from packages/contracts (dependency direction is the other way)

const StageProgressEntrySchema = z.strictObject({
  stage: z.enum(RESEARCH_STAGE_NAMES),
  state: z.enum(["pending", "running", "completed", "failed"]),
});

export const ProgressViewSchema = z.strictObject({
  status: SessionStatusSchema,
  currentStageIndex: z.number().int().min(1).max(8).nullable(), // 1-based, Requirement 19.1
  activeAgentType: z.enum(["pain_hunter", "market_hunter", "opportunity_architect", "evidence_auditor"]).nullable(),
  stages: z.array(StageProgressEntrySchema).length(8),
  sourcesFound: z.number().int().min(0),
  sourcesReusedFromCache: z.number().int().min(0),
  failureCode: FailureCodeSchema.optional(),
  updatedAt: z.string().datetime(),
});
export type ProgressView = z.infer<typeof ProgressViewSchema>;
```

`packages/contracts/src/index.ts` gains: `PipelineEnvSchema`, `parsePipelineEnv`, `PipelineEnv`; `ProgressViewSchema`, `ProgressView`, `RESEARCH_STAGE_NAMES`.

### Domain Layer

#### `domain/job-lifecycle.ts`

```ts
export const JOB_STATES = ["queued", "running", "completed", "failed", "cancelled"] as const;
export type JobState = (typeof JOB_STATES)[number];
const TERMINAL_JOB_STATES: ReadonlySet<JobState> = new Set(["completed", "failed", "cancelled"]);
export function isTerminalJobState(state: JobState): boolean {
  return TERMINAL_JOB_STATES.has(state);
}

export interface JobSnapshot {
  readonly state: JobState;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly finishedAt: Date | null;
  readonly failureCode: FailureCode | null;
}

export type JobEvent =
  | { readonly type: "claim"; readonly leaseOwner: string }
  | { readonly type: "lease_takeover"; readonly leaseOwner: string }
  | { readonly type: "complete" }
  | { readonly type: "schedule_retry" }
  | { readonly type: "fail"; readonly failureCode: FailureCode }
  | { readonly type: "cancel" };

export type JobTransitionResult =
  | { readonly ok: true; readonly job: JobSnapshot }
  | { readonly ok: false; readonly reason: "INVALID_TRANSITION" | "ATTEMPTS_EXHAUSTED" | "LEASE_NOT_EXPIRED" };

/**
 * Pure. Never mutates `job`. `now` and `leaseSeconds` are supplied by the
 * caller (no Clock Port here — this module imports nothing) so the lease
 * window is set deterministically by whoever applies the event.
 */
export function applyJobEvent(
  job: JobSnapshot,
  event: JobEvent,
  now: Date,
  leaseSeconds: number,
): JobTransitionResult {
  if (isTerminalJobState(job.state)) {
    return { ok: false, reason: "INVALID_TRANSITION" }; // Requirement 5.3: absorbing
  }
  switch (event.type) {
    case "claim": {
      if (job.state !== "queued") return { ok: false, reason: "INVALID_TRANSITION" };
      if (job.attempts + 1 > job.maxAttempts) return { ok: false, reason: "ATTEMPTS_EXHAUSTED" }; // 5.4
      return {
        ok: true,
        job: {
          ...job,
          state: "running",
          attempts: job.attempts + 1,
          leaseOwner: event.leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
        },
      };
    }
    case "lease_takeover": {
      if (job.state !== "running") return { ok: false, reason: "INVALID_TRANSITION" };
      if (job.leaseExpiresAt === null || job.leaseExpiresAt.getTime() > now.getTime()) {
        return { ok: false, reason: "LEASE_NOT_EXPIRED" }; // 5.5
      }
      if (job.attempts + 1 > job.maxAttempts) return { ok: false, reason: "ATTEMPTS_EXHAUSTED" };
      return {
        ok: true,
        job: {
          ...job,
          attempts: job.attempts + 1,
          leaseOwner: event.leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
        },
      };
    }
    case "complete": {
      if (job.state !== "running") return { ok: false, reason: "INVALID_TRANSITION" };
      return { ok: true, job: { ...job, state: "completed", leaseOwner: null, leaseExpiresAt: null, finishedAt: now } };
    }
    case "schedule_retry": {
      if (job.state !== "running") return { ok: false, reason: "INVALID_TRANSITION" };
      return { ok: true, job: { ...job, state: "queued", leaseOwner: null, leaseExpiresAt: null } };
    }
    case "fail": {
      if (job.state !== "queued" && job.state !== "running") return { ok: false, reason: "INVALID_TRANSITION" };
      return {
        ok: true,
        job: { ...job, state: "failed", leaseOwner: null, leaseExpiresAt: null, finishedAt: now, failureCode: event.failureCode },
      };
    }
    case "cancel": {
      if (job.state !== "queued" && job.state !== "running") return { ok: false, reason: "INVALID_TRANSITION" };
      return { ok: true, job: { ...job, state: "cancelled", leaseOwner: null, leaseExpiresAt: null, finishedAt: now } };
    }
  }
}

/** Example-based pair check (Requirement 5.9): is `(from, to)` one of the six permitted moves, ignoring event-level preconditions (attempts, lease expiry)? */
export function canTransition(from: JobState, to: JobState): boolean {
  if (isTerminalJobState(from)) return false;
  const PAIRS: ReadonlySet<string> = new Set([
    "queued>running", "running>running", "running>completed",
    "running>queued", "running>failed", "queued>failed",
    "queued>cancelled", "running>cancelled",
  ]);
  return PAIRS.has(`${from}>${to}`);
}
```

Every transition function returns a value, never throws, and never mutates `job` — the same discipline `domain/lifecycle.ts` already established for `ResearchSession`. `applyJobEvent`'s signature deliberately takes `now`/`leaseSeconds` as plain arguments (no `Clock` Port import) so this file stays dependency-free, consistent with `domain/` importing "nothing" (Requirement 1.1); the `Stage_Runner` and the `claim_stage_job` SQL function are the two call sites that supply them from the injected `Clock`/configured `STAGE_LEASE_SECONDS` respectively.

#### `domain/url-canonicalizer.ts`

```ts
export type CanonicalizeResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: "NOT_HTTP" | "TOO_LONG" | "HAS_CREDENTIALS" };

const TRACKING_PREFIXES = ["utm_"] as const;
const TRACKING_EXACT = new Set(["fbclid", "gclid", "mc_cid", "mc_eid", "ref_src"]);

/** Pure. Requirement 13.1-13.6, 13.8. Never follows redirects or resolves DNS (13.6, D18). */
export function canonicalizeUrl(raw: string): CanonicalizeResult {
  if (raw.length > 2048) return { ok: false, reason: "TOO_LONG" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "NOT_HTTP" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "NOT_HTTP" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "HAS_CREDENTIALS" };
  url.hostname = url.hostname.toLowerCase();
  url.protocol = url.protocol.toLowerCase();
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
    url.port = "";
  }
  url.hash = "";
  const params = [...url.searchParams.entries()].filter(
    ([name]) => !TRACKING_PREFIXES.some((prefix) => name.startsWith(prefix)) && !TRACKING_EXACT.has(name),
  );
  params.sort(([nameA, valueA], [nameB, valueB]) => (nameA === nameB ? valueA.localeCompare(valueB) : nameA.localeCompare(nameB)));
  url.search = "";
  for (const [name, value] of params) url.searchParams.append(name, upperCasePercentEncoding(name, value));
  url.pathname = normalizeDotSegments(url.pathname);
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
  return { ok: true, url: url.toString() };
}
```

`upperCasePercentEncoding` re-encodes each component so any `%xx` escape uses uppercase hex digits without decoding reserved characters (Requirement 13.5); `normalizeDotSegments` resolves `.`/`..` segments the way `new URL(...)`'s own pathname normalization already does for same-origin relative segments, applied explicitly here because `URL` does not re-normalize a pathname assigned after construction. No `www.` stripping (Requirement 13.6) — this module is the single implementation Requirement 13.9's `canonical_url`/`url` split and the Extraction Cache key both depend on.


### Application Layer: new Ports

```ts
// application/ports/job-repository.ts
export interface JobSummary extends JobSnapshot {
  readonly id: string;
  readonly researchSessionId: string;
  readonly stage: ResearchStage;
  readonly messageId: string | null; // pgmq bigint, carried as a decimal string (safe-integer bounds)
}
export interface JobRepository {
  findById(jobId: string): Promise<JobSummary | null>;
  findBySessionAndStage(sessionId: string, stage: ResearchStage): Promise<JobSummary | null>;
  /** Used only by the Recovery_Sweep's bounded scans; each returns at most `limit` rows. */
  listRunningWithExpiredLease(limit: number, now: Date): Promise<readonly JobSummary[]>;
  listCompletedAheadOfSession(limit: number): Promise<readonly JobSummary[]>;
  listActiveSessionsMissingCurrentStageJob(limit: number): Promise<readonly { sessionId: string; stage: ResearchStage | "pending" }[]>;
  listStalledActiveSessions(staleBefore: Date, limit: number): Promise<readonly string[]>;
  listOrphanedJobsOfTerminalSessions(limit: number): Promise<readonly JobSummary[]>;
}
```

`JobRepository` is read/scan-only from the Application_Layer's point of view; every *write* to a `research_jobs` row happens through one of the atomic database functions in the next section, called directly by `infra/queue-stage-scheduler.ts` and `infra/supabase-stage-queue-gateway.ts` — not through a generic `JobRepository.update(...)` method, because each write already has a named, single-purpose, concurrency-safe function and a generic update method would invite bypassing that safety. The `JobRepository` Port exists for the Recovery_Sweep's read-side queries (Requirement 4.5, 4.6) and for tests.

```ts
// application/ports/cache-provider.ts
export type CacheKind = "search" | "extraction" | "ai_analysis";
export interface CacheEntry<T> { readonly value: T; readonly category: string; readonly expiresAt: Date }
export interface CacheProvider {
  get(kind: CacheKind, cacheKey: string): Promise<CacheEntry<unknown> | null>; // null on miss or expired (15.7)
  set(kind: CacheKind, cacheKey: string, value: unknown, category: string, ttlSeconds: number): Promise<void>;
  /** INSERT ... ON CONFLICT ... WHERE expires_at < now(); true only when acquired. */
  acquireLock(cacheKey: string, lockOwner: string, ttlSeconds: number): Promise<boolean>;
  /** Deletes only when both cacheKey and lockOwner match (Requirement 16.7). */
  releaseLock(cacheKey: string, lockOwner: string): Promise<void>;
  recordMetric(kind: CacheKind, event: "hit" | "miss" | "store"): Promise<void>;
}

// application/ports/research-pool.ts
export interface PoolSource {
  readonly id: string;
  readonly canonicalUrl: string;
  readonly originalUrl: string;
  readonly sourceType: SourceType;
  readonly origin: "search" | "extraction" | "economic_data";
  readonly provider: string;
  readonly discoveredByStage: ResearchStage;
  readonly discoveryQuery: string | null;
  readonly reusedFromCache: boolean;
  readonly extractedContent: string | null;
  readonly contentHash: string | null;
  readonly contentTruncated: boolean;
}
export interface ResearchPool {
  /** ON CONFLICT (research_session_id, canonical_url) DO NOTHING; refuses only a genuinely new URL past maxSources (12.5). */
  addSource(sessionId: string, input: Omit<PoolSource, "id">, maxSources: number): Promise<{ readonly source: PoolSource; readonly isNew: boolean } | { readonly refused: true }>;
  getByCanonicalUrl(sessionId: string, canonicalUrl: string): Promise<PoolSource | null>;
  listSources(sessionId: string): Promise<readonly PoolSource[]>;
  /** No-ops (never overwrites) when the Pool_Source already has content (14.5). */
  attachContent(sessionId: string, canonicalUrl: string, content: { text: string; contentHash: string; truncated: boolean }): Promise<void>;
}

// application/ports/progress-reporter.ts
export interface ProgressReporter {
  /** Derives the ProgressView from stored state; publishes only for a registered owner (19.3-19.5). No-op for an anonymous owner. */
  reportStatusChanged(sessionId: string): Promise<void>;
  /** Rate-limited to at most one publish per PROGRESS_MIN_INTERVAL_MS per session (19.3). */
  reportCountersChanged(sessionId: string): Promise<void>;
}

// application/ports/stage-queue-gateway.ts (worker-side; distinct from StageScheduler, which is producer-side)
export interface StageQueueMessage {
  readonly messageId: string;
  readonly readCount: number;
  readonly raw: unknown; // validated by the Stage_Worker against StageMessageSchema before use
}
export interface StageQueueGateway {
  readMessages(qty: number, visibilityTimeoutSeconds: number): Promise<readonly StageQueueMessage[]>;
  archiveMessage(messageId: string): Promise<void>;
  /** Used by the Retry_Policy to delay redelivery without a second send (Decision D2's `pgmq.set_vt`). */
  delayMessage(messageId: string, delaySeconds: number): Promise<void>;
}

// application/ports/stage-handler.ts
export type StageOutcome = "completed" | "continue"; // Decision D26
export interface StageContext {
  readonly sessionId: string;
  readonly configuration: ResearchConfiguration;
  readonly scopeLimits: ScopeLimits;
  readonly abortSignal: AbortSignal;
  readonly attempt: number;
  readonly services: StageServices;
}
export interface StageServices {
  readonly search: SearchProvider;       // Search_Facade, typed as the Spec 03 Port it implements
  readonly extraction: ExtractionProvider; // Extraction_Facade
  readonly analyze: AnalysisFacade["analyze"];
  readonly economicData: EconomicDataProvider; // Economic_Data_Facade
  readonly researchPool: Pick<ResearchPool, "getByCanonicalUrl" | "listSources">; // read-only surface; writes happen inside the Facades
  readonly concurrencyLimiter: ConcurrencyLimiter;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
}
export interface StageHandler {
  readonly stage: ResearchStage;
  readonly agentType: "pain_hunter" | "market_hunter" | "opportunity_architect" | "evidence_auditor";
  execute(context: StageContext): Promise<StageOutcome>;
}
```

`StageServices` exposes the Facades typed as the Spec 03 Port interfaces they wrap (`SearchProvider`, `ExtractionProvider`, `EconomicDataProvider`) so a `StageHandler` written against those interfaces cannot tell, from its own code, whether it is talking to a Facade or a raw Adapter — the caching/budgeting/pooling behavior is transparent by construction (Requirement 17.5's "equal to the value of a non-cached call"). `analyze` is exposed as a bound method rather than the full `AnalysisFacade` object, because `LLMProvider.generate` has no `Analysis_Descriptor` parameter (Spec 03's Port is unchanged, per Requirement 17.7) and the Facade's extra parameter only needs to be visible as a function signature, not a class.

### Application Layer: Cache_Manager, cache keys, and categories

```ts
// application/cache/cache-category.ts
export const CACHE_CATEGORIES = [
  "search_problems", "search_general", "search_competitors", "search_pricing", "search_time_sensitive",
  "extraction_community_post", "extraction_article", "extraction_documentation", "extraction_pricing",
] as const;
export type CacheCategory = (typeof CACHE_CATEGORIES)[number];
/** Decision D10's defaults: "general" search, "article" extraction, "community_post" for the three community-ish Source_Types. */
export function defaultSearchCategory(): CacheCategory { return "search_general"; }
export function defaultExtractionCategory(sourceType: SourceType): CacheCategory {
  return sourceType === "community" || sourceType === "tech_community" || sourceType === "developer_issues"
    ? "extraction_community_post" : "extraction_article";
}
export function ttlSecondsFor(category: CacheCategory, settings: PipelineSettings): number {
  // Direct lookup table into the eight CACHE_TTL_* settings; totality is asserted by a unit test
  // enumerating CACHE_CATEGORIES against this function.
}
```

```ts
// application/cache/cache-key.ts
/** Requirement 15.5: canonical JSON with sorted object keys feeds every key builder below. */
function sha256Hex(canonicalJson: string): string { /* crypto.subtle.digest, same technique as subtleCredentialHasher */ }
function canonicalJson(value: unknown): string { /* recursively sorts object keys before JSON.stringify */ }

export function buildSearchCacheKey(input: {
  query: string; region: string; languages: readonly string[]; searchDepth: "basic" | "advanced";
  sourceType: SearchableSourceType | null; // null for the Economic_Data_Facade (INT-8)
  maxResults: number; countryCode?: string; provider: string; providerConfigVersion: string;
}): string {
  const normalizedQuery = input.query.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
  return sha256Hex(canonicalJson({ ...input, query: normalizedQuery, languages: [...input.languages].sort() }));
}
export function buildExtractionCacheKey(canonicalUrl: string, provider: string): string {
  return sha256Hex(canonicalJson({ canonicalUrl, provider }));
}
export function buildAnalysisCacheKey(input: {
  contentHash: string; agentType: string; promptVersion: string; model: string;
  outputSchemaVersion: string; scopeId: string; // scope_id = research_session_id (Decision D9)
}): string {
  return sha256Hex(canonicalJson(input));
}
```

Each builder takes every parameter Requirement 15.2–15.4 lists explicitly, so a parameter accidentally omitted from a call site is a type error, not a silent cache-key collision; the per-parameter key-separation tests (Requirement 15.5) hold each builder's input fixed except one field at a time and assert the resulting key changes.

```ts
// application/cache/cache-manager.ts
export interface CacheManagerDeps {
  readonly cache: CacheProvider;
  readonly clock: Clock;
  readonly ids: IdGenerator; // lock owner tokens
  readonly settings: PipelineSettings; // CACHE_ENABLED, CACHE_REFRESH_ENABLED, lock TTLs/timeouts
  readonly sleep: (ms: number) => Promise<void>; // injected so tests run without real timers
}
export interface CacheManager {
  /**
   * Full Requirement 16 algorithm: miss -> try lock -> double-checked read ->
   * poll on lost race -> external call -> store -> release; CacheWaitTimeoutError
   * on CACHE_LOCK_WAIT_TIMEOUT_MS.  `fetcher` is called at most once per
   * logical miss, never while the Cache_Manager itself holds an open
   * transaction (INT-7).
   */
  getOrCompute<T>(
    kind: CacheKind,
    cacheKey: string,
    category: CacheCategory,
    options: { readonly refresh?: boolean },
    fetcher: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly servedFromCache: boolean }>;
}
export class CacheWaitTimeoutError extends Error { readonly cacheKey: string; constructor(cacheKey: string) { /* ... */ } }
export function makeCacheManager(deps: CacheManagerDeps): CacheManager;
```

Sketch of `getOrCompute`'s body (Requirement 15.12, 16.1-16.11):

```ts
async function getOrCompute(kind, cacheKey, category, { refresh }, fetcher) {
  if (!deps.settings.cacheEnabled) return { value: await fetcher(), servedFromCache: false }; // 15.12
  if (!(deps.settings.cacheRefreshEnabled && refresh)) {
    const hit = await deps.cache.get(kind, cacheKey);
    if (hit !== null) { await deps.cache.recordMetric(kind, "hit"); return { value: hit.value as typeof fetcher extends () => Promise<infer T> ? T : never, servedFromCache: true }; }
  }
  const deadline = deps.clock.now().getTime() + deps.settings.cacheLockWaitTimeoutMs;
  while (true) {
    const lockOwner = deps.ids.nextId();
    const acquired = await deps.cache.acquireLock(cacheKey, lockOwner, deps.settings.cacheLockTtlSeconds);
    if (acquired) {
      try {
        const doubleChecked = await deps.cache.get(kind, cacheKey); // 16.2
        if (doubleChecked !== null) { await deps.cache.recordMetric(kind, "hit"); return { value: doubleChecked.value as never, servedFromCache: true }; }
        const value = await fetcher(); // the one external call; outside any open transaction (INT-7)
        await deps.cache.set(kind, cacheKey, value, category, ttlSecondsFor(category, deps.settings));
        await deps.cache.recordMetric(kind, "store");
        return { value, servedFromCache: false };
      } finally {
        await deps.cache.releaseLock(cacheKey, lockOwner); // 16.7/16.8: released on success AND failure
      }
    }
    if (deps.clock.now().getTime() >= deadline) throw new CacheWaitTimeoutError(cacheKey); // 16.6
    await deps.sleep(deps.settings.cacheLockPollIntervalMs);
    const waiting = await deps.cache.get(kind, cacheKey); // 16.3/16.4
    if (waiting !== null) { await deps.cache.recordMetric(kind, "hit"); return { value: waiting.value as never, servedFromCache: true }; }
    // lock still held by someone else and no entry yet: loop back to 16.1's acquire attempt (16.5)
  }
}
```

The Cache_Manager never stores a result that failed schema validation (Requirement 15.6) because `fetcher` itself is the Facade's already-validated call — a thrown `ProviderError` propagates out of `fetcher()` before `cache.set` is reached, and the `finally` still releases the lock. `CACHE_MAX_ENTRIES` eviction (Decision D11) and `expires_at` comparison against the database clock (Requirement 15.7) live inside `CacheProvider.set`/`get`'s Supabase implementation, not in the Cache_Manager, because eviction must happen in the same statement as the write to stay race-free (Requirement 15.14) — the Cache_Manager has no visibility into row counts.

### Application Layer: Facades

```ts
// application/facades/search-facade.ts
export function makeSearchFacade(deps: {
  readonly provider: SearchProvider; readonly cacheManager: CacheManager; readonly budget: BudgetEnforcer;
  readonly pool: ResearchPool; readonly progress: ProgressReporter; readonly sessionId: string;
  readonly region: string; readonly languages: readonly string[]; readonly scopeLimits: ScopeLimits;
  readonly providerConfigVersion: string; readonly stage: ResearchStage;
}): SearchProvider {
  return {
    async search(request) {
      const parsed = SearchRequestSchema.parse(request); // fail fast on a malformed request (17.1 order)
      const cacheKey = buildSearchCacheKey({ ...parsed, region: deps.region, languages: deps.languages,
        provider: "tavily", providerConfigVersion: deps.providerConfigVersion });
      const { value: results, servedFromCache } = await deps.cacheManager.getOrCompute(
        "search", cacheKey, defaultSearchCategory(), {},
        async () => {
          await deps.budget.reserve(deps.sessionId, "query", deps.scopeLimits.maxQueries); // throws BudgetExceededError, no request sent
          return deps.provider.search(parsed); // the one external call; errors propagate unchanged (17.6)
        },
      );
      const poolSources = [];
      for (const result of results) {
        const canonical = canonicalizeUrl(result.url);
        if (!canonical.ok) continue; // 14.8: ignored, not an error
        const added = await deps.pool.addSource(deps.sessionId, {
          canonicalUrl: canonical.url, originalUrl: result.url, sourceType: result.sourceType,
          origin: "search", provider: "tavily", discoveredByStage: deps.stage,
          discoveryQuery: parsed.query, reusedFromCache: servedFromCache,
          extractedContent: null, contentHash: null, contentTruncated: false,
        }, deps.scopeLimits.maxSources);
        if ("source" in added) poolSources.push(added.source); // refused sources are silently excluded (14.7)
      }
      if (servedFromCache) await deps.progress.reportCountersChanged(deps.sessionId); // 17.5
      return poolSources.map(toSearchResult); // only Pool_Sources are returned (14.7)
    },
  };
}
```

`makeExtractionFacade` follows the same shape with the order Requirement 17.2 names: URL_Guard (Spec 03) + `canonicalizeUrl`, a `ResearchPool.getByCanonicalUrl` short-circuit (Requirement 14.6 — no cache read, no external request when content is already pooled), then the Cache_Manager, then the budget reservation, then the wrapped `ExtractionProvider`, then `pool.attachContent`. `makeAnalysisFacade` exposes `analyze(request, descriptor)` and builds its Cache_Key from the descriptor plus `scope_id: sessionId` (Decision D9); it re-validates a cache hit against the *current* request's `outputSchema` before returning it (Requirement 15.10, 17.8), treating a validation failure as a miss. `makeEconomicDataFacade` stores under `search_cache` with `sourceType: null` (INT-8) and the `extraction_documentation`-equivalent 30-day category (`search_general` tier reused at the World-Bank-specific TTL via a direct `ttlSeconds` override, since Decision D27 assigns a TTL the general `search_general` category does not itself carry — the Facade passes `category: "search_general"` but calls `cache.set` with the explicit 30-day `ttlSeconds` rather than `ttlSecondsFor("search_general", ...)`, documented inline because it is the one Facade that does not use the category→TTL table directly).

### Application Layer: Budget_Enforcer, Concurrency_Limiter, Handler_Registry

```ts
// application/budget-enforcer.ts
export class BudgetExceededError extends Error {
  readonly limitName: "maxQueries" | "maxExtractions" | "maxAnalyses"; constructor(limitName: BudgetExceededError["limitName"]) { /* ... */ }
}
export interface BudgetEnforcer {
  /** Atomic reservation via reserve_budget(); throws BudgetExceededError with no side effect on refusal (12.2). */
  reserve(sessionId: string, counter: "query" | "extraction" | "analysis", limit: number): Promise<void>;
}
export function makeBudgetEnforcer(repo: ProgressCounterPort): BudgetEnforcer;

// application/concurrency-limiter.ts
export interface ConcurrencyLimiter { run<T>(fn: () => Promise<T>): Promise<T> }
/** FIFO queue of at most `maxConcurrency` concurrently-running `fn`s; others wait in arrival order (12.6). */
export function makeConcurrencyLimiter(maxConcurrency: number): ConcurrencyLimiter;

// application/handler-registry.ts
export interface HandlerRegistry { get(stage: ResearchStage): StageHandler | null }
/** Rejects (throws at composition time, not at use) a registration set missing a stage or duplicating one (9.3). */
export function makeHandlerRegistry(handlers: readonly StageHandler[]): HandlerRegistry;
```

### Application Layer: the Stage_Runner (`run-stage-job.ts`) and the Recovery_Sweep

```ts
// application/use-cases/run-stage-job.ts
export interface RunStageJobDeps {
  readonly sessionRepo: ResearchSessionRepository; // Spec 02 Port, unchanged
  readonly jobs: JobRepository;
  readonly scheduler: StageScheduler; // Spec 02 Port
  readonly queue: StageQueueGateway;  // worker-side pgmq access for requeue/delay
  readonly handlers: HandlerRegistry;
  readonly servicesFactory: (sessionId: string, stage: ResearchStage) => StageServices; // binds Facades/pool/limiter to one session+stage
  readonly advance: ReturnType<typeof makeAdvanceResearchSession>; // Spec 02 use case, system principal only
  readonly fail: ReturnType<typeof makeFailResearchSession>;       // Spec 02 use case, system principal only
  readonly clock: Clock;
  readonly settings: PipelineSettings;
  readonly claimJob: (jobId: string) => Promise<ClaimedJob>; // wraps claim_stage_job's result
  readonly completeJob: (jobId: string, leaseOwner: string) => Promise<void>;
  readonly requeueJob: (jobId: string, messageId: string, leaseOwner: string, vtOffsetSeconds: number) => Promise<void>;
  readonly failJob: (jobId: string, leaseOwner: string, code: FailureCode) => Promise<void>;
}
export interface RunStageJobInput {
  readonly jobId: string; readonly sessionId: string; readonly stage: ResearchStage;
  readonly messageId: string; readonly leaseOwner: string; readonly attempt: number; readonly abortSignal: AbortSignal;
}
export type RunStageJobResult = "executed" | "retried" | "failed" | "skipped" | "continued";
export function makeRunStageJob(deps: RunStageJobDeps): (input: RunStageJobInput) => Promise<RunStageJobResult>;
```

Body, following Requirement 8 criterion by criterion:

```ts
async function runStageJob({ jobId, sessionId, stage, messageId, leaseOwner, attempt, abortSignal }) {
  const session = await deps.sessionRepo.findById(sessionId); // 8.1: re-read before any handler runs
  if (session === null || isTerminalStatus(session.status)) {
    await deps.failJob... // actually: cancel, not fail — see below
  }
  if (session.status === "completed" || session.status === "failed") {
    await cancelJob(jobId, leaseOwner); // 8.2
    return "skipped";
  }
  if (stage === "audience_research" && session.status === "pending") {
    const entry = await deps.advance(sessionId, "pending", SYSTEM_PRINCIPAL); // 8.3
    if (entry.outcome === "advanced" && entry.session.status !== "audience_research") {
      // defensive: nextAdvanceStatus(pending) is always audience_research by construction; unreachable.
    }
  }
  const current = await deps.sessionRepo.findById(sessionId); // re-read after the possible 8.3 advance
  if (current === null || current.status !== stage) {
    await cancelJob(jobId, leaseOwner); // 8.4: stale message
    return "skipped";
  }
  const handler = deps.handlers.get(stage);
  if (handler === null) {
    await deps.failJob(jobId, leaseOwner, "internal_error"); // 9.4: missing handler fails closed, no retry
    await deps.fail(sessionId, "internal_error", SYSTEM_PRINCIPAL);
    return "failed";
  }
  const context: StageContext = {
    sessionId, configuration: current.configuration, scopeLimits: deps.settings.scopeLimits, abortSignal, attempt,
    services: deps.servicesFactory(sessionId, stage),
  };
  try {
    const outcome = await handler.execute(context); // 8.5
    if (outcome === "continue") {
      await deps.requeueJob(jobId, messageId, leaseOwner, 0); // 8.15/D26: no advance, no retry-counted failure
      return "continued";
    }
    await deps.completeJob(jobId, leaseOwner); // 8.6, strictly before advance
    await deps.advance(sessionId, stage, SYSTEM_PRINCIPAL); // 8.7: Spec 02 requests the next stage itself; 8.8 for evidence_audit -> completed
    return "executed";
  } catch (error) {
    return applyRetryPolicy(error, { jobId, messageId, leaseOwner, sessionId, attempt }, deps); // Requirement 10, see Error Handling
  }
}
```

`cancelJob`/`completeJob`/`requeueJob`/`failJob` each call their matching atomic SQL function (next section) with `leaseOwner` as a conditional guard, so a worker whose lease already expired and was taken over by another invocation cannot apply a stale write (Requirement 10.9) — the SQL function's `WHERE lease_owner = $leaseOwner` clause makes this a no-op, not an error, for the loser.

```ts
// application/use-cases/run-recovery-sweep.ts
export function makeRunRecoverySweep(deps: {
  readonly jobs: JobRepository; readonly sessionRepo: ResearchSessionRepository; readonly scheduler: StageScheduler;
  readonly advance: ReturnType<typeof makeAdvanceResearchSession>; readonly fail: ReturnType<typeof makeFailResearchSession>;
  readonly failJob: (jobId: string, leaseOwner: string | null, code: FailureCode) => Promise<void>;
  readonly cancelJob: (jobId: string, leaseOwner: string | null) => Promise<void>;
  readonly clock: Clock; readonly settings: PipelineSettings;
}): () => Promise<RecoverySweepCounts>;
export interface RecoverySweepCounts {
  readonly expiredLeaseFailed: number; readonly staleCompletionsAdvanced: number;
  readonly missingStageRequestsRepaired: number; readonly stalledSessionsFailed: number; readonly orphanedJobsCancelled: number;
}
```

Five independent repair passes, each bounded by `RECOVERY_SWEEP_BATCH_SIZE` (INT-6) and each using the Job_Repository's matching `list*` method, directly mapping to Requirement 11 criteria 2–8:

1. `listRunningWithExpiredLease` where `attempts === maxAttempts` → `failJob(..., "timeout")` + `fail(sessionId, "timeout", SYSTEM_PRINCIPAL)` (11.2). Rows with `attempts < maxAttempts` are left alone (11.3) — the Visibility_Timeout already governs their redelivery.
2. `listCompletedAheadOfSession` → `advance(sessionId, stage, SYSTEM_PRINCIPAL)` (11.4).
3. `listActiveSessionsMissingCurrentStageJob` → `scheduler.requestStage(sessionId, stage)` (11.5, 11.6; `stage: "pending"` entries are filtered to only those whose session age exceeds `SESSION_STALL_TIMEOUT_SECONDS` before requesting `audience_research`).
4. `listStalledActiveSessions` (filtered to sessions with no `running` job holding a currently-valid lease) → `fail(sessionId, "timeout", SYSTEM_PRINCIPAL)` (11.7).
5. `listOrphanedJobsOfTerminal Sessions` (a `research_jobs` row in `queued`/`running` whose session is already `failed`/`completed`) → `cancelJob` + `archiveMessage` (11.8).

Running the sweep twice with no intervening event changes nothing on the second run (Requirement 11.10) because every one of the five passes' underlying writes is itself a conditional operation (`conditionalUpdateStatus`, `fail_stage_job`'s `WHERE state IN ('queued','running')` guard, `request_stage`'s `ON CONFLICT DO NOTHING`) — the second sweep's `list*` queries simply return no rows the second time, since the first sweep already resolved every repairable row.


### Infrastructure: Supabase repositories reusing the Spec 02 Port_Contract_Suites

```ts
// infra/supabase-research-session-repository.ts
export function makeSupabaseResearchSessionRepository(client: SupabaseClient): ResearchSessionRepository {
  return {
    async insertIfUnderActiveCap(session, maxActiveForOwner) {
      const { data, error } = await client.rpc("insert_session_if_under_cap", {
        p_id: session.id, p_owner_kind: session.owner.kind,
        p_owner_ref: session.owner.kind === "user" ? session.owner.userId : session.owner.anonymousSessionId,
        p_configuration: session.configuration, p_max_active: maxActiveForOwner,
      });
      if (error) throw new InfraError("insertIfUnderActiveCap failed"); // no connection string, key, SQL text, or row contents (4.9)
      return data.applied ? { applied: true } : { applied: false, reason: "LIMIT_EXCEEDED" };
    },
    async conditionalUpdateStatus(id, expectedStatus, next, now) {
      const { data, error } = await client.rpc("conditional_update_session_status", {
        p_id: id, p_expected_status: expectedStatus, p_next_status: next.status,
        p_failure_code: next.failure?.code ?? null, p_failed_at_status: next.failure?.failedAtStatus ?? null, p_now: now.toISOString(),
      }); // writes failure_code/failed_at_status in the same statement as status (4.3)
      if (error) throw new InfraError("conditionalUpdateStatus failed");
      return data.applied
        ? { applied: true, session: toResearchSession(data.row) }
        : { applied: false, session: data.row ? toResearchSession(data.row) : null }; // never throws on a lost race (4.4)
    },
    // conditionalChangeOwner, findById, countActiveForOwner, setSaved: same rpc-per-method shape.
  };
}
```

`makeSupabaseAnonymousSessionRepository` follows the identical shape over two simple statements (no conditional operation needed — `anonymous_sessions` has no concurrent-write race in its own Port contract). Both implementations are run through `runResearchSessionRepositoryContractSuite`/`runAnonymousSessionRepositoryContractSuite` (Spec 02, unchanged) inside `supabase/tests/db/`, against a `provisionTestDatabase()` instance (Requirement 4.7) — the exact same suite the in-memory double already passes, satisfying "Supabase implementations... pass the existing Spec 02 Port_Contract_Suites unchanged" (Requirement 4.7) by construction, since the suite only calls Port methods.

`makeSupabaseJobRepository`, `makeSupabaseCacheProvider`, `makeSupabaseResearchPool`, and `makeSupabaseProgressReporter` follow the same `rpc`-per-operation shape, each paired with a new Port_Contract_Suite (`testing/contracts/job-repository.contract.ts`, etc.) that the in-memory double and the Supabase implementation both pass (Requirement 4.6, 4.7).

```ts
// infra/queue-stage-scheduler.ts
export function makeQueueStageScheduler(client: SupabaseClient, settings: PipelineSettings): StageScheduler {
  return {
    async requestStage(sessionId, stage) {
      const { data, error } = await client.rpc("request_stage", {
        p_session_id: sessionId, p_stage: stage, p_schema_version: STAGE_MESSAGE_SCHEMA_VERSION,
        p_max_attempts: settings.stageMaxAttempts,
      });
      if (error) return { ok: false, cause: error }; // never throws (6.6)
      return { ok: true }; // idempotent whether applied or not (6.3)
    },
  };
}
```

### Infrastructure: atomic database functions (called via `rpc`, `SECURITY DEFINER`, fixed `search_path`)

Every function below is created in `public`, has `search_path` fixed to `''` (so every reference is schema-qualified), has `EXECUTE` revoked from `PUBLIC`/`anon`/`authenticated` and granted only to `service_role` (Requirement 3.9, 22.4). Signatures are given as PL/pgSQL-shaped pseudocode; exact SQL is a task-execution concern.

```sql
-- request_stage: Requirement 6.2-6.7. One transaction: capped insert + conditional send + message_id write.
CREATE FUNCTION public.request_stage(
  p_session_id uuid, p_stage text, p_schema_version int, p_max_attempts int
) RETURNS TABLE (applied boolean, job_id uuid, message_id bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_job_id uuid; v_msg_id bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.research_sessions WHERE id = p_session_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::bigint; RETURN; -- 6.7: no session, no job, no message
  END IF;
  INSERT INTO public.research_jobs (research_session_id, stage, max_attempts)
    VALUES (p_session_id, p_stage, p_max_attempts)
    ON CONFLICT ON CONSTRAINT research_jobs_session_stage_unique DO NOTHING
    RETURNING id INTO v_job_id;
  IF v_job_id IS NOT NULL THEN
    SELECT msg_id INTO v_msg_id FROM pgmq.send('research_stages',
      jsonb_build_object('sessionId', p_session_id, 'stage', p_stage, 'schemaVersion', p_schema_version));
    UPDATE public.research_jobs SET message_id = v_msg_id WHERE id = v_job_id;
    RETURN QUERY SELECT true, v_job_id, v_msg_id;
  ELSE
    RETURN QUERY SELECT false, (SELECT id FROM public.research_jobs
      WHERE research_session_id = p_session_id AND stage = p_stage), NULL::bigint; -- 6.3
  END IF;
END; $$;

-- read_stage_messages: thin pgmq.read wrapper (Requirement 7.1). No job claim here (ID2).
CREATE FUNCTION public.read_stage_messages(p_qty int, p_vt_seconds int)
RETURNS TABLE (message_id bigint, read_count int, raw_message jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY SELECT msg_id, read_ct::int, message FROM pgmq.read('research_stages', p_vt_seconds, p_qty);
END; $$;

-- claim_stage_job: Requirement 7.2. Single UPDATE; atomic per row under READ COMMITTED (verified platform fact).
CREATE FUNCTION public.claim_stage_job(
  p_session_id uuid, p_stage text, p_lease_owner text, p_lease_seconds int, p_max_attempts int
) RETURNS TABLE (applied boolean, job_id uuid, session_status text, reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row public.research_jobs;
BEGIN
  SELECT * INTO v_row FROM public.research_jobs WHERE research_session_id = p_session_id AND stage = p_stage;
  IF v_row.id IS NULL THEN RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'NOT_FOUND'; RETURN; END IF;
  IF v_row.state IN ('completed', 'failed', 'cancelled') THEN
    RETURN QUERY SELECT false, v_row.id, NULL::text, 'TERMINAL'; RETURN; -- 7.4
  END IF;
  IF v_row.attempts + 1 > p_max_attempts THEN
    -- ATTEMPTS_EXHAUSTED: caller issues fail_stage_job separately (keeps this function single-purpose)
    RETURN QUERY SELECT false, v_row.id, NULL::text, 'ATTEMPTS_EXHAUSTED'; RETURN;
  END IF;
  UPDATE public.research_jobs
    SET state = 'running', attempts = attempts + 1, lease_owner = p_lease_owner,
        lease_expires_at = now() + make_interval(secs => p_lease_seconds)
    WHERE id = v_row.id AND (state = 'queued' OR (state = 'running' AND lease_expires_at < now()))
    RETURNING id INTO v_row.id;
  IF v_row.id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'LEASE_HELD'; RETURN; -- 7.3: another invocation holds a valid lease
  END IF;
  RETURN QUERY SELECT true, v_row.id, (SELECT status FROM public.research_sessions WHERE id = p_session_id), NULL::text;
END; $$;

-- complete_stage_job / fail_stage_job / cancel_stage_job / requeue_stage_job:
-- each a single UPDATE ... WHERE id = $1 AND lease_owner = $2 (conditional on the caller still holding
-- the lease it claimed with, Requirement 10.9), clearing the lease and, for complete/fail/cancel, setting
-- finished_at. requeue_stage_job additionally calls pgmq.set_vt('research_stages', p_message_id, p_vt_offset_seconds).
```

Each function above has a matching Port_Contract_Suite-style database test in `supabase/tests/db/research-pipeline-concurrency.test.ts` that drives it with `Promise.all` across separate `pg` client connections (not just separate JS promises on one connection, since the atomicity claim is about concurrent *database* transactions, not concurrent event-loop turns) — this is the one place this spec's concurrency tests must use real connections rather than the in-memory doubles' synchronous-block trick, because `claim_stage_job`'s atomicity rests on PostgreSQL's row-level locking, not on JavaScript's single-threaded event loop.

Cache functions (`cache_get_search`/`cache_set_search`, and the `extraction`/`analysis` pairs, ID6), `acquire_cache_lock`/`release_cache_lock` (Requirement 16.1, 16.7), `record_cache_metric` (Requirement 18.1), `reserve_budget` (ID5), `add_pool_source`/`attach_pool_content` (Requirement 14.1-14.5), and `publish_progress_event` (Requirement 19.3-19.6) follow the same `SECURITY DEFINER`, single-statement, conditional-write shape; full signatures are listed in Data Models below alongside the columns they read and write.

### Edge Function routes

All five follow the existing `health`/`index.ts` shape (parse → authorize → call a use case → map errors → respond), adding only what each route needs beyond that pattern:

```ts
// supabase/functions/research-worker/index.ts (sketch)
function timingSafeEqual(a: string, b: string): boolean { /* XOR-accumulate over equal-length byte arrays; constant-time regardless of where a mismatch occurs */ }

Deno.serve(async (req) => {
  if (req.method !== "POST") return apiError(405, "METHOD_NOT_ALLOWED");
  const provided = req.headers.get("x-worker-secret") ?? "";
  if (!timingSafeEqual(provided, Deno.env.get("PIPELINE_WORKER_SECRET") ?? "")) {
    return apiError(403, "FORBIDDEN"); // identical response whether the header is missing or wrong (21.3)
  }
  const composition = makePipelineComposition(/* env read once per invocation */);
  const sweepCounts = await composition.runRecoverySweep();
  const batchCounts = await runWorkerBatch(composition); // read -> validate -> claim -> run, per message
  return jsonResponse({ read: batchCounts.read, executed: batchCounts.executed, retried: batchCounts.retried,
    failed: batchCounts.failed, skipped: batchCounts.skipped }, 200); // counts only (7.9); no CORS header (21.7)
});
```

`cache-stats`/`cache-invalidate` compare against `CACHE_ADMIN_SECRET` the same way; `research-create`/`research-status` instead verify a Supabase Auth JWT (via the platform's own verification, `verify_jwt = true` in `supabase/config.toml` for those two functions only) or read `x-anonymous-credential`, exactly as Spec 02's `Principal` construction already expects, and never derive a `Principal` from a request body field (Requirement 20.2). `research-worker`, `cache-stats`, and `cache-invalidate` set `verify_jwt = false` in `config.toml` (documented per-route with the reason, Requirement 21.9) because their authorization is the Internal_Secret comparison, performed before any other processing, independent of the platform JWT setting.

### `mod.ts` additions

Exported: `JOB_STATES`, `JobState`, `isTerminalJobState`, `JobSnapshot`, `JobEvent`, `JobTransitionResult`, `applyJobEvent`, `canTransition`; `CanonicalizeResult`, `canonicalizeUrl`; the new Port type exports (`JobRepository`, `CacheProvider`, `CacheKind`, `ResearchPool`, `PoolSource`, `ProgressReporter`, `StageQueueGateway`, `StageHandler`, `StageContext`, `StageServices`, `StageOutcome`); `CACHE_CATEGORIES`, `CacheCategory`, `buildSearchCacheKey`, `buildExtractionCacheKey`, `buildAnalysisCacheKey`; `BudgetExceededError`, `makeBudgetEnforcer`; `makeConcurrencyLimiter`; `makeHandlerRegistry`; `makeCacheManager`, `CacheWaitTimeoutError`; the Facade factories; `makeRunStageJob`, `makeRunRecoverySweep`; `PipelineSettings`, `toPipelineSettings`; and the `infra/` default factories (`makeSupabaseResearchSessionRepository`, `makeQueueStageScheduler`, `makePipelineComposition`, etc.), following the exact pattern Spec 02's `mod.ts` already uses for `systemClock`/`cryptoIdGenerator`. Nothing from `testing/` is exported (Requirement 1.10).


## Data Models

Six migration files, all sorting after `20250101000000_initial_schema.sql` (Requirement 3.1). Each uses the Initial_Schema's own conventions: snake_case `CHECK`-constrained enums, `updated_at` triggers via the existing `public.set_updated_at()`, RLS enabled with no client-facing policy on internal tables, and `-- data-safety:` markers immediately above any statement `check-migration-safety.ts` would otherwise flag.

### `20250115000000_research_pipeline_core.sql` — column and table additions

```sql
-- research_sessions: Failure_Record columns (Spec 02 Decision D20; this spec adds the columns Spec 02 deferred)
-- data-safety: backup take a snapshot of research_sessions before this migration if any production row
-- already has status = 'failed', since the UPDATE below rewrites failure_code/failed_at_status on those rows.
UPDATE public.research_sessions SET status = status WHERE false; -- placeholder ordering marker; the real
  -- backfill (Requirement 3.3) runs AFTER the two columns exist:
ALTER TABLE public.research_sessions
  ADD COLUMN failure_code text,
  ADD COLUMN failed_at_status text;
UPDATE public.research_sessions
  SET failure_code = 'internal_error', failed_at_status = 'pending'
  WHERE status = 'failed' AND failure_code IS NULL; -- 3.3: backfill before the CHECK below is added
ALTER TABLE public.research_sessions
  ADD CONSTRAINT research_sessions_failure_code_check
    CHECK (failure_code IN ('provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error')),
  ADD CONSTRAINT research_sessions_failed_at_status_check
    CHECK (failed_at_status IN ('pending', 'audience_research', 'pain_discovery', 'pain_validation',
      'market_research', 'market_gap_analysis', 'opportunity_generation', 'opportunity_evaluation', 'evidence_audit')),
  ADD CONSTRAINT research_sessions_failure_invariant_check
    CHECK ((status = 'failed' AND failure_code IS NOT NULL AND failed_at_status IS NOT NULL)
        OR (status <> 'failed' AND failure_code IS NULL AND failed_at_status IS NULL)); -- 3.2

-- research_jobs: lease, queue linkage, failure classification, bounded retries
ALTER TABLE public.research_jobs
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN message_id bigint,
  ADD COLUMN failure_code text,
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 3; -- TEMPORARY default, dropped by the next statement (ID3)
    -- The DEFAULT exists only so this ALTER is well-formed against any pre-existing rows (a fresh schema has
    -- none, but a committed migration must still work against a non-empty table). It is not part of the final schema.
ALTER TABLE public.research_jobs ALTER COLUMN max_attempts DROP DEFAULT;
    -- ID3: the final schema has NO default on research_jobs.max_attempts. Every insert must supply it explicitly
    -- (request_stage passes p_max_attempts from the validated STAGE_MAX_ATTEMPTS setting).
ALTER TABLE public.research_jobs
  ADD CONSTRAINT research_jobs_failure_code_check
    CHECK (failure_code IN ('provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error')),
  ADD CONSTRAINT research_jobs_finished_at_terminal_check
    CHECK ((state IN ('completed', 'failed', 'cancelled')) = (finished_at IS NOT NULL)),
  ADD CONSTRAINT research_jobs_lease_running_check
    CHECK ((state = 'running') = (lease_expires_at IS NOT NULL)); -- 3.4

-- research_progress: one row per session, budget counters (Requirement 3.5)
CREATE TABLE public.research_progress (
  research_session_id uuid PRIMARY KEY REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  queries_used     integer NOT NULL DEFAULT 0,
  extractions_used integer NOT NULL DEFAULT 0,
  analyses_used    integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_progress_counters_non_negative
    CHECK (queries_used >= 0 AND extractions_used >= 0 AND analyses_used >= 0)
);

-- sources: provenance and content columns (Requirement 3.6)
ALTER TABLE public.sources
  ADD COLUMN origin text,
  ADD COLUMN provider text,
  ADD COLUMN discovered_by_stage text,
  ADD COLUMN discovery_query text,
  ADD COLUMN reused_from_cache boolean NOT NULL DEFAULT false,
  ADD COLUMN extracted_content text,
  ADD COLUMN content_hash text,
  ADD COLUMN content_truncated boolean NOT NULL DEFAULT false,
  ADD COLUMN extracted_at timestamptz;
ALTER TABLE public.sources
  ADD CONSTRAINT sources_origin_check CHECK (origin IN ('search', 'extraction', 'economic_data')),
  ADD CONSTRAINT sources_source_type_check
    CHECK (source_type IN ('community', 'tech_community', 'developer_issues', 'reviews', 'web', 'official_statistics'));

-- cache tables: category and provenance columns (Requirement 3.7)
ALTER TABLE public.search_cache ADD COLUMN category text, ADD COLUMN source_type text; -- source_type nullable (INT-8)
ALTER TABLE public.extraction_cache ADD COLUMN category text, ADD COLUMN original_url text, ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.ai_analysis_cache ADD COLUMN output_schema_version text, ADD COLUMN scope_id uuid;

CREATE TABLE public.cache_metrics (
  kind text NOT NULL, day date NOT NULL, hits integer NOT NULL DEFAULT 0,
  misses integer NOT NULL DEFAULT 0, stores integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, day),
  CONSTRAINT cache_metrics_kind_check CHECK (kind IN ('search', 'extraction', 'ai_analysis')),
  CONSTRAINT cache_metrics_counters_non_negative CHECK (hits >= 0 AND misses >= 0 AND stores >= 0)
);

-- updated_at triggers, RLS enablement, and REVOKE ALL FROM anon, authenticated for every new/altered table
-- follow the Initial_Schema's own section 8/9/10 pattern exactly (research_progress and cache_metrics join
-- the existing "internal tables, never reachable through client-facing APIs" REVOKE list, Requirement 3.10).
```

### `20250115000100_research_pipeline_queue.sql` — pgmq, the Stage_Queue, and job/queue functions

```sql
CREATE EXTENSION IF NOT EXISTS pgmq SCHEMA extensions; -- ID1
SELECT pgmq.create('research_stages');
ALTER TABLE pgmq.q_research_stages ENABLE ROW LEVEL SECURITY; -- Requirement 3.8
ALTER TABLE pgmq.a_research_stages ENABLE ROW LEVEL SECURITY;
-- No GRANT to anon/authenticated on pgmq.* anywhere in this file (3.8, 22.4).

-- request_stage, read_stage_messages, claim_stage_job, complete_stage_job, fail_stage_job,
-- cancel_stage_job, requeue_stage_job: full bodies as sketched in Components and Interfaces above.
-- Each: LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''.

REVOKE ALL ON FUNCTION public.request_stage, public.read_stage_messages, public.claim_stage_job,
  public.complete_stage_job, public.fail_stage_job, public.cancel_stage_job, public.requeue_stage_job
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_stage, public.read_stage_messages, public.claim_stage_job,
  public.complete_stage_job, public.fail_stage_job, public.cancel_stage_job, public.requeue_stage_job
  TO service_role; -- Requirement 3.9, 22.4

REVOKE ALL ON TABLE public.research_progress, public.cache_metrics FROM anon, authenticated;
```

### `20250115000200_research_pipeline_cache_functions.sql` — cache get/set, locks, metrics

```sql
-- cache_get_search / cache_get_extraction / cache_get_analysis: each SELECT ... WHERE cache_key = $1
-- AND expires_at > now() (15.7, using the database clock in the same statement), then
-- UPDATE ... SET hit_count = hit_count + 1 WHERE id = <matched id> (15.8), both inside one function call.
-- cache_set_search / cache_set_extraction / cache_set_analysis: INSERT ... ON CONFLICT (cache_key) DO UPDATE
-- SET response/extracted_content/result = excluded.*, expires_at = excluded.expires_at, updated_at = now()
-- (15.9), then DELETE the CACHE_MAX_ENTRIES-exceeding rows of that table ordered by (expired first, then
-- earliest expires_at) in the same function invocation (15.14, Decision D11).

CREATE FUNCTION public.acquire_cache_lock(p_cache_key text, p_lock_owner text, p_ttl_seconds int)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.cache_locks (cache_key, lock_owner, expires_at)
  VALUES (p_cache_key, p_lock_owner, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (cache_key) DO UPDATE
    SET lock_owner = excluded.lock_owner, expires_at = excluded.expires_at
    WHERE public.cache_locks.expires_at < now() -- 16.1; verified INSERT...ON CONFLICT...WHERE semantics (see
                                                 -- "Verified platform facts" table): a false WHERE updates
                                                 -- nothing and RETURNING yields no row for that conflict.
  RETURNING true;
$$;

CREATE FUNCTION public.release_cache_lock(p_cache_key text, p_lock_owner text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.cache_locks WHERE cache_key = p_cache_key AND lock_owner = p_lock_owner; -- 16.7
$$;

CREATE FUNCTION public.record_cache_metric(p_kind text, p_event text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.cache_metrics (kind, day, hits, misses, stores)
    VALUES (p_kind, current_date,
      CASE WHEN p_event = 'hit' THEN 1 ELSE 0 END,
      CASE WHEN p_event = 'miss' THEN 1 ELSE 0 END,
      CASE WHEN p_event = 'store' THEN 1 ELSE 0 END)
  ON CONFLICT (kind, day) DO UPDATE SET
    hits = public.cache_metrics.hits + (CASE WHEN p_event = 'hit' THEN 1 ELSE 0 END),
    misses = public.cache_metrics.misses + (CASE WHEN p_event = 'miss' THEN 1 ELSE 0 END),
    stores = public.cache_metrics.stores + (CASE WHEN p_event = 'store' THEN 1 ELSE 0 END),
    updated_at = now(); -- 18.1, one atomic upsert
END; $$;

-- cache-invalidate's four modes (key/category/expired/session_analyses) are each one DELETE statement,
-- scoped to the three cache tables only, wrapped in public.invalidate_cache_by_key/_category/_expired/_session
-- functions returning a per-Cache_Kind deleted-row count (Requirement 18.5). None references sources,
-- evidence_records, claims, pain_points, or any other evidence table (18.6).

REVOKE ALL ON FUNCTION public.acquire_cache_lock, public.release_cache_lock, public.record_cache_metric,
  public.cache_get_search, public.cache_set_search, public.cache_get_extraction, public.cache_set_extraction,
  public.cache_get_analysis, public.cache_set_analysis, public.invalidate_cache_by_key,
  public.invalidate_cache_by_category, public.invalidate_cache_expired, public.invalidate_cache_by_session
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_cache_lock, public.release_cache_lock, public.record_cache_metric,
  public.cache_get_search, public.cache_set_search, public.cache_get_extraction, public.cache_set_extraction,
  public.cache_get_analysis, public.cache_set_analysis, public.invalidate_cache_by_key,
  public.invalidate_cache_by_category, public.invalidate_cache_expired, public.invalidate_cache_by_session
  TO service_role;
```

### `20250115000300_research_pipeline_budget_pool.sql` — budget reservation and the Research_Pool

```sql
CREATE FUNCTION public.reserve_budget(p_session_id uuid, p_counter text, p_limit int)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_counter = 'query' THEN
    UPDATE public.research_progress SET queries_used = queries_used + 1, updated_at = now()
      WHERE research_session_id = p_session_id AND queries_used < p_limit; -- ID5: one static branch per counter
  ELSIF p_counter = 'extraction' THEN
    UPDATE public.research_progress SET extractions_used = extractions_used + 1, updated_at = now()
      WHERE research_session_id = p_session_id AND extractions_used < p_limit;
  ELSIF p_counter = 'analysis' THEN
    UPDATE public.research_progress SET analyses_used = analyses_used + 1, updated_at = now()
      WHERE research_session_id = p_session_id AND analyses_used < p_limit;
  ELSE
    RAISE EXCEPTION 'unknown counter';
  END IF;
  RETURN FOUND; -- 12.1, 12.4: a concurrent reservation that lost the race sees FOUND = false, no partial write
END; $$;

CREATE FUNCTION public.add_pool_source(
  p_session_id uuid, p_canonical_url text, p_original_url text, p_source_type text, p_origin text,
  p_provider text, p_discovered_by_stage text, p_discovery_query text, p_reused_from_cache boolean, p_max_sources int
) RETURNS TABLE (added boolean, refused boolean, source_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_existing uuid; v_count int;
BEGIN
  SELECT id INTO v_existing FROM public.sources WHERE research_session_id = p_session_id AND canonical_url = p_canonical_url;
  IF v_existing IS NOT NULL THEN RETURN QUERY SELECT false, false, v_existing; RETURN; END IF; -- 12.5: never refuses an existing URL
  SELECT count(*) INTO v_count FROM public.sources WHERE research_session_id = p_session_id;
  IF v_count >= p_max_sources THEN RETURN QUERY SELECT false, true, NULL::uuid; RETURN; END IF; -- 12.5: refuses only a new URL at the cap
  INSERT INTO public.sources (research_session_id, url, canonical_url, source_type, origin, provider,
    discovered_by_stage, discovery_query, reused_from_cache, collected_at)
    VALUES (p_session_id, p_original_url, p_canonical_url, p_source_type, p_origin, p_provider,
      p_discovered_by_stage, p_discovery_query, p_reused_from_cache, now())
    ON CONFLICT (research_session_id, canonical_url) DO NOTHING -- 14.2: first-recorded Provenance wins a race
    RETURNING id INTO v_existing;
  RETURN QUERY SELECT true, false, v_existing;
END; $$;

CREATE FUNCTION public.attach_pool_content(p_session_id uuid, p_canonical_url text, p_text text, p_content_hash text, p_truncated boolean)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.sources SET extracted_content = p_text, content_hash = p_content_hash,
    content_truncated = p_truncated, extracted_at = now()
  WHERE research_session_id = p_session_id AND canonical_url = p_canonical_url AND extracted_content IS NULL; -- 14.5
$$;
```

### `20250115000400_research_pipeline_progress_realtime.sql` — progress publication and `realtime.messages` RLS

```sql
CREATE FUNCTION public.publish_progress_event(p_session_id uuid, p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_is_registered boolean;
BEGIN
  SELECT user_id IS NOT NULL INTO v_is_registered FROM public.research_sessions WHERE id = p_session_id;
  IF v_is_registered THEN -- 19.3: published only for a registered owner; defense-in-depth re-check
    PERFORM realtime.send(p_payload, 'progress', 'progress:' || p_session_id::text, true); -- private=true (19.4)
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public.publish_progress_event FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_progress_event TO service_role;

-- realtime.messages: RLS is already enabled by the platform. Do NOT add
--   ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
-- here — running it fails with "must be owner of table messages" and aborts this entire migration
-- transaction, including the CREATE POLICY below (INT-9; verified against current Supabase docs).
CREATE POLICY "research session owners can receive progress"
ON "realtime"."messages"
FOR SELECT
TO authenticated
USING (
  realtime.messages.extension = 'broadcast'
  AND EXISTS (
    SELECT 1 FROM public.research_sessions rs
    WHERE rs.user_id = (SELECT auth.uid())
      AND 'progress:' || rs.id::text = (SELECT realtime.topic())
  )
); -- Requirement 19.10: exactly one policy, authenticated only; no policy is defined for anon (19.10, 19.11)
```

### `20250115000500_research_pipeline_worker_schedule.sql` — conditional `pg_cron`/`pg_net` schedule

```sql
CREATE EXTENSION IF NOT EXISTS pg_cron SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net SCHEMA extensions;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'project_url')
     AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_secret') THEN
    PERFORM cron.schedule(
      'invoke-research-worker',
      '5 seconds', -- D5/D24 reference cadence; pg_cron's documented 1-59-second sub-minute syntax (verified)
      $sched$
        SELECT net.http_post(
          url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/research-worker',
          headers := jsonb_build_object('Content-Type', 'application/json',
            'x-worker-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_secret')),
          body := '{}'::jsonb, timeout_milliseconds := 5000
        );
      $sched$
    );
  ELSE
    RAISE NOTICE 'research-worker schedule skipped: Vault secrets "project_url" and/or '
      '"pipeline_worker_secret" do not exist yet. Create them, then re-run this migration''s '
      'cron.schedule block manually (see CONTRIBUTING.md).'; -- ID4: never fails the migration
  END IF;
END $$;
```

`CONTRIBUTING.md` documents the exact one-time commands (`select vault.create_secret(...)`) an operator runs against each environment before this block can schedule anything — never committed, per `security.md` §6.

### Pipeline-owned `research_jobs`/`sources`/cache column summary

| Table | New columns (this spec) | Purpose |
| --- | --- | --- |
| `research_sessions` | `failure_code`, `failed_at_status` | Spec 02's deferred Failure_Record persistence (Requirement 3.2). |
| `research_jobs` | `lease_owner`, `lease_expires_at`, `message_id`, `failure_code`, `max_attempts` | Lease ownership, pgmq linkage, failure classification, per-job retry bound. `max_attempts` is `NOT NULL` with no default in the final schema (ID3); the migration's temporary default is dropped in the same file. |
| `research_progress` (new) | `queries_used`, `extractions_used`, `analyses_used` | Budget_Enforcer counters, one row per session. |
| `sources` | `origin`, `provider`, `discovered_by_stage`, `discovery_query`, `reused_from_cache`, `extracted_content`, `content_hash`, `content_truncated`, `extracted_at` | Shared Research Pool provenance and pooled content. |
| `search_cache` | `category`, `source_type` | TTL category and Source_Type (nullable for `world_bank` rows, INT-8). |
| `extraction_cache` | `category`, `original_url`, `metadata` | TTL category, pre-canonicalization URL, provider-specific metadata. |
| `ai_analysis_cache` | `output_schema_version`, `scope_id` | Decision D9: session-scoped AI cache, never shared across sessions. |
| `cache_metrics` (new) | `kind`, `day`, `hits`, `misses`, `stores` | Daily per-Cache_Kind counters for `cache-stats`. |


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Per Decision D17, **only** the Job_Lifecycle properties (Property 1 below) use `fast-check` — this is the one area `.kiro/steering/testing.md` §12 approves for generator-based property-based testing in this spec. Every other property below follows Research Core's and Provider Integration's own precedent: an exhaustive or parametrized Vitest test over an explicit, hand-written, finite fixture list, because the relevant domains (URL rule categories, a fixed set of HTTP-shaped classification inputs, the eight Cache_Categories, the enumerated Job_State pairs) are small and fully enumerable.

### Prework reflection (redundancy pass)

- Requirement 5.8's six named invariants (absorbing terminal states, monotonic bounded `attempts`, `completed` reachable only from `running`, `finished_at` iff terminal, lease iff `running`, every state ∈ the five values) are **one** `fast-check` property with six assertions evaluated after every step of a generated event sequence, not six separate properties — they are checked against the same generated trace and splitting them would re-run the same generator six times for no added confidence.
- Requirement 5.9's exhaustive 25-pair test is kept as its own property (Property 2), separate from Property 1, because it checks a different thing: `canTransition`'s pair-level table, independent of `attempts`/lease preconditions, which the generator-based property does not exercise exhaustively (a generator samples sequences; it does not guarantee every one of the 25 ordered pairs is attempted from every reachable state).
- The capped-insert, ownership-change, and status-update "exactly one of N concurrent calls applies" properties already exist in `research-core/design.md` (its Properties 5, 6, 7) for the Spec 02 repository Ports; this spec does **not** restate them for `conditionalUpdateStatus`/`conditionalChangeOwner` (unchanged Ports). It adds the equivalent property once for each **new** conditional database function this spec introduces (`request_stage`'s capped-by-idempotence insert, `claim_stage_job`'s single-claim guarantee, `acquire_cache_lock`'s single-acquisition guarantee, `reserve_budget`'s capped reservation) as Properties 3–6, run against real concurrent database connections per the "Verified platform facts" table, not the in-memory doubles.
- The URL_Canonicalizer's idempotence and equivalence-class properties (Requirement 13.7, 13.8) mirror `research-core/design.md`'s treatment of finite-domain rules: kept as two properties (7, 8) over one fixed fixture list each, not combined, because idempotence and equivalence are different claims about different input shapes (one URL vs. a pair of URLs).
- Requirement 15.5's "two parameter sets differing in any listed parameter produce different Cache_Keys" and Requirement 2.4/2.5's cross-field env validation are kept as their own properties (9, 10) rather than folded into the general env-rejection property, because they are cross-field claims (two values compared to each other), not single-field boundary claims.

### Property 1: The Job_Lifecycle's invariants hold for every generated event sequence

This is the one property implemented with `fast-check` rather than an exhaustive fixture list (Decision D17). For all sequences of `JobEvent` values generated by `fast-check` (claim/lease_takeover with arbitrary lease owners, complete, schedule_retry, fail with an arbitrary `FailureCode`, cancel; `maxAttempts` generated in `[1, 5]`; `now` advancing by a generated non-negative offset before each event), applying them one at a time with `applyJobEvent` starting from `{ state: "queued", attempts: 0, maxAttempts, leaseOwner: null, leaseExpiresAt: null, finishedAt: null, failureCode: null }` SHALL, after every step, satisfy: once a `JobSnapshot`'s `state` is `completed`, `failed`, or `cancelled`, no later event in the sequence changes it; `attempts` never decreases and never exceeds `maxAttempts`; `state === "completed"` is reached only immediately after a step whose *previous* state was `running`; `finishedAt !== null` if and only if `state` is terminal; `leaseOwner !== null` if and only if `state === "running"`; and `state` is always one of the five `JOB_STATES` values.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6, 5.7, 5.8**

Implementation: `fast-check@4.11.0`, configured with `numRuns: 100` minimum per the workflow's PBT configuration rule, run under Vitest exactly like every other test in this repository (not a separate `Deno.test` file — `fast-check` is imported as an ordinary `npm`-resolved Node dependency inside a `.test.ts` file collected by the existing `vitest.config.mjs` include glob). A failing run's thrown error and its reported `seed`/`path` are logged by `fast-check` itself; the test asserts no counterexample exists, so a regression surfaces as a normal Vitest failure with the reproducing seed in its output.

```ts
// Feature: research-pipeline, Property 1: the Job_Lifecycle's invariants hold for every generated event sequence
```

### Property 2: `canTransition` permits exactly the eight documented pairs over all 25 ordered `JobState` pairs

For all 25 ordered pairs of `JobState` values, `canTransition(from, to)` returns `true` if and only if the pair is one of: `queued→running`, `running→running`, `running→completed`, `running→queued`, `running→failed`, `queued→failed`, `queued→cancelled`, `running→cancelled` — eight pairs, not six, because `queued→cancelled` and `running→cancelled` are both permitted (Requirement 5.2's "`queued` or `running` to `cancelled`" is two pairs) — and every other pair, including every pair whose `from` is `completed`, `failed`, or `cancelled`, returns `false`.

**Validates: Requirements 5.2, 5.3, 5.9**

### Property 3: `request_stage` is idempotent and exactly-once under N concurrent callers

For all N concurrent `request_stage` calls (via separate database connections) for the same session and stage, exactly one call observes `applied: true` with a non-null `message_id`, the remaining N−1 observe `applied: false`, exactly one row exists in `research_jobs` for that `(session, stage)` pair, and exactly one message exists in the Stage_Queue for it.

**Validates: Requirements 6.2, 6.3, 6.4, 6.5, 23.11**

### Property 4: `claim_stage_job` grants the lease to exactly one of N concurrent claimants

For all N concurrent `claim_stage_job` calls (via separate database connections, distinct lease owner tokens) against one `queued` Research_Job, exactly one call observes `applied: true`, and the research_jobs row ends with `state = 'running'`, `attempts = 1`, and `lease_owner` equal to that one winning caller's token.

**Validates: Requirements 7.2, 23.11**

### Property 5: `acquire_cache_lock` grants the lock to exactly one of N concurrent acquirers, and a crashed holder's expired lock is recoverable

For all N concurrent `acquire_cache_lock` calls for one `cache_key` with no pre-existing row, exactly one call returns `true`. For an existing lock row whose `expires_at` is in the past (simulating a crashed holder), a subsequent `acquire_cache_lock` call for the same key with a new owner token returns `true` and overwrites `lock_owner`/`expires_at`; for an existing lock row whose `expires_at` is in the future, every concurrent call returns `false` and the row's `lock_owner` is unchanged.

**Validates: Requirements 16.1, 16.9, 23.9**

### Property 6: `reserve_budget` grants exactly `limit` of N concurrent reservations

For all N greater than a configured `limit`, N concurrent `reserve_budget` calls for one session and one counter (each of `query`, `extraction`, `analysis` in its own run) result in exactly `limit` calls returning `true` and `N − limit` returning `false`, and the stored counter equals `limit` afterward, never more.

**Validates: Requirements 12.1, 12.4, 23.10**

### Property 7: `canonicalizeUrl` is idempotent

For all URLs in a fixed fixture list accepted by `canonicalizeUrl` (covering every rule in Requirement 13.3–13.5: mixed-case scheme/host, a default port, a fragment, an empty query, tracking parameters mixed with ordinary ones, out-of-order parameters, dot segments, a trailing slash, lowercase percent-encoding, and a bare root path), canonicalizing the result a second time returns the identical string.

**Validates: Requirements 13.7**

### Property 8: `canonicalizeUrl` maps every member of an equivalence class to the same canonical form

For all pairs of URLs in a fixed fixture list of equivalence-class pairs (differing only in tracking parameters, fragment, scheme/host case, default port, or query parameter order, per Requirement 13.8) `canonicalizeUrl` returns the same canonical string for both members of each pair; for all pairs in a fixed fixture list of **non**-equivalent URLs (differing in path, a non-default port, a non-tracking query parameter, or a `www.` prefix) it returns different canonical strings.

**Validates: Requirements 13.8, 13.6**

### Property 9: each Cache_Key builder treats every listed parameter as key material

For all base parameter sets (one per builder: search, extraction, analysis) and, for each builder, one varied value per parameter the Requirement 15.2/15.3/15.4 formula lists, `buildSearchCacheKey`/`buildExtractionCacheKey`/`buildAnalysisCacheKey` return a different key than the base set's key for every single-parameter variation, and the same key when called twice with identical input (including after a JSON round-trip of the input object, confirming canonical-JSON key-order independence per Requirement 15.5).

**Validates: Requirements 15.2, 15.3, 15.4, 15.5**

### Property 10: `PipelineEnvSchema`'s cross-field checks reject exactly the documented boundary violations

For all raw environment fixtures varying `PIPELINE_WORKER_BUDGET_MS` against `STAGE_LEASE_SECONDS * 1000` (equal, one less, one more), `STAGE_RETRY_MAX_DELAY_SECONDS` against `STAGE_RETRY_BASE_DELAY_SECONDS` (equal, less, more), and `SESSION_STALL_TIMEOUT_SECONDS` against `STAGE_LEASE_SECONDS` (equal, less, more), `PipelineEnvSchema.safeParse` succeeds exactly for the fixtures this design's three `.refine` conditions permit and fails, naming both variables, for every other fixture.

**Validates: Requirements 2.4, 2.5**

Each non-`fast-check` property above is implemented as a single parametrized/exhaustive Vitest test, tagged:

```ts
// Feature: research-pipeline, Property 4: claim_stage_job grants the lease to exactly one of N concurrent claimants
```


## Error Handling

### Failure classification (Requirement 10.5)

The Stage_Runner's `catch` block (sketched under "Application Layer: the Stage_Runner" above) classifies every thrown value through one total function:

```ts
function classifyStageFailure(error: unknown): { readonly code: FailureCode; readonly retryable: boolean; readonly retryAfterSeconds?: number } {
  if (error instanceof ProviderError) { // Spec 03
    return { code: providerErrorToFailureCode(error.code), retryable: error.retryable, retryAfterSeconds: error.retryAfterSeconds };
  }
  if (error instanceof BudgetExceededError) return { code: "limit_exceeded", retryable: false };
  if (error instanceof CacheWaitTimeoutError) return { code: "timeout", retryable: true };
  if (error instanceof StageTimeoutError) return { code: "timeout", retryable: true }; // thrown when abortSignal fires (7.6)
  return { code: "internal_error", retryable: false }; // every other error: no retry, fails the job (10.3)
}
```

This is the one place `providerErrorToFailureCode` (Spec 03) is called from pipeline code, keeping the Failure_Code mapping defined exactly once across both specs.

### Retry bookkeeping (Requirement 10.1, 10.2, 10.7)

```ts
function applyRetryPolicy(error: unknown, ctx: RetryContext, deps: RunStageJobDeps): Promise<RunStageJobResult> {
  const { code, retryable, retryAfterSeconds } = classifyStageFailure(error);
  if (retryable && ctx.attempt < deps.settings.stageMaxAttempts) {
    const computed = Math.min(deps.settings.stageRetryMaxDelaySeconds,
      deps.settings.stageRetryBaseDelaySeconds * 2 ** (ctx.attempt - 1));
    const delaySeconds = Math.min(deps.settings.stageRetryMaxDelaySeconds,
      retryAfterSeconds !== undefined ? Math.max(retryAfterSeconds, computed) : computed); // 10.2
    return deps.requeueJob(ctx.jobId, ctx.messageId, ctx.leaseOwner, delaySeconds).then(() => "retried" as const);
  }
  return deps.failJob(ctx.jobId, ctx.leaseOwner, code)
    .then(() => deps.fail(ctx.sessionId, code, SYSTEM_PRINCIPAL))
    .then((outcome) => { // 10.8: already_terminal is success, not a second error
      return "failed" as const;
    });
}
```

`requeueJob`/`failJob` persist the retry/failure outcome through the conditional `requeue_stage_job`/`fail_stage_job` functions keyed on `(jobId, leaseOwner)` (Requirement 10.9), so a duplicate delivery racing the same failure cannot apply either bookkeeping step twice; the retry state (`attempts`, which `claim_stage_job` already incremented on this attempt) survives a worker restart because it lives in `research_jobs`, not in the worker process (Requirement 10.7).

### Exhaustive error table

| Situation | Failure_Code | Retried? | Who raises/classifies it |
| --- | --- | --- | --- |
| `ProviderError` with `retryable: true` (Spec 03: `RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, `UNAVAILABLE`) | via `providerErrorToFailureCode` | Yes, until `max_attempts` | `classifyStageFailure` |
| `ProviderError` with `retryable: false` (Spec 03: `INVALID_REQUEST`, `AUTHENTICATION_FAILED`, `QUOTA_EXCEEDED`, `RESPONSE_TOO_LARGE`, `INVALID_RESPONSE`, `INVALID_OUTPUT`, `CONTENT_BLOCKED`, `UNSAFE_URL`) | via `providerErrorToFailureCode` | No | `classifyStageFailure` |
| `BudgetExceededError` | `limit_exceeded` | No | `classifyStageFailure` |
| `CacheWaitTimeoutError` | `timeout` | Yes, until `max_attempts` | `classifyStageFailure` |
| Worker-invocation abort (`abortSignal` fires at `PIPELINE_WORKER_BUDGET_MS`) | `timeout` | Yes, until `max_attempts` | `classifyStageFailure` |
| No `StageHandler` registered for the requested stage | `internal_error` | No (fails closed immediately, Decision D9/D29) | `runStageJob`, before calling any handler |
| Any other thrown value (programmer error, unexpected exception) | `internal_error` | No | `classifyStageFailure`'s fallback branch |
| `claim_stage_job` reason `ATTEMPTS_EXHAUSTED` (claim or lease-takeover would exceed `max_attempts`) | `timeout` | No — the Recovery_Sweep (expired-lease pass) or the worker's own claim path calls `fail_stage_job` directly | Requirement 5.4, 11.2 |
| Internal_Secret missing or mismatched on `research-worker`/`cache-stats`/`cache-invalidate` | n/a — `403 FORBIDDEN`, no database operation | n/a | Route-level, before any use case runs (Requirement 21.1–21.3) |
| Malformed/adversarial Stage_Message (schema failure, unrecognized `schemaVersion`, references no existing job) | n/a — archived, not retried, not failed | n/a | Requirement 7.5, 22.1 |

A failed stage never marks the Research_Session `completed` (Requirement 22.9): the only path to `completed` is `AdvanceResearchSession` from `evidence_audit`, which the Stage_Runner calls only after that stage's Research_Job is itself `completed` (Requirement 8.6–8.9), and `fail_stage_job`/`FailResearchSession` are called instead whenever classification above does not retry.


## Testing Strategy

Mapped onto `.kiro/steering/testing.md`'s own section numbers, since this spec's acceptance criteria (Requirement 23) echo them directly.

### §7 Research Pipeline Testing (unit + end-to-end over In_Memory_Doubles)

- **Job_Lifecycle**: Property 1 (`fast-check`) plus Property 2 (exhaustive pairs) plus unit tests for each individual `JobEvent` branch's preconditions (`ATTEMPTS_EXHAUSTED`, `LEASE_NOT_EXPIRED`).
- **Stage_Runner** (`run-stage-job.test.ts`): the first-stage entry (Requirement 8.3, asserting `AdvanceResearchSession` is called exactly once even though Spec 02's `CreateResearchSession` already requested `audience_research` once — the `UNIQUE` constraint behind `request_stage` absorbs the duplicate, Decision D6); the stale-message cancellation path (8.2, 8.4); the missing-handler fail-closed path (9.4); the `continue` outcome re-queuing without advancing (8.15); ordering across all eight stages end-to-end with the no-op test handler (Requirement 23.3), asserting `research_jobs` state per stage, final `completed` status, and the `ProgressView` sequence along the way.
- **Retry_Policy**: computed delay at each `attempts` value against `STAGE_RETRY_BASE_DELAY_SECONDS`/`_MAX_DELAY_SECONDS`, the `retryAfterSeconds`-takes-precedence rule, and non-retry for each non-retryable classification (Requirement 23.4).
- **Recovery_Sweep**: each of the five repair passes individually, plus the idempotent-second-run assertion (Requirement 11.10, 23.7) and the three interrupted-execution scenarios Requirement 23.7 names (crash after claim, after handler completion and before advance, after advance and before the next request) simulated by seeding the In_Memory_Doubles into the exact intermediate state each crash point would leave.
- **URL_Canonicalizer**, **Cache_Key builders**, **Cache_Manager**, **Facades**, **Research_Pool**, **Budget_Enforcer**, **Concurrency_Limiter**, **Progress_Reporter**: unit tests beside each module, using the Spec 03 In_Memory_Provider_Doubles for every Facade test (never a real adapter, never the network, per the dependency note in `requirements.md`'s Introduction).
- **Duplicate-delivery tests** (Requirement 23.5): the same `StageQueueMessage` delivered to `runStageJob` sequentially and via `Promise.all`, asserting exactly one handler execution, one `AdvanceResearchSession` call, and one next-stage `requestStage` call — backed by the in-memory `StageQueueGateway`/`JobRepository` doubles' own synchronous-compare-and-swap discipline (the same technique `research-core/design.md` established for its repository double).
- **Stale-message tests** (Requirement 23.6): a message for a stage that no longer matches the stored status; a message for an already-`failed` session; the first-stage double-request case (shared with the Stage_Runner tests above).

### §8 Cache Testing

Key consistency and per-parameter separation (Property 9); hit/miss/TTL expiry with the injected `Clock` (not a real timer); manual invalidation per mode via the in-memory `CacheProvider` double's own invalidation methods; rejection of a failed or incomplete response (the Cache_Manager's `fetcher` throwing before `cache.set` is ever reached); hit-count increments; `CACHE_ENABLED=false` bypassing every cache operation; `CACHE_REFRESH_ENABLED` true/false; `CACHE_MAX_ENTRIES` eviction (database test only — the in-memory double does not model row-count eviction, since that behavior is specific to `SupabaseCacheProvider`'s SQL); no AI-analysis sharing across two different `scope_id` values; schema re-validation of a cached value that no longer matches the current request's schema.

### §9 Research Pipeline / Job Testing (database tests, `supabase/tests/db/`)

- `research-pipeline-constraints.test.ts`: every new `CHECK` constraint (failure invariant on both tables, `research_jobs` lease/finished-at pairing), the `research_jobs_session_stage_unique` reuse (INT-3), the migration backfill against a pre-existing `failed` row (Requirement 3.3), and schema drift/safety per `pnpm check:schema`/`check:migrations`.
- `research-pipeline-concurrency.test.ts`: Properties 3–6 above, each driven by `Promise.all` across **separate `pg.Client` connections** (not separate JS promises on one connection — the claim in each property is about PostgreSQL's own row-level locking), plus the dedup-lock scenarios of Requirement 23.9 (N identical concurrent requests cause exactly one external call via a scripted `fetcher`, a waiting caller receives the result, a lock holder's failure releases the lock for the next caller, an expired lock is recoverable, a wait timeout performs no external call).
- `research-pipeline-privileges.test.ts`: `anon`/`authenticated` cannot `SELECT` from `pgmq.q_research_stages`/`pgmq.a_research_stages` or execute any pipeline `SECURITY DEFINER` function (Requirement 22.4), using `runAsRole`/`captureErrorAsRole` (existing `supabase/tests/db/helpers.ts`).
- `research-pipeline-cache-evidence.test.ts`: extends the existing Property 3 (`cache-evidence.test.ts`) to assert every invalidation mode (`key`, `category`, `expired`, `session_analyses`) leaves every evidence-chain and `sources`/Pool_Source row untouched (Requirement 18.6).
- `research-pipeline-realtime-rls.test.ts`: confirms `pg_class.relrowsecurity` is already `true` for `realtime.messages` (INT-9, asserting the platform default, never a change this migration made) and that the one `CREATE POLICY` grants a registered owner's `authenticated` role access to its own `progress:<id>` topic row while denying every other authenticated user and every anonymous caller (Requirement 23.16).

### §10 Security Testing

Route authentication/authorization matrix for all five routes (Requirement 23.12): owner, a different registered user, a different anonymous session, an expired Anonymous_Credential, no credential, a wrong Internal_Secret, a missing Internal_Secret, and a valid *user* Supabase Auth token presented to `research-worker`/`cache-stats`/`cache-invalidate` (must be ignored per Requirement 21.4, not accepted as authorization); the `404` equivalence of Requirement 20.7 for `research-status`; absence of credentials, hashes, secrets, Progress_Topics, and stack traces in every response body and log line (reusing the serialization-safety test pattern from `research-core/design.md` and `provider-integration/design.md`, extended to `ProgressView`, the five routes' responses, and the Stage_Message schema's rejection path).

### §11 Reliability and Failure Testing

Spec 03 provider unavailability (via the In_Memory_Provider_Doubles' injectable `ProviderError`s, never a real network call), queue processing failures (a `request_stage` call whose `pgmq.send` is simulated to fail — tested at the database level since the function itself cannot be mocked from JS), interrupted research execution (the three crash points under Recovery_Sweep above), cache lock expiration and recovery (Property 5), and partial-persistence failure (the dedicated test `StageHandler` that writes one Pool_Source then throws, asserting that source survives the failed attempt and is still present after the stage eventually succeeds on retry — INT-10).

### Hermetic default suite

`pnpm test` (the default Vitest run) touches no network, no database, and no provider credential: every Facade test uses the Spec 03 In_Memory_Provider_Doubles, every repository/queue/cache test uses this spec's own In_Memory_Doubles, and `vitest.setup.mjs`'s existing `fetch` guard and credential-deletion list already cover every new test path under `supabase/functions/research/**/*.test.ts` and `supabase/functions/{research-create,research-status,research-worker,cache-stats,cache-invalidate}/**/*.test.ts` (the latter added to `vitest.config.mjs`'s `include` array by this spec, following the existing `supabase/functions/health/*.test.ts` precedent). `pnpm test:db` is the only command that opens a real connection, gated by the existing `assertSafeDatabaseTarget`/`run-db-tests.mjs` local-or-isolated check; CI sets `DB_TESTS_REQUIRED=1` exactly as it already does for Spec 01/02's database tests.

### Fixtures

New reusable fixtures (Decision D13 of `testing.md`'s own fixture rule): a `StageMessage` fixture set (valid, unrecognized `schemaVersion`, missing field, wrong type); a `ProviderError`-per-code fixture set reused from Spec 03's own fixtures where possible; a URL equivalence-class fixture list (shared by Properties 7 and 8); a `research_jobs`/`research_sessions` seed builder extending `supabase/tests/db/helpers.ts`'s existing `seedResearchChain`, adding the lease/failure columns this spec introduces rather than duplicating the seeding logic.

## Requirements Traceability

| Requirement | Design section(s) |
| --- | --- |
| 1 (Location, Layering) | Architecture: Layout, Layering; "Architecture_Test additions" |
| 2 (Pipeline Configuration) | `packages/contracts/src/pipeline-env.ts`; Property 10 |
| 3 (Database Migrations) | Data Models (all six migration files) |
| 4 (Supabase Repositories) | Infrastructure: Supabase repositories; `JobRepository` Port |
| 5 (Job Lifecycle) | `domain/job-lifecycle.ts`; Property 1, Property 2 |
| 6 (Queue Integration and Scheduling) | `request_stage`; "Request-stage flow" sequence diagram; Property 3 |
| 7 (Worker Consumption, Leases) | `read_stage_messages`/`claim_stage_job`; "Worker invocation" sequence diagram; Property 4 |
| 8 (Stage Runner and Orchestration) | `application/use-cases/run-stage-job.ts`; "First-stage entry and the completion non-atomic gap" |
| 9 (Stage Handler Contract and Registry) | `application/ports/stage-handler.ts`; `handler-registry.ts`; INT-5, INT-10 |
| 10 (Retries and Failure Classification) | Error Handling: Failure classification, Retry bookkeeping |
| 11 (Recovery of Interrupted Execution) | `application/use-cases/run-recovery-sweep.ts` |
| 12 (Concurrency Control and Limits) | `budget-enforcer.ts`, `concurrency-limiter.ts`, `reserve_budget`; Property 6 |
| 13 (URL Canonicalization) | `domain/url-canonicalizer.ts`; Property 7, Property 8 |
| 14 (Shared Research Pool) | `application/ports/research-pool.ts`; `add_pool_source`/`attach_pool_content` |
| 15 (Cache Provider, Keys, Expiry) | `application/ports/cache-provider.ts`; `cache/cache-key.ts`, `cache/cache-category.ts`; Property 9 |
| 16 (Request Deduplication and Locks) | `cache/cache-manager.ts`; `acquire_cache_lock`/`release_cache_lock`; Property 5 |
| 17 (Cache Facades) | `application/facades/*` |
| 18 (Cache Metrics, Stats, Invalidation) | `record_cache_metric`; `cache-stats`/`cache-invalidate` routes; migration invalidation functions |
| 19 (Progress Data and Realtime) | `progress-view.ts`; `supabase-progress-reporter.ts`; `publish_progress_event`; `realtime.messages` policy; INT-9 |
| 20 (`research-create`/`research-status`) | Edge Function routes |
| 21 (`research-worker`/`cache-stats`/`cache-invalidate`) | Edge Function routes; `timingSafeEqual` |
| 22 (Security of Jobs, Queue, Persistence) | ID1, ID2; grants in every migration file; Error Handling table |
| 23 (Testing) | Testing Strategy (§7–§11 mapping) |
| 24 (Documentation) | Tooling and repository edits (below) |
| 25 (Completion Criteria) | Entire document; Testing Strategy's hermetic-suite note |

## Tooling and repository edits this spec makes

- **`vitest.config.mjs`**: add `supabase/functions/{research-create,research-status,research-worker,cache-stats,cache-invalidate}/**/*.test.ts` to `test.include`.
- **`vitest.db.config.mjs`**: unaffected (`supabase/tests/db/**/*.test.ts` already matches the five new files).
- **`package.json`**: add `fast-check` as a root `devDependency` (Decision D17, Requirement 1.8) — the only new dependency this spec introduces anywhere in the workspace.
- **`supabase/config.toml`**: add `[functions.research-create]`/`research-status` with `verify_jwt = true` and `[functions.research-worker]`/`cache-stats`/`cache-invalidate` with `verify_jwt = false`, each with a one-line comment naming the Internal_Secret that actually authorizes it (Requirement 21.9, 24.3).
- **`.env.example`**: a new subsection documenting every `PipelineEnvSchema` variable with its reference value, placed after the existing `--- Cache ---` section (Requirement 2.8, 24.2).
- **`CONTRIBUTING.md`**: a new "Research Pipeline" subsection — directory layout, the job/queue/cache flow, the five routes and their authorization, how to run `pnpm vitest run supabase/functions/research` (already covers the new tests) and `pnpm test:db`, the one-time Vault secret commands for the worker schedule (ID4), and the explicit scope boundary: Spec 05 owns the real `StageHandler`s, and a production deployment with none registered fails every session closed (Requirement 24.4, Decision D9).
- **No new workspace package** (minimal-architecture rule): `packages/contracts` and `supabase/functions/research/` gain files; five new Edge Function directories are added under `supabase/functions/`, matching the existing `health/` precedent exactly.
