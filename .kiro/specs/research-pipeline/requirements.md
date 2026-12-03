# Requirements Document

## Introduction

This document defines Spec 04 (Research Pipeline) of the Problem Hunter roadmap. The Research Pipeline is the execution infrastructure that runs a research session through its eight stages as controlled, recoverable, bounded jobs, and that avoids unnecessary external API consumption. It delivers:

- Research job management: the `research_jobs` table, an explicit Job_Lifecycle, idempotent processing, and tolerance of duplicate delivery.
- Supabase Queues (pgmq) integration and the `QueueStageScheduler`, the first implementation of the Spec 02 `StageScheduler` Port.
- The Stage_Worker Edge Function: bounded execution, leases, controlled concurrency, bounded retries with backoff, failure classification to the Spec 02 Failure_Codes, and recovery of interrupted execution.
- The Stage_Runner, which re-reads the stored session status before executing a requested stage, enters the first stage, and advances the session only after the stage result is persisted.
- The Stage_Handler contract, a Handler_Registry, and test handlers. Spec 05 supplies the real handlers (the four agents).
- The cache layer: the `CacheProvider` Port, `SupabaseCacheProvider`, the Cache_Manager, the Search Cache, the Extraction Cache, the AI Analysis Cache, TTL by category, request deduplication through PostgreSQL locks, basic metrics, and backend-only invalidation.
- Cache facades that wrap the Spec 03 Provider_Ports so that agents receive caching, budget enforcement, and Shared Research Pool registration without calling a provider directly.
- URL canonicalization, the session-scoped Shared Research Pool, and the Budget_Enforcer for the `standard` Scope_Limits.
- Progress data and its publication through Supabase Realtime, with an explicit decision for anonymous visitors.
- Five Edge Function routes: `research-create`, `research-status`, the stage worker, `cache-stats`, and `cache-invalidate`.
- Supabase implementations of the Spec 02 repository Ports, migrations, a Zod environment schema, and the first property-based tests (job state transitions only).

The Research Pipeline builds on Foundation (Spec 01), Research Core (Spec 02), and Provider Integration (Spec 03). It reuses the Contracts_Package, the Research_Core layout at `supabase/functions/research/` (`domain/`, `application/`, `infra/`, `testing/`, `mod.ts`, `deno.json`), the Port_Contract_Suite convention, the Architecture_Test, the database test setup (`pnpm test:db`), and the migration drift and safety checks.

**Dependency on Spec 03.** Spec 03 is documented and may not be implemented when Spec 04 work starts. The Research Pipeline depends only on the Spec 03 Provider_Port interfaces, the normalized value schemas, `ProviderError`, and the In_Memory_Provider_Doubles. Every automated test of this spec uses those doubles, never a real adapter and never the network.

**Out of scope (owned by other specs):**

- The four agents, their prompts and prompt versions, query generation, the Evidence Registry, claims, market gaps, opportunities, and audit (Spec 05). This spec ships no real Stage_Handler.
- The result-reading routes (`research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, `opportunity-audit`) (Spec 05), and the routes `research-save`, `generate-specification`, and `export-kiro-spec` (Spec 06).
- User interface and the subscription code of the Web_App (Spec 06).
- Row Level Security policies for client table access, rate limiting of public routes, usage quotas, and verification of SSRF and prompt-injection hardening (Spec 07). This spec still enforces authorization on its own five routes.
- A direct server-side fetch of external URLs. Extraction stays provider-managed (Spec 03 Decision D5).

Security, validation, and testing are part of this spec, as `.kiro/steering/spec-roadmap.md` requires. Decisions D1 to D29 at the end of this document record the choices that shape the requirements.

## Glossary

- **Research_Pipeline**: The jobs, queue integration, worker, runner, cache layer, facades, Shared Research Pool, progress publication, routes, repositories, migrations, and tests delivered by this spec.
- **Research_Core**: The code delivered by Spec 02 at `supabase/functions/research/`.
- **Provider_Integration**: The Ports, adapters, and doubles delivered by Spec 03.
- **Provider_Port**: One of `LLMProvider`, `SearchProvider`, `ExtractionProvider`, and `EconomicDataProvider`.
- **Provider_Error**: The normalized error of Spec 03 with a Provider_Error_Code, a retryable flag, and an optional `retryAfterSeconds`.
- **Domain_Layer**, **Application_Layer**, **Contracts_Package**, **Port**, **Principal**, **System_Principal**, **Session_Status**, **Research_Stage**, **Active_Status**, **Terminal_Status**, **Failure_Code**, **Failure_Record**, **Scope_Limits**, **Port_Contract_Suite**, **In_Memory_Double**, **Architecture_Test**, **Quality_Check**: As defined by Specs 01 to 03.
- **Research_Session**: The Research_Core aggregate that represents one research run.
- **Research_Job**: The persistent record of the execution of one Research_Stage of one Research_Session, stored in `research_jobs`, unique per session and stage.
- **Job_State**: One of `queued`, `running`, `completed`, `failed`, `cancelled`.
- **Job_Lifecycle**: The pure state machine over Job_State values defined in Requirement 5.
- **Terminal_Job_State**: `completed`, `failed`, or `cancelled`.
- **Stage_Queue**: The pgmq queue named `research_stages`.
- **Stage_Message**: The JSON message in the Stage_Queue. It carries a session identifier, a Research_Stage, and a Schema_Version, and nothing else (Decisions D2, D25).
- **Schema_Version**: The integer `schemaVersion` field of a Stage_Message that identifies the message shape the Stage_Worker must use to process it; an unrecognized value causes the message to be archived unprocessed (Decision D25).
- **QueueStageScheduler**: The implementation of the `StageScheduler` Port that registers a Research_Job and publishes a Stage_Message in one atomic database operation.
- **Stage_Worker**: The Edge Function `research-worker` that consumes Stage_Messages, runs the Recovery_Sweep, and executes stages through the Stage_Runner.
- **Stage_Runner**: The Application_Layer function that executes one claimed Research_Job.
- **Lease**: The time-limited right of one worker invocation to execute one Research_Job, recorded as a lease owner and a lease expiry on the Research_Job.
- **Visibility_Timeout**: The pgmq period during which a read Stage_Message is hidden from other consumers.
- **Stage_Handler**: The Port that executes the work of one Research_Stage and returns a Stage_Outcome (Requirement 9).
- **Stage_Outcome**: The result a Stage_Handler returns from `execute`: `completed`, meaning every output of the stage is persisted, or `continue`, meaning the stage needs another worker invocation to finish and any progress already persisted stands (Decision D26). A thrown error or a rejected promise is not a Stage_Outcome and is classified as a failure under Requirement 10.
- **Handler_Registry**: The map from each Research_Stage to its Stage_Handler.
- **Stage_Context**: The input a Stage_Handler receives: session identifier, Research_Configuration, Scope_Limits, abort signal, attempt number, and the Stage_Services.
- **Stage_Services**: The set of facades, the Research_Pool, the Concurrency_Limiter, and the Progress_Reporter that a Stage_Handler may use. A Stage_Handler receives no raw Provider_Port.
- **Retry_Policy**: The rule that decides whether a failed attempt is retried, and after which delay (Requirement 10).
- **Recovery_Sweep**: The operation that repairs interrupted or inconsistent execution (Requirement 11).
- **Cache_Kind**: One of `search`, `extraction`, `ai_analysis`.
- **Cache_Category**: A named expiry class of a Cache_Kind (Decision D10).
- **Cache_Key**: The SHA-256 hash, in lowercase hexadecimal, of the canonical JSON of the parameters that affect a cached result (Requirement 15).
- **Cache_Provider**: The Application_Layer Port for keyed cache storage.
- **SupabaseCacheProvider**: The `Cache_Provider` implementation over the cache tables of PostgreSQL.
- **Cache_Manager**: The Application_Layer component that applies the cache policies, deduplication, metrics, and the CACHE_ENABLED and CACHE_REFRESH_ENABLED settings.
- **Cache_Lock**: A row of `cache_locks` that grants one holder the right to perform one external operation for one Cache_Key.
- **Facade**: A Stage_Services member that implements the contract of one Provider_Port (or the analysis contract of Requirement 17) on top of the Cache_Manager, the Budget_Enforcer, and the Research_Pool: the Search_Facade, the Extraction_Facade, the Analysis_Facade, and the Economic_Data_Facade.
- **Analysis_Descriptor**: The caller-supplied identification of an LLM analysis: agent type, prompt version, and output schema version.
- **URL_Canonicalizer**: The pure function that maps a URL to its canonical form (Requirement 13).
- **Research_Pool**: The Shared Research Pool: the session-scoped set of Pool_Sources stored in `sources`.
- **Pool_Source**: One row of `sources` for one canonical URL in one Research_Session, with provenance and optional extracted content.
- **Provenance**: The recorded origin of a Pool_Source: origin kind, provider, discovering stage, discovery query, and the reused-from-cache marker.
- **Budget_Enforcer**: The Application_Layer component that enforces the Scope_Limits for maximum queries, extractions, analyses, and sources of one Research_Session.
- **Concurrency_Limiter**: The component that limits the number of simultaneous provider operations of one Stage_Handler to the maximum concurrency of the Scope_Limits.
- **Progress_View**: The Contracts_Package schema of the user-facing progress of a Research_Session (Requirement 19).
- **Progress_Event**: The message published to Realtime when the Progress_View changes.
- **Progress_Topic**: The private Realtime topic of one Research_Session, authorized by a Row Level Security policy on `realtime.messages` that matches `auth.uid()` to the session owner (Decision D23). Only a registered owner receives a Progress_Topic; an anonymous visitor has none and reads progress by polling `research-status`.
- **Progress_Reporter**: The Port through which the Stage_Runner and Facades record counters and publish Progress_Events.
- **Internal_Secret**: A server-side shared secret that authorizes a non-user caller of an Edge Function route: the worker secret or the cache administration secret.
- **Cache_Admin_Routes**: The routes `cache-stats` and `cache-invalidate`.
- **Pipeline_Env_Schema**: The Zod schema in the Contracts_Package that validates the environment variables of Requirement 2.
- **Property_Test**: A test that checks an invariant over generated inputs with the property-based testing library of Decision D17.

## Requirements

### Requirement 1: Location, Layering, and Dependencies

**User Story:** As a maintainer, I want the pipeline placed inside the existing Research_Core structure with the same layer rules, so that business rules stay independent of Supabase and the agents of Spec 05 depend on interfaces only.

#### Acceptance Criteria

1. THE Research_Pipeline SHALL place pure job and canonicalization logic in `supabase/functions/research/domain/`, Ports, use of Ports, the Stage_Runner, the Cache_Manager, the Facades, the Research_Pool, and the Budget_Enforcer in `supabase/functions/research/application/`, and Supabase, pgmq, and Realtime implementations in `supabase/functions/research/infra/` (Decision D1).
2. THE Domain_Layer and THE Application_Layer SHALL import no module from `infra/`, `testing/`, a Supabase client library, a Node.js built-in module, or the `Deno` namespace.
3. THE Research_Pipeline SHALL place the Edge Function entry points in `supabase/functions/research-create/`, `supabase/functions/research-status/`, `supabase/functions/research-worker/`, `supabase/functions/cache-stats/`, and `supabase/functions/cache-invalidate/`, each containing only request parsing, authentication, authorization, response serialization, and composition of Research_Core factories.
4. THE Research_Pipeline SHALL reach provider operations from Stage_Handlers only through the Facades of the Stage_Services, AND THE Stage_Context SHALL expose no raw Provider_Port and no database client.
5. THE Research_Pipeline SHALL keep the cache tables, the Cache_Manager, and cache persistence separate from the evidence tables, with no foreign key between a cache table and an evidence table.
6. THE Research_Pipeline SHALL add no Redis, no external queue, no additional worker host, and no additional AI or search provider.
7. THE Research_Pipeline SHALL add `@supabase/supabase-js` as a dependency of the `infra/` directory only, imported through the `deno.json` import map, AND SHALL add no runtime dependency to the Domain_Layer or the Application_Layer beyond Zod.
8. THE Research_Pipeline SHALL add the property-based testing library of Decision D17 as a development dependency of the root workspace only.
9. THE Architecture_Test SHALL fail WHEN a Domain_Layer or Application_Layer module violates criterion 2, WHEN a Stage_Context type exposes a Provider_Port or a database client, or WHEN a circular import exists.
10. THE `mod.ts` entry SHALL export the new Ports, schemas, factories, and types needed by composition roots and SHALL export nothing from `testing/`.
11. THE Research_Pipeline SHALL use explicit `.ts` extensions in relative imports and SHALL pass `deno check` on `mod.ts` and on each Edge Function entry point.
12. THE Web_App SHALL import no module of the Research_Pipeline apart from Contracts_Package schemas.

### Requirement 2: Pipeline Configuration

**User Story:** As an operator, I want every pipeline setting validated once from the backend environment, so that misconfiguration fails at startup and secrets stay server-side.

#### Acceptance Criteria

1. THE Pipeline_Env_Schema SHALL validate the variables listed in Decision D5 as refined by Decision D26 (job and worker invocation budget settings), Decision D10 (cache TTL categories), Decision D12 (lock settings), Decision D16 as refined by Decision D23 (progress settings for the registered-user channel; this spec defines no progress channel secret), and Decision D22 (the two Internal_Secrets).
2. THE Pipeline_Env_Schema SHALL contain no default values, AND THE existing `BackendEnvSchema`, `ResearchCoreEnvSchema`, and Provider_Env_Schema SHALL accept and reject exactly the same inputs as before this spec.
3. IF a pipeline variable is missing, empty, not a positive safe integer where an integer is required, or shorter than 32 characters where a secret is required, THEN THE Pipeline_Env_Schema SHALL fail validation with an error that names the variable and does not contain its value.
4. IF `PIPELINE_WORKER_BUDGET_MS` is not smaller than `STAGE_LEASE_SECONDS` multiplied by 1000, THEN THE Pipeline_Env_Schema SHALL fail validation with an error that names both variables.
5. IF `STAGE_RETRY_MAX_DELAY_SECONDS` is smaller than `STAGE_RETRY_BASE_DELAY_SECONDS`, or `SESSION_STALL_TIMEOUT_SECONDS` is not greater than `STAGE_LEASE_SECONDS`, THEN THE Pipeline_Env_Schema SHALL fail validation with an error that names both variables.
6. WHEN the composition root of an Edge Function starts, THE composition root SHALL verify that `CACHE_LOCK_TTL_SECONDS` multiplied by 1000 exceeds the largest provider timeout of the Provider_Configuration, AND IF the check fails, THEN THE composition root SHALL refuse to start with an error that names both variables.
7. THE Research_Pipeline SHALL read the Scope_Limits only through the existing `ScopeLimitsProvider` and SHALL hold no fallback value in code.
8. THE Research_Pipeline SHALL document each new variable in `.env.example` with a reference value and a one-line comment, in the Server_Secrets group, with no `NEXT_PUBLIC_` prefix, AND SHALL record each secret by name with a placeholder value only.
9. THE Pipeline_Env_Schema SHALL define the semantics of the existing variables `CACHE_ENABLED`, `CACHE_REFRESH_ENABLED`, and `CACHE_MAX_ENTRIES` in Requirement 15 and SHALL NOT redefine those variables.

### Requirement 3: Database Migrations

**User Story:** As a maintainer, I want every schema change delivered as a version-controlled migration, so that the repository stays the source of truth for the hosted project.

#### Acceptance Criteria

1. THE Research_Pipeline SHALL deliver schema changes only as new timestamped files in `supabase/migrations/` that sort after `20250101000000_initial_schema.sql`, AND SHALL NOT edit the Initial_Schema file.
2. THE migrations SHALL add the columns `failure_code` and `failed_at_status` to `research_sessions`, with CHECK constraints that restrict `failure_code` to the five Failure_Codes and `failed_at_status` to the Active_Status values, and a CHECK constraint that makes both columns non-null when `status` is `failed` and both null otherwise.
3. WHEN the migration adds the failure constraint, THE migration SHALL first set `failure_code` to `internal_error` and `failed_at_status` to `pending` on every pre-existing row whose status is `failed`, so that the migration succeeds on a database that already holds rows.
4. THE migrations SHALL add to `research_jobs` the columns `lease_owner`, `lease_expires_at`, `message_id`, `failure_code`, and `max_attempts`, a CHECK constraint that restricts `failure_code` to the five Failure_Codes, and CHECK constraints that make `finished_at` non-null exactly when `state` is a Terminal_Job_State and `lease_expires_at` non-null only when `state` is `running`.
5. THE migrations SHALL create `research_progress` with one row per Research_Session (primary key and cascading foreign key `research_session_id`) and the non-negative counters `queries_used`, `extractions_used`, and `analyses_used`.
6. THE migrations SHALL add to `sources` the provenance columns `origin`, `provider`, `discovered_by_stage`, `discovery_query`, and `reused_from_cache`, the content columns `extracted_content`, `content_hash`, `content_truncated`, and `extracted_at`, and a CHECK constraint that restricts `source_type` to the six Source_Type values of Spec 03.
7. THE migrations SHALL add `category` to `search_cache` and `extraction_cache`, `original_url` and `metadata` to `extraction_cache`, `output_schema_version` and `scope_id` to `ai_analysis_cache`, and SHALL create `cache_metrics` with one row per Cache_Kind and calendar day holding the counters `hits`, `misses`, and `stores`.
8. THE migrations SHALL enable the `pgmq` extension, create the Stage_Queue, enable Row Level Security on the Stage_Queue tables, and grant no privilege on the `pgmq` schema or the Stage_Queue tables to `anon` or `authenticated`.
9. THE migrations SHALL implement each atomic operation of this spec as a database function with a fixed empty `search_path`, with `EXECUTE` revoked from `PUBLIC`, `anon`, and `authenticated`, and granted to `service_role` only.
10. THE migrations SHALL keep Row Level Security enabled on every new table, SHALL define no policy on `research_jobs`, `research_progress`, `cache_metrics`, or any cache table, and SHALL revoke all privileges on those tables from `anon` and `authenticated`.
11. THE migrations SHALL add `updated_at` triggers to each new table that has an `updated_at` column, following the Initial_Schema convention.
12. THE migrations SHALL contain no statement that the Migration_Safety_Check classifies as data-losing, OR SHALL carry the `data-safety` marker required by `scripts/check-migration-safety.ts` immediately above each such statement.
13. WHEN the aggregate `pnpm check` command runs, THE schema drift check and the Migration_Safety_Check SHALL report zero violations for the new migrations.
14. WHERE the database provides `pg_cron`, `pg_net`, and Vault, THE migrations SHALL schedule the Stage_Worker invocation of Decisions D3 and D24, AND the scheduled command SHALL read the project URL and the worker secret from Vault and SHALL contain no secret value.
15. THE migrations SHALL create the Row Level Security policy of Requirement 19 criterion 10 on `realtime.messages`, granting `authenticated` access to a message only when `auth.uid()` equals the registered owner of the Research_Session referenced by its Progress_Topic, AND SHALL grant `anon` no policy on `realtime.messages` (Decision D23).

### Requirement 4: Supabase Repositories Behind Research_Core Ports

**User Story:** As a pipeline developer, I want Supabase implementations of the Research_Core repository Ports proven equivalent to the in-memory doubles, so that Use_Cases behave identically in tests and in production.

#### Acceptance Criteria

1. THE Research_Pipeline SHALL provide Supabase implementations of `ResearchSessionRepository` and `AnonymousSessionRepository` in `infra/`, built on the service-role database client of the composition root.
2. THE `ResearchSessionRepository` implementation SHALL perform `insertIfUnderActiveCap`, `conditionalUpdateStatus`, and `conditionalChangeOwner` each as one atomic database statement or function, so that concurrent callers obtain the outcomes that the Port contract requires.
3. WHEN `conditionalUpdateStatus` applies a transition to `failed`, THE implementation SHALL store the Failure_Record in `failure_code` and `failed_at_status` in the same statement as the status.
4. WHEN a conditional operation matches no row, THE implementation SHALL return the explicit not-applied result of the Port and SHALL NOT throw.
5. THE Research_Pipeline SHALL provide a Job_Repository Port in the Application_Layer and a Supabase implementation in `infra/` for the operations of Requirements 6, 7, 8, 10, and 11.
6. THE Research_Pipeline SHALL provide an In_Memory_Double and a Port_Contract_Suite for the Job_Repository, the Cache_Provider, the Research_Pool store, the Progress_Reporter, and the Stage_Queue gateway, each parameterized by a factory.
7. THE Supabase implementations of `ResearchSessionRepository` and `AnonymousSessionRepository` SHALL pass the existing Spec 02 Port_Contract_Suites unchanged, AND each Supabase implementation of a new Port SHALL pass the Port_Contract_Suite of that Port, in the database test run.
8. THE Supabase implementations SHALL use parameterized queries and database function calls only, AND SHALL build no SQL string from input values.
9. IF the database client reports an error, THEN THE implementation SHALL raise an error that excludes the connection string, the service role key, the SQL text, and row contents.

### Requirement 5: Job Lifecycle

**User Story:** As a pipeline developer, I want job states and transitions defined as a pure state machine, so that every state change obeys one set of rules and the invariants are verifiable over many inputs.

#### Acceptance Criteria

1. THE Job_Lifecycle SHALL be a pure Domain_Layer function that takes a Research_Job value and an event and returns a new Research_Job value or a rejection, without modifying the input.
2. THE Job_Lifecycle SHALL permit these transitions and no others: `queued` to `running` through a claim, which increments `attempts`; `running` to `running` through a lease takeover after lease expiry, which increments `attempts`; `running` to `completed`; `running` to `queued` through a scheduled retry; `running` to `failed`; `queued` to `failed`; and `queued` or `running` to `cancelled`.
3. THE Job_Lifecycle SHALL permit no transition from `completed`, `failed`, or `cancelled`.
4. IF a claim or a lease takeover would make `attempts` exceed `max_attempts`, THEN THE Job_Lifecycle SHALL reject the claim and SHALL produce the transition to `failed` instead.
5. IF a lease takeover is requested before the lease expiry, THEN THE Job_Lifecycle SHALL reject the takeover.
6. WHEN a Research_Job enters a Terminal_Job_State, THE Job_Lifecycle SHALL set `finished_at` and clear the lease, AND WHEN a Research_Job enters `failed`, THE Job_Lifecycle SHALL require a Failure_Code.
7. THE Job_Lifecycle SHALL keep `attempts` non-negative, non-decreasing, and not greater than `max_attempts` for every sequence of events.
8. THE Research_Pipeline SHALL include Property_Tests over generated event sequences that assert: Terminal_Job_State values are absorbing; `attempts` never decreases and never exceeds `max_attempts`; a `completed` state is reachable only from `running`; `finished_at` is set exactly in Terminal_Job_States; a lease is present exactly in the `running` state; and every produced state is one of the five Job_State values (Decision D17).
9. THE Research_Pipeline SHALL include an example-based test that evaluates all 25 ordered pairs of Job_State values against the Job_Lifecycle and asserts the permitted and rejected sets of criteria 2 and 3.

### Requirement 6: Queue Integration and Stage Scheduling

**User Story:** As a pipeline developer, I want stage requests registered and queued atomically and idempotently, so that duplicate requests create neither duplicate jobs nor duplicate messages.

#### Acceptance Criteria

1. THE `QueueStageScheduler` SHALL implement the Spec 02 `StageScheduler` Port without changing the Port signature.
2. WHEN `requestStage` is called with a session identifier and a Research_Stage, THE `QueueStageScheduler` SHALL, in one atomic database operation, insert the Research_Job in the state `queued` with `ON CONFLICT (research_session_id, stage) DO NOTHING` and publish one Stage_Message to the Stage_Queue only when the insert created the row.
3. WHEN `requestStage` is called for a session and stage that already have a Research_Job in any Job_State, THE `QueueStageScheduler` SHALL change nothing, publish no Stage_Message, and return `{ ok: true }` (idempotence).
4. WHEN concurrent `requestStage` calls for one session and stage run, THE `QueueStageScheduler` SHALL create exactly one Research_Job and publish exactly one Stage_Message.
5. THE `QueueStageScheduler` SHALL record the pgmq message identifier on the Research_Job in the same atomic operation as the publication.
6. IF the database operation fails, THEN THE `QueueStageScheduler` SHALL return `{ ok: false, cause }` and SHALL NOT throw, so that the Spec 02 Use_Cases keep their documented behavior.
7. IF the session identifier does not reference an existing Research_Session, THEN THE `QueueStageScheduler` SHALL create no Research_Job and publish no Stage_Message.
8. THE Stage_Message schema SHALL be a strict Zod object with a UUID `sessionId`, a Research_Stage `stage`, and an integer `schemaVersion`, AND the Stage_Message SHALL carry no configuration, owner identifier, credential, or user content (Decision D25).
9. THE Stage_Worker SHALL validate each consumed message with the Stage_Message schema before any other processing, AND IF `schemaVersion` is not a value the Stage_Worker recognizes, THEN THE Stage_Worker SHALL archive the message without attempting to process it (Decision D25).
10. THE Stage_Queue SHALL be created by migration, AND the Research_Pipeline SHALL provide no route that publishes a Stage_Message from a client request.

### Requirement 7: Worker Consumption, Leases, and Bounded Execution

**User Story:** As an operator, I want the worker to execute a bounded number of leased jobs per invocation, so that no job runs twice at once and no invocation runs without limit.

#### Acceptance Criteria

1. WHEN the Stage_Worker is invoked, THE Stage_Worker SHALL read at most `WORKER_BATCH_SIZE` Stage_Messages from the Stage_Queue with a Visibility_Timeout of `STAGE_LEASE_SECONDS`.
2. WHEN the Stage_Worker holds a Stage_Message, THE Stage_Worker SHALL claim the matching Research_Job through one atomic database operation that sets `state` to `running`, increments `attempts`, and records the lease owner and `lease_expires_at` only when the job is `queued`, or `running` with an expired lease.
3. IF the claim is not applied because another invocation holds a valid lease, THEN THE Stage_Worker SHALL leave the Stage_Message untouched so that the Visibility_Timeout governs redelivery, and SHALL execute no handler.
4. IF a Stage_Message references a Research_Job in a Terminal_Job_State, THEN THE Stage_Worker SHALL archive the Stage_Message and SHALL execute no handler (duplicate delivery tolerance).
5. IF a Stage_Message fails the Stage_Message schema, carries an unrecognized `schemaVersion`, or references no existing Research_Job, THEN THE Stage_Worker SHALL archive the Stage_Message, record a structured log entry without the message body, and execute nothing (Decision D25).
6. THE Stage_Worker SHALL execute each claimed job under an abort signal that fires after `PIPELINE_WORKER_BUDGET_MS`, AND WHEN the signal fires, THE Stage_Runner SHALL treat the attempt as a `timeout` failure (Decision D26).
7. THE Stage_Worker SHALL execute at most `WORKER_BATCH_SIZE` jobs at the same time within one invocation.
8. WHEN a job finishes in `completed`, THE Stage_Worker SHALL archive its Stage_Message after the job state is persisted, AND IF archiving fails, THEN the next delivery SHALL be handled by criterion 4.
9. THE Stage_Worker SHALL return a JSON summary that contains only counts (messages read, executed, retried, failed, skipped) and SHALL include no session identifier, message body, or error text.
10. THE Stage_Worker SHALL execute no stage whose Research_Job belongs to a Research_Session in a Terminal_Status (Requirement 8 criterion 2).

### Requirement 8: Stage Runner and Sequential Orchestration

**User Story:** As a pipeline developer, I want the runner to confirm that the session still needs the requested stage before executing it, and to advance the session only after the stage result is persisted, so that stale messages are harmless and failed stages never complete a session.

#### Acceptance Criteria

1. WHEN the Stage_Runner executes a claimed Research_Job, THE Stage_Runner SHALL re-read the stored Research_Session before any handler runs.
2. IF the stored Session_Status is `completed` or `failed`, THEN THE Stage_Runner SHALL mark the Research_Job `cancelled`, execute no handler, and report the job as skipped.
3. IF the requested stage is `audience_research` and the stored Session_Status is `pending`, THEN THE Stage_Runner SHALL first call the Spec 02 `AdvanceResearchSession` Use_Case with the expected status `pending` as the System_Principal, and SHALL treat an `already_advanced` outcome whose current status equals `audience_research` as success (Decision D6).
4. IF, after criterion 3, the stored Session_Status differs from the requested stage, THEN THE Stage_Runner SHALL mark the Research_Job `cancelled`, execute no handler, and report the job as skipped (stale message).
5. WHEN the stored Session_Status equals the requested stage, THE Stage_Runner SHALL record an `agent_runs` row for the attempt, resolve the Stage_Handler from the Handler_Registry, and execute the Stage_Handler with a Stage_Context.
6. WHEN the Stage_Handler resolves, THE Stage_Runner SHALL mark the Research_Job `completed` and only then call `AdvanceResearchSession` with the expected status equal to the stage, as the System_Principal.
7. WHEN `AdvanceResearchSession` moves the session to the next Research_Stage, THE Spec 02 Use_Case SHALL request that stage through the `QueueStageScheduler`, AND the Stage_Runner SHALL perform no additional scheduling.
8. WHEN the stage is `evidence_audit` and its Research_Job is `completed`, THE Stage_Runner SHALL call `AdvanceResearchSession`, which moves the session to `completed` and requests no stage.
9. THE Research_Pipeline SHALL move a Research_Session to `completed` only through `AdvanceResearchSession` from `evidence_audit`, AND only after the Research_Job of every Research_Stage is `completed` (completion rule).
10. IF a Stage_Handler throws, is aborted, or leaves a required persistence step unfinished, THEN THE Stage_Runner SHALL NOT call `AdvanceResearchSession` for that attempt and SHALL apply the Retry_Policy of Requirement 10.
11. IF `AdvanceResearchSession` returns `already_advanced`, THEN THE Stage_Runner SHALL treat the outcome as success and SHALL NOT execute the next stage itself.
12. IF a Research_Job is `completed` while the stored Session_Status still equals its stage, THEN THE Recovery_Sweep SHALL call `AdvanceResearchSession` again (Requirement 11 criterion 4), so that the non-atomic gap between criterion 6 steps cannot strand the session.
13. THE Stage_Runner SHALL run the eight stages strictly in the order of the Session_Lifecycle, with at most one Research_Job of one Research_Session in the state `running`.
14. THE Stage_Runner SHALL record each `agent_runs` row with the agent type that the executing Stage_Handler declares for its stage, a status of `running`, `completed`, or `failed`, and an `error_summary` containing only a fixed error code (Decision D28, superseding the fixed Domain_Layer mapping of Decision D8).
15. WHEN a Stage_Handler resolves with the Stage_Outcome `continue`, THE Stage_Runner SHALL NOT call `AdvanceResearchSession`, SHALL NOT mark the Research_Job `failed`, and SHALL re-queue the Research_Job for another attempt at the same stage without discarding progress the Stage_Handler already persisted, bounded by `max_attempts` like any other retry (Decision D26).

### Requirement 9: Stage Handler Contract and Registry

**User Story:** As the developer of Spec 05, I want a defined handler contract and a registry, so that agents plug into the pipeline without changing orchestration.

#### Acceptance Criteria

1. THE Application_Layer SHALL define the `StageHandler` Port with the `stage` it serves, the agent type it declares for its `agent_runs` records (Decision D28), and one `execute(context)` operation that resolves with the Stage_Outcome `completed` only after every output of the stage is persisted, resolves with the Stage_Outcome `continue` when the stage needs another worker invocation to finish, and rejects otherwise (Decision D26).
2. THE Stage_Context SHALL carry the session identifier, the Research_Configuration, the Scope_Limits of the `standard` scope, an abort signal, the attempt number, and the Stage_Services, AND SHALL carry no owner identifier, credential, or Principal.
3. THE Handler_Registry SHALL map each of the eight Research_Stages to exactly one Stage_Handler, AND the Handler_Registry factory SHALL reject a registration set that omits a stage or contains two handlers for one stage, AND THE Research_Pipeline SHALL define no agent-specific mapping or logic of its own: Spec 05 registers its four agents' Stage_Handlers against the Handler_Registry at composition time (Decision D28).
4. IF the Handler_Registry holds no Stage_Handler for a requested stage when the Stage_Runner executes the job, THEN THE Stage_Runner SHALL fail the Research_Job with the Failure_Code `internal_error`, SHALL NOT retry it, and SHALL fail the Research_Session, AND THE Research_Pipeline SHALL provide no configuration flag or mode that lets a Research_Session reach `completed` without every stage's Stage_Handler actually running (Decisions D9, D29).
5. THE Research_Pipeline SHALL provide test Stage_Handlers (a no-op handler, a failing handler, a slow handler, a handler that fails after partial persistence, and a handler that resolves with the `continue` Stage_Outcome before completing on a later attempt) in `testing/` only, AND the production composition roots SHALL register no test handler and no agent-specific handler (Decision D28).
6. THE Stage_Handler SHALL signal a limit refusal of the Budget_Enforcer or a provider failure by letting the typed error propagate, AND the Stage_Runner SHALL classify the error under Requirement 10.
7. THE Stage_Services SHALL contain the Search_Facade, the Extraction_Facade, the Analysis_Facade, the Economic_Data_Facade, the Research_Pool, the Concurrency_Limiter, and the Progress_Reporter, each bound to the session of the Stage_Context.
8. THE Stage_Handler SHALL perform no database operation and no provider operation except through the Stage_Services, AND Spec 05 agents SHALL persist their results through application-defined Ports that Spec 05 defines.

### Requirement 10: Retries and Failure Classification

**User Story:** As an operator, I want failed attempts retried a bounded number of times with backoff, and final failures classified into the Failure_Codes, so that transient provider problems do not fail a session and permanent ones do not retry forever.

#### Acceptance Criteria

1. WHEN a stage attempt fails with a Provider_Error whose retryable flag is true, a stage timeout, or an unexpected error, and `attempts` is smaller than `max_attempts`, THE Stage_Runner SHALL set the Research_Job to `queued`, clear the lease, and set the Visibility_Timeout of the Stage_Message to the retry delay.
2. THE Retry_Policy SHALL compute the retry delay as the smaller of `STAGE_RETRY_MAX_DELAY_SECONDS` and `STAGE_RETRY_BASE_DELAY_SECONDS` multiplied by 2 to the power of (`attempts` minus 1), AND WHEN the Provider_Error carries `retryAfterSeconds`, THE Retry_Policy SHALL use the larger of that value and the computed delay, capped at `STAGE_RETRY_MAX_DELAY_SECONDS`.
3. WHEN a stage attempt fails with a Provider_Error whose retryable flag is false, a Budget_Enforcer refusal, or a missing Stage_Handler, THE Stage_Runner SHALL NOT retry.
4. WHEN a Research_Job fails without retry or exhausts `max_attempts`, THE Stage_Runner SHALL mark the Research_Job `failed` with a Failure_Code and SHALL call `FailResearchSession` with that Failure_Code as the System_Principal.
5. THE Stage_Runner SHALL classify failures as follows: a Provider_Error maps through the Spec 03 `providerErrorToFailureCode`; a stage timeout maps to `timeout`; a Budget_Enforcer refusal maps to `limit_exceeded`; a cache lock wait timeout maps to `timeout`; every other error maps to `internal_error`.
6. THE Stage_Runner SHALL store only the Failure_Code and a fixed error code on the Research_Job and the `agent_runs` row, AND SHALL store no error message, response body, Untrusted_Content, or credential.
7. THE retry state SHALL persist in the Research_Job, so that a retry survives a worker restart.
8. IF `FailResearchSession` returns `already_terminal`, THEN THE Stage_Runner SHALL treat the outcome as success.
9. THE Stage_Runner SHALL perform the retry bookkeeping of criterion 1 and the failure bookkeeping of criterion 4 through conditional operations, so that a concurrent duplicate delivery cannot apply either twice.

### Requirement 11: Recovery of Interrupted Execution

**User Story:** As an operator, I want interrupted or inconsistent sessions repaired automatically, so that no research session stays in an Active_Status forever.

#### Acceptance Criteria

1. WHEN the Stage_Worker is invoked, THE Stage_Worker SHALL run the Recovery_Sweep before reading messages, bounded to a fixed maximum number of rows per category.
2. WHEN a Research_Job is `running` with an expired lease and `attempts` equals `max_attempts`, THE Recovery_Sweep SHALL mark the Research_Job `failed` with the Failure_Code `timeout` and call `FailResearchSession` with that code.
3. WHEN a Research_Job is `running` with an expired lease and `attempts` is smaller than `max_attempts`, THE Recovery_Sweep SHALL change nothing, because the Visibility_Timeout redelivers the Stage_Message and the next claim performs the lease takeover.
4. WHEN a Research_Job is `completed` and the stored Session_Status still equals its stage, THE Recovery_Sweep SHALL call `AdvanceResearchSession` with the expected status equal to the stage.
5. WHEN a Research_Session is in an Active_Status other than `pending` and has no Research_Job for its current stage, THE Recovery_Sweep SHALL call `requestStage` for that stage, which repairs a stage request that failed after the status was committed.
6. WHEN a Research_Session in the status `pending` has no Research_Job for `audience_research` and its age exceeds `SESSION_STALL_TIMEOUT_SECONDS`, THE Recovery_Sweep SHALL call `requestStage` for `audience_research`.
7. WHEN a Research_Session is in an Active_Status and its `updated_at` is older than `SESSION_STALL_TIMEOUT_SECONDS` and no Research_Job of the session is `running` with a valid lease, THE Recovery_Sweep SHALL call `FailResearchSession` with the Failure_Code `timeout`.
8. WHEN a Research_Session is in the status `failed` or `completed` and has a Research_Job in `queued` or `running`, THE Recovery_Sweep SHALL mark those jobs `cancelled` and archive their Stage_Messages.
9. THE Recovery_Sweep SHALL perform every repair through the Use_Cases and conditional repository operations of Requirements 4 to 6, SHALL authorize as the System_Principal, and SHALL leave a Research_Session that a concurrent worker repairs in a state that the Session_Lifecycle permits.
10. THE Recovery_Sweep SHALL be idempotent: WHEN the Recovery_Sweep runs twice in sequence with no new events between the runs, THE second run SHALL change nothing.
11. THE Recovery_Sweep SHALL report only counts per repair category in its log output.

### Requirement 12: Concurrency Control and Limits Enforcement

**User Story:** As an operator, I want each research session limited to the configured sources, queries, extractions, analyses, and concurrency, so that provider spend stays bounded.

#### Acceptance Criteria

1. THE Budget_Enforcer SHALL reserve one unit of the matching counter of `research_progress` through one atomic database operation before each external query, extraction, or analysis, AND SHALL refuse the reservation WHEN the counter already equals the limit of the Scope_Limits.
2. IF the Budget_Enforcer refuses a reservation, THEN THE Facade SHALL raise a typed `BudgetExceededError` that names the limit, SHALL send no external request, and SHALL make no change to the counter.
3. WHEN a Facade serves a result from the Cache_Manager or from the Research_Pool, THE Facade SHALL reserve no unit of the query, extraction, or analysis limit (Decision D13).
4. WHEN concurrent reservations for one session and one counter run, THE Budget_Enforcer SHALL grant exactly as many reservations as remain below the limit.
5. THE Research_Pool SHALL refuse to add a Pool_Source WHEN the session already holds `maxSources` Pool_Sources, AND SHALL NOT refuse a source whose canonical URL is already in the Research_Pool.
6. THE Concurrency_Limiter SHALL allow at most `maxConcurrency` provider operations of one Stage_Handler to run at the same time and SHALL queue the others in arrival order.
7. THE Budget_Enforcer SHALL count every external request that was sent, including requests that fail, AND SHALL release no reservation after a failure (Decision D13).
8. THE Research_Pipeline SHALL enforce the limits server-side for every session regardless of the Stage_Handler implementation.

### Requirement 13: URL Canonicalization

**User Story:** As a developer, I want one canonical form for every URL, so that the Research_Pool and the Extraction Cache recognize equal pages and deduplicate them.

#### Acceptance Criteria

1. THE URL_Canonicalizer SHALL be a pure Domain_Layer function that accepts a URL string and returns the canonical URL string or a rejection.
2. THE URL_Canonicalizer SHALL reject a URL that is not an absolute `http` or `https` URL, is longer than 2048 characters, or contains a username or password component.
3. THE URL_Canonicalizer SHALL lowercase the scheme and the host, remove the default port, remove the fragment, remove an empty query, and resolve dot segments in the path.
4. THE URL_Canonicalizer SHALL remove the query parameters whose names start with `utm_` and the parameters `fbclid`, `gclid`, `mc_cid`, `mc_eid`, and `ref_src`, and SHALL sort the remaining parameters by name and then by value.
5. THE URL_Canonicalizer SHALL remove one trailing slash from a path longer than one character, SHALL keep the path letter case, and SHALL normalize percent-encoding to uppercase hexadecimal digits without decoding reserved characters.
6. THE URL_Canonicalizer SHALL NOT remove a `www.` prefix, SHALL NOT follow redirects, and SHALL NOT resolve DNS (Decision D18).
7. FOR ALL URLs accepted by the URL_Canonicalizer, canonicalizing the result again SHALL return the same string (idempotence).
8. THE URL_Canonicalizer SHALL make two URLs that differ only in tracking parameters, fragment, scheme and host case, default port, or query parameter order produce the same canonical URL, verified over a fixed list of input pairs.
9. THE Research_Pipeline SHALL use the canonical URL as the `canonical_url` of each Pool_Source and as the key of the Extraction Cache, AND SHALL keep the original URL in `url` and `original_url`.
10. THE Extraction_Facade SHALL apply the Spec 03 URL_Guard to a URL before the URL_Canonicalizer result is used for an external request, AND IF the URL_Guard rejects the URL, THEN THE Extraction_Facade SHALL raise the `UNSAFE_URL` Provider_Error without consulting the cache.

### Requirement 14: Shared Research Pool

**User Story:** As an agent developer, I want one session-scoped source repository with provenance, so that agents reuse sources and extracted content instead of rediscovering them.

#### Acceptance Criteria

1. THE Research_Pool SHALL store each Pool_Source in `sources`, unique per `research_session_id` and `canonical_url`, AND SHALL provide `addSources`, `getByCanonicalUrl`, `listSources`, and `attachContent` operations scoped to the session of the Stage_Context.
2. WHEN a Facade adds a Search_Result, THE Research_Pool SHALL insert it with `ON CONFLICT (research_session_id, canonical_url) DO NOTHING` and SHALL keep the first-recorded Provenance of a duplicate URL.
3. THE Research_Pool SHALL record for each Pool_Source the origin kind (`search`, `extraction`, or `economic_data`), the provider name, the discovering stage, the discovery query when the origin is `search`, the Source_Type, and the reused-from-cache marker.
4. WHEN a result is served from the Cache_Manager, THE Research_Pool SHALL set the reused-from-cache marker of a newly inserted Pool_Source to true.
5. WHEN the Extraction_Facade obtains content, THE Research_Pool SHALL attach the extracted text, the content hash, the truncated flag, and the extraction timestamp to the Pool_Source, AND the attached content SHALL NOT be replaced by a later extraction of the same canonical URL in the same session.
6. WHEN a Stage_Handler requests an extraction for a canonical URL whose Pool_Source already holds content, THE Extraction_Facade SHALL return the pooled content without a cache read and without an external request.
7. THE Search_Facade SHALL return only the results that are Pool_Sources after the limit of Requirement 12 criterion 5, so that every returned result is traceable to a Pool_Source.
8. THE Research_Pool SHALL ignore a result whose URL the URL_Canonicalizer rejects, AND SHALL NOT raise an error for that result.
9. THE Research_Pool SHALL expose no operation that reads a Pool_Source of another Research_Session.
10. THE Research_Pool SHALL store extracted text as data and SHALL NOT interpret it, AND the content SHALL remain available for the evidence of Spec 05 independent of cache expiry or invalidation.

### Requirement 15: Cache Provider, Keys, Expiry, and Policies

**User Story:** As an operator, I want a persistent PostgreSQL cache with exact keys, expiry by category, and strict policies, so that identical work is not paid for twice and stale or incomplete data is never reused.

#### Acceptance Criteria

1. THE Application_Layer SHALL define the `CacheProvider` Port with `get`, `set`, `delete`, and the lock operations of Requirement 16, AND THE `SupabaseCacheProvider` in `infra/` SHALL implement the Port over `search_cache`, `extraction_cache`, and `ai_analysis_cache`.
2. THE Search Cache key SHALL be the Cache_Key of the normalized query (trimmed, NFC, whitespace collapsed, lowercased), the session region, the session languages in sorted order, the search depth, the Source_Type, the maximum result count, the optional Country_Code, the provider name, and the provider configuration version.
3. THE Extraction Cache key SHALL be the canonical URL and the provider name, AND the stored content hash SHALL be compared with the content hash of each new extraction of that URL to detect changes between extractions.
4. THE AI Analysis Cache key SHALL be the Cache_Key of the SHA-256 content hash of the canonical JSON of the System_Instruction, the Untrusted_Content parts, and the generation parameters, the agent type, the prompt version, the model, the output schema version, and the `scope_id` of the Research_Session (Decision D9).
5. THE Research_Pipeline SHALL compute each Cache_Key from canonical JSON with sorted object keys, AND two parameter sets that differ in any listed parameter SHALL produce different Cache_Keys, verified by one test case per parameter.
6. THE Cache_Manager SHALL NOT store a failed response, an empty provider error, or an incomplete response, AND SHALL store a result only after the Provider_Port call resolved and the result passed its schema.
7. THE `SupabaseCacheProvider` SHALL evaluate expiry with the database clock in the same statement that reads the entry, AND SHALL NOT return an entry whose `expires_at` is not later than the database time.
8. WHEN the `SupabaseCacheProvider` returns an entry, THE `SupabaseCacheProvider` SHALL increment `hit_count` in the same atomic statement.
9. THE `SupabaseCacheProvider` SHALL write entries through `INSERT ... ON CONFLICT` upserts on the unique key columns, so that concurrent writers of one key leave exactly one row.
10. WHEN the Cache_Manager reads a cached value, THE Cache_Manager SHALL validate it with the schema of the Provider_Port value, AND IF the validation fails, THEN THE Cache_Manager SHALL treat the entry as a miss and overwrite it after the next successful external call.
11. THE Cache_Manager SHALL set `expires_at` from the Cache_Category TTL of Decision D10 and the database time, with the Cache_Category supplied by the caller or defaulted by Decision D10.
12. WHILE `CACHE_ENABLED` is false, THE Cache_Manager SHALL read no entry, write no entry, acquire no lock, and record no metric, and SHALL delegate each call to the Provider_Port.
13. WHILE `CACHE_REFRESH_ENABLED` is true, THE Cache_Manager SHALL honor a caller-supplied `refresh` option by skipping the read and still writing the new result, AND WHILE `CACHE_REFRESH_ENABLED` is false, THE Cache_Manager SHALL ignore the `refresh` option.
14. WHEN a write would make a cache table hold more than `CACHE_MAX_ENTRIES` rows, THE `SupabaseCacheProvider` SHALL delete expired rows of that table first and, if the limit is still exceeded, the rows with the earliest `expires_at`, in the same database operation as the write (Decision D11).
15. THE `SupabaseCacheProvider` SHALL delete only rows of the three cache tables and SHALL touch no evidence table, `sources` row, or Research_Pool content.
16. THE Research_Pipeline SHALL NOT share an AI analysis between Research_Sessions, AND the Search Cache and the Extraction Cache MAY be reused across Research_Sessions.
17. IF the cache storage raises an error on a read or a write, THEN THE Cache_Manager SHALL log a structured entry without values, SHALL continue as a cache miss or a skipped write, and SHALL NOT fail the provider operation (fail-safe cache).

### Requirement 16: Request Deduplication and Cache Locks

**User Story:** As an operator, I want identical simultaneous requests to perform one external operation, so that parallel stages and duplicate deliveries do not pay twice.

#### Acceptance Criteria

1. WHEN the Cache_Manager misses on a Cache_Key, THE Cache_Manager SHALL try to acquire the Cache_Lock of that key through one atomic statement of the form `INSERT ... ON CONFLICT (cache_key) DO UPDATE ... WHERE expires_at < now()`, with a unique lock owner token and `expires_at` set to `CACHE_LOCK_TTL_SECONDS` after the database time.
2. WHEN the Cache_Manager acquires the Cache_Lock, THE Cache_Manager SHALL read the cache again, AND IF a valid entry now exists, THEN THE Cache_Manager SHALL release the lock and return the entry without an external request (double-checked read).
3. WHEN the Cache_Manager does not acquire the Cache_Lock, THE Cache_Manager SHALL poll the cache every `CACHE_LOCK_POLL_INTERVAL_MS` until a valid entry exists, the lock disappears or expires, or `CACHE_LOCK_WAIT_TIMEOUT_MS` elapses.
4. WHEN a waiting caller finds a valid entry, THE Cache_Manager SHALL return it and record a hit and no external request.
5. WHEN the lock of a waiting caller disappears or expires without an entry, THE Cache_Manager SHALL return to criterion 1 for that caller.
6. IF `CACHE_LOCK_WAIT_TIMEOUT_MS` elapses, THEN THE Cache_Manager SHALL raise a `CacheWaitTimeoutError`, which the Stage_Runner classifies as `timeout` and retries, AND SHALL NOT perform the external request without the lock.
7. THE Cache_Manager SHALL release the Cache_Lock after the cache write on success and after the failure on error, with a delete that matches both the `cache_key` and the lock owner token, so that a holder cannot release a lock that another holder took over after expiry.
8. WHEN a lock holder fails, THE Cache_Manager SHALL store no entry, release the lock, AND each waiting caller SHALL proceed under criterion 5.
9. WHEN the lock of a crashed holder expires, THE next caller SHALL acquire it through the takeover clause of criterion 1.
10. WHEN N identical concurrent requests arrive and no valid entry exists, THE Cache_Manager SHALL cause exactly one external provider operation and return the same result to all N callers.
11. THE Cache_Manager SHALL deduplicate through the Cache_Lock only, AND SHALL hold no lock across a database transaction that waits on a provider response.

### Requirement 17: Cache Facades

**User Story:** As an agent developer, I want search, extraction, analysis, and economic data calls to be cached, budgeted, and registered in the pool automatically, so that agents never manage the cost layer.

#### Acceptance Criteria

1. THE Search_Facade SHALL implement the `SearchProvider` contract and SHALL, in order: validate the Search_Request with the Spec 03 schema, consult the cache, deduplicate, reserve a query unit, call the wrapped `SearchProvider`, store the result, add the results to the Research_Pool, and update the progress counters.
2. THE Extraction_Facade SHALL implement the `ExtractionProvider` contract and SHALL, in order: apply the URL_Guard and the URL_Canonicalizer, consult the Research_Pool, consult the cache, deduplicate, reserve an extraction unit, call the wrapped `ExtractionProvider`, store the result, attach the content to the Research_Pool, and update the progress counters.
3. THE Analysis_Facade SHALL expose `analyze(request, descriptor)`, which accepts a Spec 03 `LLM_Request` and an Analysis_Descriptor, SHALL consult the AI Analysis Cache, deduplicate, reserve an analysis unit, call the wrapped `LLMProvider`, and return the Spec 03 `LLM_Response` (Decision D9).
4. THE Economic_Data_Facade SHALL implement the `EconomicDataProvider` contract, store results in `search_cache` under the provider name `world_bank` with the `official documentation` Cache_Category and its 30-day TTL, and add each Indicator_Observation to the Research_Pool as a Pool_Source of the `official_statistics` Source_Type with its public source URL (Decisions D19, D27).
5. WHEN a Facade serves a result from the cache, THE Facade SHALL record a reuse in the Progress_Reporter, mark the resulting Pool_Source as reused from cache, and return a value that is equal to the value of a non-cached call.
6. THE Facades SHALL pass each Provider_Error of the wrapped Provider_Port to the caller unchanged and SHALL NOT retry.
7. THE Facades SHALL NOT alter the Spec 03 Port interfaces, request schemas, or value schemas, AND SHALL receive the wrapped Provider_Port, the Cache_Manager, the Budget_Enforcer, the Research_Pool, and the Progress_Reporter as constructor dependencies.
8. THE Analysis_Facade SHALL NOT cache a response that the Output_Schema rejected, AND SHALL re-validate a cached result with the Output_Schema of the current request (Requirement 15 criterion 10).
9. THE Facades SHALL send no Untrusted_Content, session identifier, or credential into a Cache_Key in readable form, AND the Cache_Key SHALL be the hash defined in Requirement 15.

### Requirement 18: Cache Metrics, Statistics, and Invalidation

**User Story:** As an operator, I want to see cache utilization and invalidate entries from the backend, without ever endangering evidence.

#### Acceptance Criteria

1. WHEN the Cache_Manager serves a hit, a miss, or a store, THE Cache_Manager SHALL increment the matching counter of `cache_metrics` for the Cache_Kind and the current day through one atomic upsert.
2. THE `cache-stats` route SHALL return, per Cache_Kind, the current entry count, the number of expired entries, the sum of `hit_count`, and the daily `hits`, `misses`, and `stores` counters for a requested range of at most 90 days, AND the estimated savings expressed as avoided external requests (hits) per Cache_Kind (Decision D21).
3. THE `cache-stats` route SHALL label the estimated savings as an estimate and SHALL report no monetary value.
4. THE `cache-invalidate` route SHALL accept a strict Zod request that selects exactly one mode: `key` (one Cache_Kind and one Cache_Key), `category` (one Cache_Kind and one Cache_Category), `expired` (one Cache_Kind or all), or `session_analyses` (a `scope_id`), AND SHALL reject any other shape with a `VALIDATION_FAILED` error.
5. WHEN the `cache-invalidate` route processes a valid request, THE `cache-invalidate` route SHALL delete matching rows of the cache tables only, return the number of deleted rows per Cache_Kind, and write a structured audit log entry that contains the mode and the counts and no secret.
6. THE cache invalidation SHALL NOT delete or modify any row of `sources`, `evidence_records`, `claims`, `pain_points`, or any other evidence table, AND a database test SHALL assert that every evidence and Pool_Source row survives each invalidation mode.
7. THE `cache-invalidate` route SHALL leave Cache_Locks of active holders untouched.
8. THE cache tables and the `cache_metrics` table SHALL be unreachable through the client-facing database API for `anon` and `authenticated` (Requirement 3 criterion 10).

### Requirement 19: Progress Data and Realtime Publication

**User Story:** As a visitor, I want to see which stage runs, which agent works, and how many sources were found or reused, so that the research feels alive and trustworthy.

#### Acceptance Criteria

1. THE Contracts_Package SHALL define the strict `ProgressViewSchema` with the Session_Status, the 1-based index of the current Research_Stage or null, the active agent type or null, an array of eight stage entries each with the stage name and a state of `pending`, `running`, `completed`, or `failed`, `sourcesFound`, `sourcesReusedFromCache`, the Failure_Code when failed, and a timestamp, AND SHALL contain no owner identifier, credential, job identifier, error message, or Pool_Source content.
2. THE `sourcesFound` value SHALL equal the number of Pool_Sources of the session, AND `sourcesReusedFromCache` SHALL equal the number of those Pool_Sources whose reused-from-cache marker is true.
3. WHEN a Research_Session belongs to a registered owner, THE Progress_Reporter SHALL publish one Progress_Event to that owner's private channel whenever the Session_Status changes, AND SHALL publish a counter update at most once per `PROGRESS_MIN_INTERVAL_MS` per session, always including the latest counters (Decision D23).
4. THE Research_Pipeline SHALL publish each Progress_Event from the database through `realtime.send` with `private` set to true, to the Progress_Topic of the session, readable only by its registered owner (Decision D23).
5. THE Progress_Topic SHALL be the prefix `progress:` followed by the Research_Session identifier, AND access to it SHALL be authorized exclusively by the Row Level Security policy of criterion 10, never by the secrecy of the topic string (Decision D23).
6. THE Progress_Event payload SHALL be a valid `ProgressViewSchema` value and SHALL contain nothing else.
7. THE `research-create` and `research-status` routes SHALL return the Progress_View to every caller that passed the ownership check, AND SHALL additionally return the Progress_Topic only when the Principal is a registered owner (a `User_Principal`); an anonymous owner SHALL receive the Progress_View with no Progress_Topic, AND no other route SHALL return a Progress_Topic (Decision D23).
8. THE `research-status` route SHALL remain the complete progress mechanism for an anonymous visitor, who has no Progress_Topic, AND the route's underlying query SHALL stay inexpensive enough to support polling on a short client-side interval (recommended 2 to 3 seconds, tuned by Spec 06) without additional authorization overhead beyond the existing ownership check (Decision D23).
9. IF the Realtime publication fails, THEN THE Progress_Reporter SHALL log a structured entry without values and SHALL NOT fail or retry the stage.
10. THE Research_Pipeline SHALL define exactly one Row Level Security policy on `realtime.messages`, granting `authenticated` access to a message only when `auth.uid()` equals the registered owner of the Research_Session referenced by its Progress_Topic, AND SHALL grant `anon` no access to `realtime.messages` (Decision D23).
11. THE Research_Pipeline SHALL create no public Realtime channel and SHALL NOT rely on topic secrecy as an authorization mechanism (Decision D23).

### Requirement 20: Routes `research-create` and `research-status`

**User Story:** As a visitor or registered user, I want to start research and read its progress without an account, so that I can follow my own research and nobody else's.

#### Acceptance Criteria

1. THE `research-create` route SHALL accept `POST` only, with a JSON body of at most 8 KB, validated with the Spec 02 Configuration_Schema, AND SHALL reject any other method, content type, or oversized body with a controlled `ApiError`.
2. THE `research-create` route SHALL construct the Principal from verified credentials only: a User_Principal from a Supabase Auth access token verified by the Auth service, an Anonymous_Principal from the credential in the `x-anonymous-credential` header, or an Anonymous_Principal without a credential, AND SHALL ignore any owner identifier in the body.
3. WHEN the `CreateResearchSession` Use_Case succeeds, THE `research-create` route SHALL respond with `201`, the Session_View, the Progress_View, the Progress_Topic only when the Principal is a registered owner (Decision D23), and, only for a newly created anonymous visitor, the Anonymous_Credential once.
4. WHEN `research-create` has persisted the session, THE `research-create` route SHALL send one best-effort, non-blocking invocation hint to the Stage_Worker, AND the route SHALL NOT wait for the hint and SHALL NOT fail when the hint fails (Decision D3).
5. THE `research-status` route SHALL accept `GET` only with a UUID `id` query parameter, AND SHALL read the Anonymous_Credential only from the `x-anonymous-credential` header, never from the URL.
6. WHEN the Principal owns the Research_Session, THE `research-status` route SHALL respond with `200`, the Session_View, the Progress_View, and the Progress_Topic only when the Principal is a registered owner (Decision D23).
7. IF the Research_Session does not exist or belongs to another Owner, THEN THE `research-status` route SHALL respond with the same `404` `NOT_FOUND` `ApiError` in both cases, AND IF a credential is unknown or expired, THEN THE route SHALL respond with `401` `AUTHENTICATION_REQUIRED`.
8. THE routes SHALL map every failure through the Spec 02 Error_Mapper to an `ApiError` that excludes stack traces, causes, owner identifiers, credentials, SQL text, and rejected input values.
9. THE routes SHALL apply the CORS rule of the existing `health` function with the `ALLOWED_ORIGINS` list, no wildcard, AND SHALL treat CORS as no authorization mechanism.
10. THE routes SHALL write structured log entries with a request identifier, route name, status code, and duration, AND SHALL NOT log the credential, the access token, the Progress_Topic, or the request body.
11. THE Research_Pipeline SHALL NOT include the Anonymous_Credential, the Credential_Hash, or the Progress_Topic in any log message or analytics event.

### Requirement 21: Routes `research-worker`, `cache-stats`, and `cache-invalidate`

**User Story:** As a security reviewer, I want the worker and the cache administration routes reachable only by trusted server-side callers, so that visitors and registered users can never trigger execution or touch the cache.

#### Acceptance Criteria

1. THE `research-worker` route SHALL accept `POST` only, AND SHALL authorize the request by comparing the `x-worker-secret` header with the worker Internal_Secret in constant time, before reading the body or any queue.
2. THE `cache-stats` and `cache-invalidate` routes SHALL authorize the request by comparing the `x-admin-secret` header with the cache administration Internal_Secret in constant time, before reading the body or any table.
3. IF the secret header is missing or does not match, THEN THE route SHALL respond with `403` `FORBIDDEN`, perform no database operation, and give the same response for a missing and a wrong secret.
4. THE routes of this requirement SHALL ignore a Supabase Auth access token, so that a registered user token, an anonymous credential, or the publishable key grants no access.
5. THE `research-worker` route SHALL construct the System_Principal only after criterion 1 succeeds, AND the System_Principal SHALL NOT be constructed from request data.
6. THE worker Internal_Secret and the cache administration Internal_Secret SHALL be two distinct values, AND each SHALL be readable only by the Edge Functions that need it.
7. THE routes of this requirement SHALL accept the `Origin` of no browser, AND SHALL send no CORS allow header.
8. THE `cache-invalidate` route SHALL validate its body with a strict Zod schema of at most 4 KB (Requirement 18 criterion 4), AND the `cache-stats` route SHALL accept `GET` only with a validated date range.
9. THE Edge Function configuration SHALL document, for each route, whether the platform JWT verification is enabled and why, AND the route authorization of criteria 1 and 2 SHALL NOT depend on that setting.

### Requirement 22: Security of Jobs, Queue, and Persistence

**User Story:** As a security reviewer, I want job execution, queue messages, and persistence protected by explicit checks, so that nothing external can execute, replay, or corrupt research work.

#### Acceptance Criteria

1. THE Research_Pipeline SHALL validate every Stage_Message, route request, database function result, and cached value with a Zod schema before use.
2. THE Stage_Worker SHALL derive the Principal, the Research_Configuration, and the Scope_Limits from stored data and trusted configuration, AND SHALL NOT take any of them from a Stage_Message.
3. IF a Stage_Message names a session that is already `failed` or `completed`, THEN THE Stage_Worker SHALL NOT recover the session and SHALL NOT execute a stage (Requirement 7 criterion 10).
4. THE Research_Pipeline SHALL grant `service_role` alone the privilege to execute the database functions of this spec, AND a database test SHALL assert that `anon` and `authenticated` cannot execute them or select from the Stage_Queue tables.
5. THE Research_Pipeline SHALL store no provider credential, Internal_Secret, or Anonymous_Credential in a table, a Stage_Message, a log entry, a cache entry, or a Progress_Event.
6. THE Research_Pipeline SHALL pass Untrusted_Content, including extracted text and search snippets, to the model only through the Spec 03 `LLMProvider` separation of System_Instruction and Untrusted_Content, AND the Analysis_Facade SHALL construct no System_Instruction from Untrusted_Content.
7. THE Research_Pipeline SHALL log structured entries that carry a request or job identifier, never a secret, a credential, a session credential, a Progress_Topic, or a full payload.
8. WHEN the same Stage_Message is delivered more than once, THE Research_Pipeline SHALL produce no duplicate Research_Job, no duplicate Pool_Source, no duplicate `agent_runs` row for one attempt, and no second advance of the Research_Session (idempotent processing).
9. THE Research_Pipeline SHALL leave previously committed valid data unchanged WHEN any step fails, AND no failure SHALL mark a Research_Session `completed`.

### Requirement 23: Testing of the Research Pipeline

**User Story:** As a maintainer, I want deterministic tests for the pipeline's business rules, failure modes, and concurrency behavior, so that the pipeline stays reliable when providers and infrastructure fail.

#### Acceptance Criteria

1. THE Research_Pipeline SHALL include unit tests, over the In_Memory_Doubles and the Spec 03 In_Memory_Provider_Doubles, for the Job_Lifecycle, the Stage_Runner, the Retry_Policy, the Recovery_Sweep, the URL_Canonicalizer, the Cache_Key construction, the Cache_Manager, the Facades, the Research_Pool, the Budget_Enforcer, and the Progress_Reporter.
2. THE Research_Pipeline SHALL include the Property_Tests of Requirement 5 criterion 8, AND no other area SHALL use property-based testing in this spec (Decision D17).
3. THE Research_Pipeline SHALL include end-to-end pipeline tests over In_Memory_Doubles that run a session through all eight stages with test handlers, and that assert: the order of stages, the persisted job state of every stage, the final status `completed`, and the Progress_Views along the way.
4. THE Research_Pipeline SHALL include failure tests that assert: a failing handler at each of the eight stages leaves the session `failed` and never `completed`; a retryable Provider_Error is retried with the computed delay and a non-retryable one is not; `attempts` exhaustion fails the session with the mapped Failure_Code; a handler that fails after partial persistence does not advance the session; a stage timeout is classified as `timeout`; and a handler that resolves with the `continue` Stage_Outcome is re-invoked at the same stage, keeps its already-persisted progress, and is bounded by `max_attempts` (Decision D26).
5. THE Research_Pipeline SHALL include duplicate-delivery tests that deliver the same Stage_Message several times, sequentially and through `Promise.all`, and assert exactly one handler execution, one advance, and one next-stage request.
6. THE Research_Pipeline SHALL include the stale-message tests: a message for a stage that no longer matches the stored status is cancelled without a handler execution; a message for a failed session is cancelled; and the first-stage entry of Requirement 8 criterion 3 creates exactly one `audience_research` job despite the double request of Spec 02.
7. THE Research_Pipeline SHALL include interrupted-execution tests that simulate a worker crash after claim, after handler completion and before advance, and after advance and before the next request, and assert that the Recovery_Sweep repairs each case and that a second sweep changes nothing.
8. THE Research_Pipeline SHALL include cache tests for key consistency, key separation per parameter, hit, miss, TTL expiry with a controllable clock, manual invalidation per mode, rejection of failed and incomplete responses, hit-count updates, `CACHE_ENABLED` false, `CACHE_REFRESH_ENABLED` true and false, `CACHE_MAX_ENTRIES` eviction, no sharing of AI analyses between sessions, and schema re-validation of cached values.
9. THE Research_Pipeline SHALL include deduplication tests with N concurrent identical requests that assert exactly one external call, waiting callers that receive the result, release of the lock after a failure, recovery of an expired lock, a wait timeout that performs no external call, and non-corruption of the cache by concurrent writers.
10. THE Research_Pipeline SHALL include limits tests that assert refusal at each of the four limits, exact grants under concurrent reservations, no consumption on cache hits, and the `maxConcurrency` bound of the Concurrency_Limiter.
11. THE Research_Pipeline SHALL include database tests in `supabase/tests/db/` over a local or isolated database that assert: the new constraints and unique keys; the atomic operations under parallel connections (claim, enqueue, lock acquisition, reservation, conditional status update, capped insert); the privileges and RLS of Requirements 3 and 22; the survival of evidence and Pool_Source rows after each invalidation mode; and the migration on a database that already holds sessions.
12. THE Research_Pipeline SHALL include route tests for the five routes that assert: every method, content type, and size rejection; the authentication and authorization matrix (owner, other user, other anonymous session, expired credential, no credential, wrong secret, missing secret, user token on an internal route); the `404` equivalence of Requirement 20 criterion 7; and the absence of credentials, hashes, secrets, topics, and stack traces in every response and log entry.
13. THE Research_Pipeline SHALL include contract tests for the Stage_Message schema, including rejection of an unrecognized `schemaVersion` (Decision D25), the `ProgressViewSchema`, the route request and response schemas, and the Pipeline_Env_Schema, including malicious and malformed queue messages.
14. THE Research_Pipeline SHALL pass the default automated suite without network access, provider credentials, or a database, AND the database tests SHALL run only through `pnpm test:db` against a local or isolated target.
15. THE existing Research_Core and Provider_Integration tests SHALL keep their assertions textually unchanged and SHALL keep passing.
16. THE Research_Pipeline SHALL include a database test that asserts the `realtime.messages` Row Level Security policy of Requirement 19 criterion 10 grants a registered owner's authenticated client access to its own Progress_Topic and denies every other authenticated user and every anonymous caller (Decision D23).

### Requirement 24: Documentation

**User Story:** As a contributor, I want the pipeline documented where I look for it, so that I can run, test, and extend it.

#### Acceptance Criteria

1. THE `CONTRIBUTING.md` file SHALL describe the pipeline directory layout, the layer rules, the job lifecycle, the queue and worker flow, the cache layer and its key parameters, the Research_Pool, the progress mechanism, the five routes and their authorization, how to run the pipeline tests and the database tests, how to set the worker schedule and the Vault secrets, and the scope boundary of this spec.
2. THE `.env.example` file SHALL document each new variable of Requirement 2.
3. THE `supabase/config.toml` file SHALL list the five new functions with the JWT setting documented in Requirement 21 criterion 9.
4. THE Research_Pipeline SHALL record in `CONTRIBUTING.md` that Spec 05 owns the real Stage_Handlers and that a production deployment without them fails sessions closed (Decision D9).

### Requirement 25: Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Research Pipeline, so that Spec 05 can build the agents on top of it.

#### Acceptance Criteria

1. WHEN the aggregate `pnpm check` command runs on the committed Research_Pipeline, THE Monorepo SHALL report zero failures in type checking, linting, format verification, tests, database tests, and the existing guard checks.
2. THE Research_Pipeline SHALL satisfy `.kiro/steering/architecture.md`, `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, `.kiro/steering/security.md`, `.kiro/steering/testing.md`, and `.kiro/steering/coding-standards.md`.
3. THE Research_Pipeline SHALL keep the assertions of the existing Research_Core tests and of the Provider_Integration tests textually unchanged, AND IF any such test fails, including a failure caused by an environment or dependency change of this spec, THEN THE Research_Pipeline SHALL be treated as not satisfying this criterion.
4. THE Monorepo SHALL contain no unused dependency and no unused code introduced by this spec.
5. THE repository SHALL contain a migration file for every schema object that exists in the hosted project because of this spec.

## Decisions

**D1. Location and function layout. Proposed.** Domain, application, and infrastructure code stays under `supabase/functions/research/` as Spec 02 and Spec 03 established. The five Edge Functions are thin entry points in sibling directories, because Supabase deploys one function per directory and `scripts/run-deno.mjs` runs functions that have an `index.ts`. Related routes may share a function (`project-structure.md`), but the roles differ here: public user routes, a worker with a system secret, and administration with a separate secret. Separate functions give each its own `verify_jwt` and secret surface. Alternative: one `research` function with internal routing, rejected because it widens the secret and JWT surface of every route.

**D2. Queue.** One pgmq queue, `research_stages`, created by migration. The Stage_Message is `{ sessionId, stage }` only. Everything else comes from the database, so that a forged or replayed message cannot inject configuration or identity. Verified against the Supabase pgmq documentation: `pgmq.read` hides a message for a visibility timeout and increments its read count, `pgmq.set_vt` moves the timeout of one message, and `pgmq.archive` moves a message to the archive. pgmq has no built-in dead-letter queue or retry limit (Supabase documents none; community write-ups confirm it), so this spec bounds retries itself in `research_jobs.attempts` and archives poison messages. Supabase exposes queue functions through the Data API only when enabled, and this spec keeps that exposure off. Alternative: the message carries the job identifier, rejected because the `(session, stage)` pair is already the unique key.

**D3. Worker trigger. Proposed: `pg_cron` plus `pg_net`, with a best-effort hint from `research-create`.** A cron job calls the worker every few seconds (reference: 5 seconds) with the worker secret read from Vault. Stage transitions are fast to pick up because the worker also runs on the hint after create. Alternatives: a database webhook on each queue insert (lower latency, but retries and recovery still need a scheduler, so cron stays), and an HTTP call from the previous worker invocation (chains executions and hides failures). Open Question OQ2 asks for confirmation.

**D4. Atomic operations as database functions.** Every operation that needs atomicity across statements (enqueue, claim, retry, lock acquire and release, reservation, capped insert, cache upsert with eviction, metrics upsert, progress publish) is a database function called through the service-role client with `rpc`. Rationale: the PostgREST query builder cannot express these atomically, and the functions work equally for tests that use several connections. Alternative: a direct Postgres driver in Deno, rejected because it adds a second database access path and a dependency.

**D5. Job settings and reference values. Proposed, to be tuned in Spec 05.**

| Variable | Reference value | Purpose |
| --- | --- | --- |
| `STAGE_LEASE_SECONDS` | 180 | Lease length and Visibility_Timeout. |
| `STAGE_EXECUTION_TIMEOUT_MS` | 120000 | Abort deadline of one attempt. Must be below the lease. |
| `STAGE_MAX_ATTEMPTS` | 3 | Maximum attempts per Research_Job. |
| `STAGE_RETRY_BASE_DELAY_SECONDS` | 10 | First retry delay. |
| `STAGE_RETRY_MAX_DELAY_SECONDS` | 300 | Retry delay cap. |
| `WORKER_BATCH_SIZE` | 2 | Messages and parallel jobs per invocation. |
| `SESSION_STALL_TIMEOUT_SECONDS` | 900 | Age after which an idle Active session is failed. Must exceed the lease. |

The execution timeout must stay below the Edge Function wall-clock limit of the Supabase plan. The design phase verifies that limit against the current Supabase documentation.

**D6. First-stage entry.** Spec 02 requests `audience_research` while the session is `pending`, and the first `AdvanceResearchSession` requests it again. The `UNIQUE (research_session_id, stage)` constraint makes the second request a no-op. The runner performs the `pending` to `audience_research` advance when it holds the first message, so that the Spec 02 Use_Cases stay unchanged and each later stage is requested exactly by the advance that enters it.

**D7. Completion and the non-atomic gap.** Marking the job `completed` and advancing the session are two steps. The Recovery_Sweep repairs the crash between them (Requirement 11 criterion 4). Alternative: one database function that does both, rejected because it would bypass the Spec 02 Use_Case and duplicate the lifecycle rules in SQL.

**D8. Stage to agent mapping.** A fixed mapping in the Domain_Layer: `audience_research`, `pain_discovery`, `pain_validation` to `pain_hunter`; `market_research`, `market_gap_analysis` to `market_hunter`; `opportunity_generation`, `opportunity_evaluation` to `opportunity_architect`; `evidence_audit` to `evidence_auditor`. It feeds `agent_runs` and the progress view. Open Question OQ6 asks whether Spec 05 may refine it.

**D9. Missing handlers fail closed; AI analyses are session-scoped.** Production registers no test handler. Until Spec 05, a deployed worker fails each session with `internal_error` instead of reporting an empty research as `completed`. The AI cache key includes the session identifier (`scope_id`) so that a complete AI analysis is never shared between users or sessions (`architecture.md` section 5). The cache still serves retries and duplicate deliveries of the same session. The Analysis_Facade takes an Analysis_Descriptor because the Spec 03 `LLM_Request` carries no agent type, prompt version, or schema version, and the Spec 03 Port stays unchanged.

**D10. Cache categories and TTLs.** The initial values come from `architecture.md` section 5. The existing `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, and `AI_CACHE_TTL` remain the TTL of the uncategorized default and of AI analyses.

| Variable | Category | Reference value |
| --- | --- | --- |
| `CACHE_TTL_SEARCH_PROBLEMS` | problems and frustrations | 604800 (7 days) |
| `CACHE_TTL_SEARCH_GENERAL` | general searches | 604800 (7 days) |
| `CACHE_TTL_SEARCH_COMPETITORS` | competitors | 259200 (3 days) |
| `CACHE_TTL_SEARCH_PRICING` | pricing and plans | 86400 (24 hours) |
| `CACHE_TTL_SEARCH_TIME_SENSITIVE` | time-sensitive information | 43200 (12 hours) |
| `CACHE_TTL_EXTRACTION_COMMUNITY` | community posts | 604800 (7 days) |
| `CACHE_TTL_EXTRACTION_ARTICLE` | articles | 1209600 (14 days) |
| `CACHE_TTL_EXTRACTION_DOCUMENTATION` | official documentation | 2592000 (30 days) |
| `CACHE_TTL_EXTRACTION_PRICING` | pricing pages | 86400 (24 hours) |

Default category: `general` for search and `article` for extraction, except that an extraction of a Pool_Source with the Source_Type `community`, `tech_community`, or `developer_issues` defaults to `community_post`. Spec 05 may pass an explicit category.

**D11. `CACHE_MAX_ENTRIES` and refresh semantics.** The limit applies to each cache table separately. A write evicts expired rows first, then the rows closest to expiry. Eviction touches cache rows only. `CACHE_REFRESH_ENABLED` controls whether a caller may bypass the read with the `refresh` option; it does not trigger background refreshes.

**D12. Lock settings and reference values.**

| Variable | Reference value | Purpose |
| --- | --- | --- |
| `CACHE_LOCK_TTL_SECONDS` | 90 | Lock expiry. Must exceed the largest provider timeout (Spec 03 `LLM_TIMEOUT_MS` is 60000). |
| `CACHE_LOCK_WAIT_TIMEOUT_MS` | 30000 | Maximum wait of a deduplicated caller. |
| `CACHE_LOCK_POLL_INTERVAL_MS` | 250 | Polling interval of a waiter. |

A waiter that times out raises a retryable error and never calls the provider without the lock. This keeps the "no duplicate external work" guarantee of the acceptance criteria and accepts a retry as the cost.

**D13. Budget semantics.** Cache and pool hits consume no query, extraction, or analysis unit, because the limits protect external spend. Every sent request consumes a unit, including failed ones, so that retry loops cannot exceed the limit. `maxSources` bounds the Research_Pool, and the Search_Facade returns only pooled results.

**D14. Pool storage.** The Research_Pool uses the existing `sources` table with added provenance and content columns, instead of a new table, because `sources` already has the per-session unique canonical URL and cascades with the session. Extracted text lives in `sources` so that it survives cache expiry and invalidation and can feed Spec 05 evidence. At most 20 extractions of at most 50,000 characters keep a session near 1 MB.

**D15. Progress storage.** Budget counters live in a new `research_progress` table. Source counts are derived from `sources`. Stage states are derived from `research_jobs`. This avoids counters that can drift from their source rows.

**D16. Realtime mechanism. Proposed: unguessable public broadcast topic, with polling as the complete fallback.** Verified against the Supabase Realtime documentation: `realtime.send(payload, event, topic, private)` broadcasts from the database; private channels (the default) require an authenticated client and Row Level Security policies on `realtime.messages`; public channels accept anyone; a public message reaches only public channels. Spec 02 has no Supabase Auth identity for anonymous visitors, and anonymous sign-ins are disabled, so a private channel cannot authorize them. The proposal gives every visitor and user the same mechanism: a public channel whose topic is a keyed hash of the session identifier, returned only to the owner by `research-create` and `research-status`, carrying only the Progress_View (stage, counters, failure code). Residual risk: anyone who learns the topic can read progress counters, never content or identity. Variables: `PROGRESS_CHANNEL_SECRET` (at least 32 characters) and `PROGRESS_MIN_INTERVAL_MS` (reference 1000). Alternatives are listed in OQ1.

**D17. Property-based testing dependency. Proposed: `fast-check`, development dependency at the root, used only for job state transitions.** Job state transition invariants are the first area `.kiro/steering/testing.md` section 12 approves. `fast-check` has no runtime dependencies, runs under Vitest in Node.js, and the Research_Core tests already run under Vitest. Deno never imports it, because Deno executes only `mod.test.ts`. Verification step for the design phase: confirm the pinned version works with the pinned Vitest and records seeds on failure. Cache keys, URL canonicalization, and configuration stay example-based, as `testing.md` requires. Alternative: a hand-written generator, rejected because shrinking and seed replay are the reason to add a library.

**D18. Canonicalization rules.** The rule list of Requirement 13 is conservative: it never removes `www.`, never decodes reserved characters, and never follows redirects, because a wrong merge hides a source while a missed merge only costs one extra extraction. Lowercasing only scheme and host keeps path and query case, which can be significant.

**D19. Economic data cache.** The Economic_Data_Facade stores World Bank results in `search_cache` with the provider `world_bank`, so that no new cache table is needed. Its TTL category is `general` until OQ5 is answered. The key includes the Indicator_Code, the sorted country codes, the year range, and the provider configuration version.

**D20. Failure persistence.** Spec 02 Decision D2 deferred the Failure_Record columns. They are added here with a constraint that mirrors the domain invariant (a `failed` session has both fields, other sessions have neither), and the migration backfills any pre-existing failed row first.

**D21. Estimated savings.** The metric is the number of avoided external requests (cache hits) per Cache_Kind. The spec has no price list, so it reports counts and labels them estimates. Monetary conversion is left to a later spec.

**D22. Internal route authentication.** The worker and cache administration routes use two distinct shared secrets (`PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET`, each at least 32 characters) compared in constant time, and ignore Supabase Auth tokens. Rationale: `security.md` section 11 forbids cache administration reachable by visitors or registered users, and a user JWT has the same `authenticated` role as any other user. The worker secret also lives in Vault for the cron call. Alternative: the service role key as the bearer token, rejected because it spreads the most privileged key to a scheduled caller.

**D23. Anonymous Realtime progress (user decision, resolved).** Anonymous visitors receive progress only by polling `research-status` on a short client-side interval (recommended 2 to 3 seconds; Spec 06 tunes the exact interval), and `research-status` stays cheap enough to poll at that frequency (Requirement 19 criterion 8). Registered users additionally receive a private, Row Level Security-backed Supabase Realtime broadcast channel scoped to their own Research_Session, authorized by matching `auth.uid()` to the session's registered owner (Requirement 19 criteria 4, 5, and 10) — never a public channel and never a scheme whose authorization depends on topic secrecy. This resolves Open Question OQ1 and replaces, for anonymous visitors, the public HMAC-derived broadcast channel proposed in Decision D16. Rationale: a public Realtime channel has no authorization check beyond the secrecy of its topic, which fails the least-privilege principle, and `architecture.md` section 4 is explicit that "RLS does not replace application-level authorization" — a scheme with no RLS and only a secret topic is weaker still. Enabling Supabase anonymous sign-ins so that anonymous visitors could hold a private channel, as Decision D16's alternative (b) considered, would reverse the Spec 02 decision to keep anonymous access credential-based rather than identity-based, and is not adopted. Rejected alternative: keep the Decision D16 public channel for anonymous visitors and add a private channel only for registered users, rejected because it leaves the weaker public mechanism live for the audience least able to evaluate its residual risk.

**D24. Worker trigger (user decision, resolved).** The Stage_Worker is invoked by `pg_cron` scheduling a `pg_net` HTTP call into the `research-worker` Edge Function on a short fixed interval (the reference cadence of Decision D5), draining a bounded batch of ready Stage_Messages per invocation, together with the best-effort hint from `research-create` of Requirement 20 criterion 4 for faster first-stage pickup. This confirms Decision D3 as final and resolves Open Question OQ2. Rejected alternative: a database webhook on each Stage_Queue insert, rejected because the Stage_Worker is a batch-pull consumer that must also run the Recovery_Sweep and handle redeliveries that carry no new insert event; a webhook would still need a scheduler for those cases, so it adds a second trigger path without removing the need for `pg_cron`.

**D25. Queue message schema version (user decision, resolved).** The Stage_Message schema (Requirement 6 criterion 8) includes an integer `schemaVersion` field, fixed at `1` for this spec. The Stage_Worker rejects and archives a message whose `schemaVersion` it does not recognize, without attempting to process it (Requirement 7 criterion 5). This resolves Open Question OQ3 in favor of carrying a version field to allow a future rolling change of the message shape.

**D26. Handler continuation and the worker invocation budget (user decision, resolved).** A `StageHandler` may resolve with the Stage_Outcome `continue` in addition to `completed`, signaling that the stage needs another worker invocation to finish (Requirement 9 criterion 1). WHEN a Stage_Handler resolves with `continue`, THE Stage_Runner re-queues the same Research_Job for another attempt at the same stage, bounded by `max_attempts` like any other retry, and does not discard or reset progress the Stage_Handler already persisted (Requirement 8 criterion 15). The abort deadline of one worker invocation attempt is the configurable `PIPELINE_WORKER_BUDGET_MS`, defaulting to 100000 (100 seconds), which replaces the `STAGE_EXECUTION_TIMEOUT_MS` reference value of Decision D5 for this purpose; `PIPELINE_WORKER_BUDGET_MS` must stay below the Supabase Edge Function wall-clock limit — 150 seconds on the free plan and 400 seconds on paid plans — with headroom for the HTTP round trip and graceful shutdown. This resolves Open Question OQ4: a stage that issues several provider calls with retries cannot be guaranteed to finish inside one invocation, so the handler contract allows a resumable outcome rather than requiring Spec 05 to split such work into additional Research_Stages.

**D27. Economic data cache TTL (user decision, resolved).** World Bank indicator responses use a 30-day cache TTL, grouped with the `official documentation` category of the `architecture.md` TTL table rather than the `pricing` or `general search` category that Decision D19 used provisionally. This resolves Open Question OQ5: World Bank indicators are published annually and often lag a year or more, so a 30-day TTL loses little freshness while avoiding the churn that a shorter `pricing` or `general` category implies for data that rarely changes within a month.

**D28. Stage-to-agent mapping ownership (user decision, resolved).** The Research_Pipeline ships only the `StageHandler` Port and the Handler_Registry that handlers register against by stage name (Requirement 9); it defines no fixed mapping of Research_Stage to agent type and contains no agent-specific logic. This resolves Open Question OQ6 in favor of its second alternative and supersedes the fixed Domain_Layer mapping that Decision D8 proposed. Spec 05 owns the mapping: it registers its four agents' `StageHandler` implementations against the Handler_Registry at composition time, and each handler declares its own agent type for its `agent_runs` records (Requirement 8 criterion 14, Requirement 9 criterion 1). This spec's own tests use only the in-memory test handlers of Requirement 9 criterion 5, none of which declares a real agent type.

**D29. No handler registered (user decision, resolved).** In a deployment where the Handler_Registry holds no `StageHandler` for a requested stage, the Stage_Worker fails the Research_Session closed with the Failure_Code `internal_error` (Requirement 9 criterion 4), consistent with Decision D9. There is no demonstration or no-op mode and no configuration flag that lets a Research_Session reach `completed` without every stage's `StageHandler` actually running. This resolves Open Question OQ7: silently completing a session with no real findings would violate the product's "Evidence Before Ideas" principle (`product.md` section 3.2) and the rule that a failed or incomplete stage must never produce a false completion (Requirement 22 criterion 9).

## Open Questions

None. All questions are resolved by D23 to D29.
