# Implementation Plan: Research Pipeline

## Overview

Implementation language: TypeScript, as defined in the design (Node.js for Vitest and `packages/contracts`; Deno-compatible code under `supabase/functions/research/` and the five new Edge Function directories; SQL for migrations and database functions). Tasks are ordered by dependency: contracts schemas and the env schema, tooling and `.env.example`, pure domain modules (Job_Lifecycle, URL_Canonicalizer, with `fast-check` added when the first property test is written), application Ports, settings, progress logic, In_Memory_Doubles and Port_Contract_Suites, the cache key builders and Cache_Manager, the Budget_Enforcer and Facades, the Stage_Runner and Recovery_Sweep, migrations in the order the design lists, Supabase implementations and database functions with database tests, composition and Edge Function routes with authorization tests, security and reliability tests, documentation, and a final completion task.

**Dependency on Spec 03.** This spec implements against the Spec 03 Provider_Ports, normalized value schemas, `ProviderError`, `providerErrorToFailureCode`, URL_Guard, and In_Memory_Provider_Doubles. Spec 03 implementation must be completed before the tasks that import them: 5.1, 5.7, 7.2, 7.3, 7.4, 7.5, 9.1, 9.4, 9.6, and 15.3. Every automated test of this spec uses those doubles, never a real adapter and never the network.

**Testing conventions.** The design has ten Correctness Properties. Property 1 is the only generator-based property and uses `fast-check`, added as a root dev dependency in task 4.3 when its first test is written (Decision D17). Properties 2 and 7 to 10 are exhaustive or parametrized Vitest tests over fixed fixture lists. Properties 3 to 6 are database tests run through `pnpm test:db` over separate database connections. Each property test is tagged in its file with `// Feature: research-pipeline, Property N: <title>`. Test sub-tasks that Requirement 23 makes mandatory are not marked optional. Only tests that add coverage beyond those requirements carry the `*` postfix.

This spec adds no real Stage_Handler, no agent, no additional provider, no Redis, and no new workspace package. Existing Research Core and Provider Integration test assertions stay textually unchanged.

## Tasks

- [x] 1. Add Research Pipeline schemas to the contracts package
  - [x] 1.1 Implement the pipeline environment schema
    - Create `packages/contracts/src/pipeline-env.ts` with `PipelineEnvSchema`, `PipelineEnv`, and `parsePipelineEnv` for the variables of Decisions D5, D10, D12, D22, D23, D26 and the `RECOVERY_SWEEP_BATCH_SIZE` setting (INT-6)
    - Use a positive safe-integer refinement for integers and a minimum length of 32 characters for `PIPELINE_WORKER_SECRET` and `CACHE_ADMIN_SECRET`; hold no default values
    - Add the three cross-field refinements: `PIPELINE_WORKER_BUDGET_MS` below `STAGE_LEASE_SECONDS * 1000`, `STAGE_RETRY_MAX_DELAY_SECONDS` not below `STAGE_RETRY_BASE_DELAY_SECONDS`, and `SESSION_STALL_TIMEOUT_SECONDS` above `STAGE_LEASE_SECONDS`, each error naming both variables
    - Errors name the variable and never contain its value; leave `BackendEnvSchema`, `ResearchCoreEnvSchema`, and the provider env schema unchanged
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.9_

  - [x] 1.2 Implement the progress view and stage message schemas
    - Create `packages/contracts/src/progress-view.ts` with `RESEARCH_STAGE_NAMES` and a strict `ProgressViewSchema` (status, 1-based `currentStageIndex` or null, `activeAgentType` or null, exactly eight stage entries with a state of `pending`, `running`, `completed`, or `failed`, `sourcesFound`, `sourcesReusedFromCache`, optional `failureCode`, `updatedAt`), with no owner identifier, credential, job identifier, error message, or source content
    - Create `packages/contracts/src/stage-message.ts` with a strict `StageMessageSchema` (UUID `sessionId`, Research_Stage `stage`, integer `schemaVersion`) and the constant `STAGE_MESSAGE_SCHEMA_VERSION` set to 1
    - _Requirements: 6.8, 19.1, 19.6, 22.1_

  - [x] 1.3 Export the new schemas from the package entry point
    - Add named re-exports of the three new modules to `packages/contracts/src/index.ts`
    - Keep the package free of Node built-ins, React, Next.js, Supabase, and provider SDK imports and add no dependency beyond Zod
    - _Requirements: 1.7, 2.1_

  - [x] 1.4 Write tests for the pipeline environment schema
    - **Property 10: PipelineEnvSchema's cross-field checks reject exactly the documented boundary violations**
    - One valid fixture with the reference values of Decisions D5, D10, D12, and D26; for each variable a missing, empty, zero, negative, non-integer, and unsafe-integer case; for each secret a 31-character and a 32-character case
    - Fixtures for equal, one less, and one more on each of the three cross-field comparisons; assert errors name the variable or both variables and contain no attempted value
    - Assert `BackendEnvSchema`, `ResearchCoreEnvSchema`, and the provider env schema accept and reject exactly the same inputs as before
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 23.13**

  - [x] 1.5 Write contract tests for the progress view and stage message schemas
    - Progress view: accept a valid value; reject extra fields (`userId`, `jobId`, `errorMessage`, `credential`), seven or nine stage entries, an index of 0 or 9, an unknown state, and a non-ISO timestamp
    - Stage message: accept a valid value; reject a non-UUID `sessionId`, an unknown stage, a missing or non-integer `schemaVersion`, extra fields (`configuration`, `ownerId`), and non-object input
    - _Requirements: 6.8, 19.1, 19.6, 23.13_

- [x] 2. Apply tooling and configuration edits
  - [x] 2.1 Extend the root Vitest configuration
    - Add `supabase/functions/{research-create,research-status,research-worker,cache-stats,cache-invalidate}/**/*.test.ts` to `test.include` in `vitest.config.mjs`, following the `health` precedent
    - Confirm the existing network guard and credential removal in the Vitest setup apply to the new paths
    - _Requirements: 23.14, 25.1_

  - [x] 2.2 Document the pipeline variables in `.env.example`
    - Add a subsection in the Server_Secrets group after the cache settings with each `PipelineEnvSchema` variable, its reference value, and a one-line comment
    - Record `PIPELINE_WORKER_SECRET` and `CACHE_ADMIN_SECRET` by name with placeholder values only; use no `NEXT_PUBLIC_` prefix
    - _Requirements: 2.8, 24.2_

- [x] 3. Checkpoint - Contracts and tooling complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement the pure domain modules
  - [x] 4.1 Implement the Job_Lifecycle
    - Create `domain/job-lifecycle.ts` with `JOB_STATES`, `JobState`, `isTerminalJobState`, `JobSnapshot`, `JobEvent` (`claim`, `lease_takeover`, `complete`, `schedule_retry`, `fail`, `cancel`), `JobTransitionResult`, `applyJobEvent`, and `canTransition`
    - Return rejections (`INVALID_TRANSITION`, `ATTEMPTS_EXHAUSTED`, `LEASE_NOT_EXPIRED`) instead of throwing; never mutate the input; take `now` and `leaseSeconds` as arguments so the module imports nothing outside `domain/` and the contracts package
    - Set `finishedAt` and clear the lease on every Terminal_Job_State; require a Failure_Code on `fail`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 4.2 Implement the URL_Canonicalizer
    - Create `domain/url-canonicalizer.ts` with `canonicalizeUrl` returning `{ ok: true, url }` or `{ ok: false, reason }` for non-HTTP, over-long (more than 2048 characters), and credential-bearing URLs
    - Lowercase scheme and host, remove default ports, fragments, empty queries, `utm_*` and the listed tracking parameters, sort remaining parameters by name then value, resolve dot segments, remove one trailing slash from paths longer than one character, and uppercase percent-encoding without decoding reserved characters
    - Keep `www.`, never follow redirects, and never resolve DNS
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

  - [x] 4.3 Add `fast-check` and write the Job_Lifecycle property test
    - **Property 1: The Job_Lifecycle's invariants hold for every generated event sequence**
    - Add `fast-check` (pinned, verified against the pinned Vitest) as a root dev dependency only now, when its first test is written; add no other property-based dependency
    - Create `testing/arbitraries/job-state.arbitrary.ts` and a property test with at least 100 runs asserting: terminal states absorbing, `attempts` non-decreasing and never above `maxAttempts`, `completed` reached only from `running`, `finishedAt` set exactly in terminal states, a lease present exactly in `running`, and every state one of the five values
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6, 5.7, 5.8, 23.2**

  - [x] 4.4 Write tests for the Job_Lifecycle pairs and events
    - **Property 2: canTransition permits exactly the eight documented pairs over all 25 ordered JobState pairs**
    - Unit tests for each event: claim increments `attempts`, claim past `max_attempts` returns `ATTEMPTS_EXHAUSTED`, takeover before expiry returns `LEASE_NOT_EXPIRED`, takeover after expiry increments `attempts`, `fail` requires a code, and inputs are never mutated
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.9**

  - [x] 4.5 Write tests for URL canonicalizer idempotence
    - **Property 7: canonicalizeUrl is idempotent**
    - Fixed fixture list covering every rule of Requirements 13.3 to 13.5, plus rejection cases (non-HTTP scheme, 2049 characters, embedded credentials)
    - **Validates: Requirements 13.2, 13.3, 13.4, 13.5, 13.7**

  - [x] 4.6 Write tests for URL equivalence classes
    - **Property 8: canonicalizeUrl maps every member of an equivalence class to the same canonical form**
    - Fixed pairs differing only in tracking parameters, fragment, scheme and host case, default port, or parameter order; fixed non-equivalent pairs (path, non-default port, non-tracking parameter, `www.` prefix) map to different strings
    - **Validates: Requirements 13.6, 13.8**

- [x] 5. Implement application Ports, settings, progress logic, doubles, and contract suites
  - [x] 5.1 Define the pipeline Ports
    - Create under `application/ports/`: `job-repository.ts` (read and scan operations for the Recovery_Sweep), `cache-provider.ts` (`get`, `set`, `acquireLock`, `releaseLock`, `recordMetric`, and invalidation operations), `research-pool.ts`, `progress-reporter.ts`, `stage-queue-gateway.ts`, and `stage-handler.ts` (`StageHandler`, `StageOutcome`, `StageContext`, `StageServices`)
    - Type `StageServices` members as the Spec 03 Port interfaces they wrap; expose no raw Provider_Port, no database client, no owner identifier, and no Principal in `StageContext`
    - Use only domain types, contracts types, and Spec 03 types; no `infra/` import
    - _Requirements: 1.2, 1.4, 4.5, 9.1, 9.2, 9.7, 15.1_

  - [x] 5.2 Implement the pipeline settings type
    - Create `application/pipeline-settings.ts` with the `PipelineSettings` type and `toPipelineSettings(env, researchCoreSettings, cacheSettings)` deriving values from the validated env objects, including the Scope_Limits obtained only through `ScopeLimitsProvider`
    - Hold no fallback value in code
    - _Requirements: 2.7, 12.8_

  - [x] 5.3 Implement the progress view builder and Progress_Reporter
    - Create `application/progress-view.ts` with a pure builder that derives a `ProgressView` from the session, its jobs, and source counts (`sourcesFound` equals Pool_Sources, `sourcesReusedFromCache` equals those marked reused)
    - Create `application/progress-reporter.ts` with `makeProgressReporter` over a state reader Port and a publisher Port: publish on every status change for a registered owner only, publish counter updates at most once per `PROGRESS_MIN_INTERVAL_MS` per session with the latest counters, no-op for an anonymous owner, and log a structured entry without values and continue when publication fails
    - _Requirements: 19.1, 19.2, 19.3, 19.6, 19.9_

  - [x] 5.4 Implement the In_Memory_Doubles
    - Create under `testing/`: `in-memory-job-repository.ts`, `in-memory-cache-provider.ts` (controllable clock, hit counts, lock rows with expiry, metrics, `CACHE_MAX_ENTRIES` is not modeled), `in-memory-research-pool.ts`, `in-memory-progress-reporter.ts`, and `in-memory-stage-queue-gateway.ts` (visibility timeout, read counts, archive, delay)
    - Implement each conditional operation as one synchronous compare-and-swap block, following the Research Core repository double, with failure injection for every operation
    - Export nothing from `testing/` through `mod.ts`
    - _Requirements: 4.6, 23.1_

  - [x] 5.5 Implement the Port_Contract_Suites
    - Create under `testing/contracts/`: `job-repository.contract.ts`, `cache-provider.contract.ts` (get, set, expiry, hit count, single lock acquisition, takeover after expiry, owner-matched release), `research-pool.contract.ts` (first Provenance wins, cap refusal only for new URLs, content attached once, session scoping), `progress-reporter.contract.ts`, and `stage-queue-gateway.contract.ts`
    - Each exports a `run...ContractSuite(createImplementation)` function and uses only Port methods so the Supabase implementations can run the same suite
    - _Requirements: 4.6, 4.7, 12.5, 14.1, 14.2, 14.5, 14.9, 15.8, 16.1_

  - [x] 5.6 Run each suite against its In_Memory_Double
    - Add test files that invoke every suite from task 5.5 against the matching double
    - _Requirements: 4.6, 23.1_

  - [x] 5.7 Implement the Handler_Registry, Concurrency_Limiter, and test Stage_Handlers
    - Create `application/handler-registry.ts` (`makeHandlerRegistry` rejects a set that omits a stage or holds two handlers for one stage) and `application/concurrency-limiter.ts` (FIFO limiter with at most `maxConcurrency` concurrent operations)
    - Create `testing/test-stage-handlers.ts` with the no-op, failing, slow, partial-persistence (adds one Pool_Source then throws), and continuation (`continue` first, `completed` on a later attempt) handlers; production composition registers none of them
    - _Requirements: 9.3, 9.5, 12.6, 9.7_

  - [x] 5.8 Write tests for the registry, limiter, progress builder, and reporter
    - Registry: missing stage, duplicate stage, complete set, lookup of every stage
    - Limiter: never more than `maxConcurrency` concurrent operations, arrival order, release after failure
    - Progress builder: pending session, each running stage, failed session with Failure_Code, completed session, counts from sources, and a result that passes `ProgressViewSchema`
    - Reporter: registered owner receives status events, anonymous owner receives none, counter updates rate limited with a controllable clock and carrying the latest counters, publication failure neither throws nor fails the stage
    - _Requirements: 9.3, 12.6, 19.2, 19.3, 19.9, 23.1, 23.10_

- [x] 6. Implement the cache key builders and Cache_Manager
  - [x] 6.1 Implement cache categories and key builders
    - Create `application/cache/cache-category.ts` (`CACHE_CATEGORIES`, `defaultSearchCategory`, `defaultExtractionCategory`, `ttlSecondsFor` total over every category) and `application/cache/cache-key.ts` (`buildSearchCacheKey`, `buildExtractionCacheKey`, `buildAnalysisCacheKey` over sorted-key canonical JSON hashed with SHA-256 through `crypto.subtle`)
    - Normalize the search query (NFC, trim, collapse whitespace, lowercase) and sort languages; include every parameter of Requirements 15.2 to 15.4 and the `scope_id` for AI analyses
    - _Requirements: 15.2, 15.3, 15.4, 15.5, 15.11, 17.9_

  - [x] 6.2 Write tests for the cache key builders
    - **Property 9: Each Cache_Key builder treats every listed parameter as key material**
    - For each builder, vary one parameter at a time and assert the key changes; assert identical input (including after a JSON round-trip and key reordering) yields the same key; assert two sessions yield different AI analysis keys; assert `ttlSecondsFor` covers every category
    - **Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.16, 23.8**

  - [x] 6.3 Implement the Cache_Manager
    - Create `application/cache/cache-manager.ts` with `makeCacheManager` and `CacheWaitTimeoutError`: bypass everything when `CACHE_ENABLED` is false, honor `refresh` only when `CACHE_REFRESH_ENABLED` is true, read, acquire the lock, double-checked read, call the fetcher outside any open transaction, store, record metrics, release the lock in `finally`, poll while another holder works, and raise `CacheWaitTimeoutError` after `CACHE_LOCK_WAIT_TIMEOUT_MS` without calling the provider
    - Treat a cached value that fails its schema as a miss; store nothing for a failed or incomplete result; treat cache storage errors as a miss or skipped write with a structured log entry and no values
    - Inject the clock, id generator, and a `sleep` function so tests need no real timers
    - _Requirements: 15.6, 15.10, 15.12, 15.13, 15.17, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 18.1_

  - [x] 6.4 Write tests for the Cache_Manager
    - Hit, miss, TTL expiry with a controllable clock, hit-count update, manual invalidation per mode on the double, rejection of failed and incomplete responses, `CACHE_ENABLED` false, `CACHE_REFRESH_ENABLED` true and false, schema re-validation of a stale cached shape, and a storage error treated as a miss
    - Deduplication with N concurrent identical requests: exactly one fetcher call, waiters receive the result, lock released after a failure, expired lock recovered, wait timeout makes no external call, and concurrent writers leave one consistent entry
    - _Requirements: 15.6, 15.10, 15.12, 15.13, 15.17, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 23.8, 23.9_

- [x] 7. Implement the Budget_Enforcer and Facades
  - [x] 7.1 Implement the Budget_Enforcer
    - Create `application/budget-enforcer.ts` with `BudgetExceededError` (names the limit), a counter Port over `research_progress`, `makeBudgetEnforcer`, and an In_Memory_Double of the counter Port under `testing/` with atomic reservation
    - Refuse a reservation at the limit without changing the counter; count every sent request including failures and release nothing after a failure
    - _Requirements: 12.1, 12.2, 12.4, 12.7, 12.8_

  - [x] 7.2 Implement the Search_Facade and Extraction_Facade
    - Create `application/facades/search-facade.ts` (validate request, cache, deduplicate, reserve a query unit inside the fetcher, call the wrapped provider, canonicalize and pool results, return only Pool_Sources, mark cache reuse, update counters) and `application/facades/extraction-facade.ts` (URL_Guard before the canonicalizer, return pooled content before any cache read, then cache, reserve an extraction unit, call the wrapped provider, attach content)
    - Pass Provider_Errors through unchanged, never retry, never alter the Spec 03 Port interfaces, and receive every collaborator as a constructor dependency
    - _Requirements: 12.3, 13.9, 13.10, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 17.1, 17.2, 17.5, 17.6, 17.7_

  - [x] 7.3 Implement the Analysis_Facade and Economic_Data_Facade
    - Create `application/facades/analysis-facade.ts` (`analyze(request, descriptor)`, AI cache key including `scope_id`, re-validate cached results with the current Output_Schema, never cache a rejected response, reserve an analysis unit) and `application/facades/economic-data-facade.ts` (cache under the `world_bank` provider with the 30-day TTL, add each observation to the Research_Pool as an `official_statistics` source)
    - Construct no System_Instruction from Untrusted_Content and put no readable content, session identifier, or credential in a Cache_Key
    - _Requirements: 15.4, 15.10, 17.3, 17.4, 17.8, 17.9, 22.6_

  - [x] 7.4 Write tests for the Facades
    - Using the Spec 03 In_Memory_Provider_Doubles: order of operations per Facade, cache hit returns an equal value without a provider call or budget unit, Pool_Source provenance and reused-from-cache marker, pooled extraction content returned without a cache read, URL_Guard rejection before the cache, canonicalizer rejection ignored by the pool, Provider_Error passthrough, analysis cache not shared between two sessions, rejected output never cached, and economic observations pooled with the 30-day TTL
    - _Requirements: 12.3, 13.10, 14.4, 14.6, 14.7, 14.8, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.8, 23.1, 23.8_

  - [x] 7.5 Write tests for budget, pool, and limit enforcement
    - **Property 6 (in-memory counterpart): reservations grant exactly the remaining units**
    - Refusal at each of the four limits (queries, extractions, analyses, sources), exact grants under concurrent reservations, no consumption on cache or pool hits, failed requests still counted, an existing URL never refused at the source cap, and the `maxConcurrency` bound through the Facades
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 23.10**

- [x] 8. Checkpoint - Domain, application building blocks, cache, and Facades complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Implement the Stage_Runner and Recovery_Sweep
  - [x] 9.1 Implement failure classification and the Retry_Policy
    - Create `application/retry-policy.ts` with `classifyStageFailure` (Provider_Error through `providerErrorToFailureCode`, `BudgetExceededError` to `limit_exceeded`, `CacheWaitTimeoutError` and `StageTimeoutError` to `timeout`, everything else to `internal_error`) and the retry delay computation with the `retryAfterSeconds` rule capped at `STAGE_RETRY_MAX_DELAY_SECONDS`
    - Store only a Failure_Code and a fixed error code, never an error message or response body
    - _Requirements: 10.1, 10.2, 10.3, 10.5, 10.6_

  - [x] 9.2 Implement the Stage_Runner
    - Create `application/use-cases/run-stage-job.ts` with `makeRunStageJob`: re-read the session, cancel the job for a terminal session, perform the `pending` to `audience_research` entry advance and accept `already_advanced`, cancel a stale message, fail closed for a missing handler, record an `agent_runs` row with the handler's agent type, build a `StageContext` without the owner, execute the handler, mark the job `completed` before calling `AdvanceResearchSession`, re-queue on `continue`, and apply the Retry_Policy or fail the job and call `FailResearchSession` on error
    - Make every job and session write conditional on the lease owner so a duplicate delivery cannot apply bookkeeping twice, and treat `already_terminal` as success
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.13, 8.14, 8.15, 9.4, 10.4, 10.8, 10.9, 22.8_

  - [x] 9.3 Implement the Recovery_Sweep
    - Create `application/use-cases/run-recovery-sweep.ts` with `makeRunRecoverySweep` and `RecoverySweepCounts`: five bounded passes (expired leases at `max_attempts` fail with `timeout`, completed jobs ahead of their session re-advance, missing current-stage requests and stalled `pending` sessions re-request, stalled active sessions fail with `timeout`, orphaned jobs of terminal sessions are cancelled and archived)
    - Authorize as the System_Principal, repair only through Use_Cases and conditional operations, bound each pass by `RECOVERY_SWEEP_BATCH_SIZE`, and report counts only
    - _Requirements: 8.12, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11_

  - [x] 9.4 Write tests for failure classification and the Retry_Policy
    - Each Provider_Error code (retryable and not), budget refusal, cache wait timeout, stage timeout, and unknown error mapped to the expected Failure_Code and retry decision; computed delay at each attempt; `retryAfterSeconds` precedence and cap; `attempts` exhaustion fails the session with the mapped code; nothing but a code stored
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 23.4_

  - [x] 9.5 Write Stage_Runner tests for ordering, stale messages, and duplicate delivery
    - First-stage entry creates exactly one `audience_research` job despite the double request of Spec 02; stale message cancelled without a handler execution; message for a failed session cancelled; missing handler fails the session closed without retry; `continue` re-invokes the same stage, keeps persisted progress, never advances, and is bounded by `max_attempts`
    - The same message delivered several times, sequentially and through `Promise.all`: exactly one handler execution, one advance, one next-stage request
    - _Requirements: 8.3, 8.4, 8.15, 9.4, 22.8, 23.4, 23.5, 23.6_

  - [x] 9.6 Write end-to-end pipeline and failure tests over the doubles
    - Run a session through all eight stages with the no-op handler and assert stage order, persisted job state per stage, final `completed`, and the Progress_Views along the way
    - A failing handler at each of the eight stages leaves the session `failed` and never `completed`; a handler that fails after partial persistence does not advance the session and its pooled source survives; a stage timeout is classified `timeout`; completion only after every stage job is `completed`
    - _Requirements: 8.9, 8.10, 9.5, 22.9, 23.3, 23.4_

  - [x] 9.7 Write Recovery_Sweep and interrupted-execution tests
    - Simulate a crash after claim, after handler completion and before advance, and after advance and before the next request; assert each sweep repairs the case and a second sweep changes nothing; cover each of the five passes, the bound per category, and that a leased running job with attempts remaining is left alone
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 23.7_

- [x] 10. Checkpoint - Runner and sweep complete over the doubles
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Write the migrations
  - [x] 11.1 Write the core schema migration
    - Create `supabase/migrations/20250115000000_research_pipeline_core.sql`: add `failure_code` and `failed_at_status` to `research_sessions` with their CHECK constraints, backfilling existing `failed` rows first; add the lease, `message_id`, `failure_code`, and `max_attempts` columns to `research_jobs` (temporary default dropped in the same file) with the finished-at and lease constraints; create `research_progress` and `cache_metrics`; add the `sources` provenance and content columns with the origin and source type CHECKs; add the cache table columns
    - Add `updated_at` triggers, enable RLS, define no policy, revoke privileges from `anon` and `authenticated` on the new tables, and mark every data-losing statement with the `data-safety` marker if any
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.10, 3.11, 3.12_

  - [x] 11.2 Write the queue and job function migration
    - Create `supabase/migrations/20250115000100_research_pipeline_queue.sql`: install `pgmq` in the `extensions` schema, create the `research_stages` queue, enable RLS on its tables, and define `request_stage`, `read_stage_messages`, `claim_stage_job`, `complete_stage_job`, `fail_stage_job`, `cancel_stage_job`, and `requeue_stage_job` as `SECURITY DEFINER` functions with an empty `search_path`
    - Revoke `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` and grant it to `service_role` only; grant nothing on `pgmq` to `anon` or `authenticated`
    - _Requirements: 3.8, 3.9, 6.2, 6.3, 6.4, 6.5, 6.7, 7.2, 10.9, 22.4_

  - [x] 11.3 Write the cache function migration
    - Create `supabase/migrations/20250115000200_research_pipeline_cache_functions.sql`: `cache_get_*` and `cache_set_*` per cache table (database-clock expiry, atomic hit count, `INSERT ... ON CONFLICT` upsert, eviction in the same call), `acquire_cache_lock`, `release_cache_lock`, `record_cache_metric`, and the four invalidation functions touching cache tables only
    - Revoke from `PUBLIC`, `anon`, and `authenticated`; grant to `service_role` only
    - _Requirements: 3.9, 15.7, 15.8, 15.9, 15.14, 15.15, 16.1, 16.7, 18.1, 18.5, 18.6, 18.7_

  - [x] 11.4 Write the budget and pool migration
    - Create `supabase/migrations/20250115000300_research_pipeline_budget_pool.sql`: `reserve_budget` with one static branch per counter, `add_pool_source`, and `attach_pool_content`, with the same privilege pattern
    - _Requirements: 3.9, 12.1, 12.4, 12.5, 14.2, 14.5_

  - [x] 11.5 Write the progress and Realtime migration
    - Create `supabase/migrations/20250115000400_research_pipeline_progress_realtime.sql`: `publish_progress_event` calling `realtime.send` with `private` true for a registered owner only, and exactly one `CREATE POLICY` on `realtime.messages` for `authenticated` matching `auth.uid()` to the owner of the session in the `progress:` topic
    - Do not emit `ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY`; add a comment recording that the platform already enables it; define no `anon` policy
    - _Requirements: 3.9, 3.15, 19.4, 19.5, 19.10, 19.11_

  - [x] 11.6 Write the worker schedule migration
    - Create `supabase/migrations/20250115000500_research_pipeline_worker_schedule.sql`: enable `pg_cron` and `pg_net`, and schedule the `research-worker` invocation every 5 seconds reading `project_url` and `pipeline_worker_secret` from Vault, wrapped in a guard that raises a notice and skips scheduling when either secret does not exist
    - Contain no secret value
    - _Requirements: 3.14_

  - [x] 11.7 Verify migration safety and drift checks
    - Run `pnpm check:migrations` and the schema drift check against the new migrations and fix any violation; add or extend `scripts/` tests only if a new rule is needed
    - _Requirements: 3.12, 3.13, 25.5_

- [x] 12. Implement Supabase repositories and database tests
  - [x] 12.1 Implement the Supabase client and Spec 02 repositories
    - Create `infra/supabase-client.ts` (the only `@supabase/supabase-js` import site, added through the `deno.json` import map) and `infra/supabase-research-session-repository.ts` and `infra/supabase-anonymous-session-repository.ts` calling database functions through `rpc`
    - Perform the capped insert, conditional status update (storing the Failure_Record in the same statement), and conditional ownership change atomically; return explicit not-applied results; raise errors that exclude connection strings, keys, SQL text, and row contents
    - Add the database functions these repositories need (`insert_session_if_under_cap`, `conditional_update_session_status`, `conditional_change_session_owner`) to a migration file with the same privilege pattern
    - _Requirements: 1.7, 4.1, 4.2, 4.3, 4.4, 4.8, 4.9_

  - [x] 12.2 Implement the job repository, QueueStageScheduler, and queue gateway
    - Create `infra/supabase-job-repository.ts`, `infra/queue-stage-scheduler.ts` (calls `request_stage`, returns `{ ok: false, cause }` and never throws), and `infra/supabase-stage-queue-gateway.ts` (read, archive, delay)
    - _Requirements: 4.5, 6.1, 6.2, 6.3, 6.6, 6.7, 6.10_

  - [x] 12.3 Implement the SupabaseCacheProvider
    - Create `infra/supabase-cache-provider.ts` dispatching one `get` and `set` pair per Cache_Kind to the matching database functions, plus lock, metric, and invalidation calls; touch cache tables only
    - _Requirements: 15.1, 15.7, 15.8, 15.9, 15.14, 15.15_

  - [x] 12.4 Implement the Supabase pool, budget counter, and progress adapters
    - Create `infra/supabase-research-pool.ts`, `infra/supabase-budget-counter.ts`, and `infra/supabase-progress-adapters.ts` (state reader and publisher Ports of task 5.3, publishing through `publish_progress_event`)
    - _Requirements: 4.6, 12.1, 14.1, 19.3, 19.4_

  - [x] 12.5 Run the Port_Contract_Suites against the Supabase implementations
    - In `supabase/tests/db/`, run the existing Spec 02 `ResearchSessionRepository` and `AnonymousSessionRepository` suites unchanged, and the new job repository, cache provider, research pool, progress, and queue gateway suites, against a provisioned test database
    - _Requirements: 4.7, 23.11_

  - [x] 12.6 Write database tests for constraints and the migration
    - New constraints and unique keys (failure invariant on both tables, lease and finished-at pairing, source type and origin checks, the reused `research_jobs_session_stage_unique`), the migration applied to a database that already holds sessions including a `failed` row, and non-negative counters
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 23.11_

  - [x] 12.7 Write database concurrency tests
    - **Property 3: request_stage is idempotent and exactly-once under N concurrent callers**
    - **Property 4: claim_stage_job grants the lease to exactly one of N concurrent claimants**
    - **Property 5: acquire_cache_lock grants the lock to exactly one of N concurrent acquirers, and a crashed holder's expired lock is recoverable**
    - **Property 6: reserve_budget grants exactly limit of N concurrent reservations**
    - Drive each function through `Promise.all` over separate database connections; also cover the conditional status update, the capped insert, a missing session creating no job or message, and lock deduplication with one external call
    - **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.7, 7.2, 12.1, 12.4, 16.1, 16.9, 23.9, 23.10, 23.11**

  - [x] 12.8 Write database privilege tests
    - `anon` and `authenticated` cannot execute any pipeline function, select from the Stage_Queue tables, or read the cache, `research_jobs`, `research_progress`, or `cache_metrics` tables
    - _Requirements: 3.8, 3.9, 3.10, 18.8, 22.4, 23.11_

  - [x] 12.9 Write database tests for evidence survival under invalidation
    - Every invalidation mode (`key`, `category`, `expired`, `session_analyses`) and `CACHE_MAX_ENTRIES` eviction leave every evidence row and Pool_Source row untouched, and active lock holders are unaffected
    - _Requirements: 15.15, 18.5, 18.6, 18.7, 23.11_

  - [x] 12.10 Write the Realtime authorization database test
    - Assert the registered owner's authenticated client can read its own `progress:<id>` topic; every other authenticated user and every anonymous caller is denied; assert `realtime.messages` already has RLS enabled without this migration changing it
    - _Requirements: 3.15, 19.10, 23.16_

- [x] 13. Checkpoint - Migrations, Supabase implementations, and database tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Implement composition and Edge Function routes
  - [x] 14.1 Implement the composition root and the `mod.ts` exports
    - Create `infra/internal-secret.ts` (constant-time comparison) and `infra/pipeline-composition.ts` (`makePipelineComposition` wiring repositories, scheduler, Cache_Manager, Facades, Budget_Enforcer, Handler_Registry with no handlers, Stage_Runner, Recovery_Sweep) that refuses to start unless `CACHE_LOCK_TTL_SECONDS * 1000` exceeds the largest provider timeout
    - Export the new Ports, schemas, factories, and types from `mod.ts` and nothing from `testing/`
    - _Requirements: 1.10, 2.6, 2.7, 9.5, 21.1, 21.2_

  - [x] 14.2 Implement `research-create` and `research-status`
    - Create the two function directories with `index.ts` and `deno.json`: request parsing, Principal construction from verified credentials only (Auth token or `x-anonymous-credential` header, never the body or URL), size and method limits, a best-effort non-blocking worker hint after create, the Progress_View and the Progress_Topic only for a registered owner, one identical `404` for a missing or foreign session, CORS from `ALLOWED_ORIGINS`, structured logs without credentials, topics, or bodies
    - _Requirements: 1.3, 19.7, 19.8, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9, 20.10, 20.11_

  - [x] 14.3 Implement `research-worker`
    - Create the function with `index.ts` and `deno.json`: `POST` only, constant-time `x-worker-secret` check before reading the body or any queue, `403` identical for a missing and a wrong secret, run the Recovery_Sweep, read up to `WORKER_BATCH_SIZE` messages, validate each against `StageMessageSchema`, archive invalid, unrecognized-version, unknown-job, and terminal-job messages, claim, run under an abort signal of `PIPELINE_WORKER_BUDGET_MS` with at most `WORKER_BATCH_SIZE` concurrent jobs, archive after completion, return counts only, and send no CORS header
    - _Requirements: 6.9, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 21.1, 21.3, 21.4, 21.5, 21.7, 22.2, 22.3_

  - [x] 14.4 Implement `cache-stats` and `cache-invalidate`
    - Create both functions: constant-time `x-admin-secret` check first, `GET` with a validated range of at most 90 days returning per-kind counts, expired counts, hit sums, daily counters, and the labeled estimate of avoided requests; `POST` with a strict Zod body of at most 4 KB selecting exactly one mode, deleting cache rows only, returning per-kind counts, and writing an audit log entry without secrets; no CORS header
    - _Requirements: 18.2, 18.3, 18.4, 18.5, 18.6, 21.2, 21.3, 21.4, 21.6, 21.7, 21.8_

  - [x] 14.5 Configure the functions
    - Add the five functions to `supabase/config.toml` with `verify_jwt` false for all five (the handlers authenticate themselves; a Bearer equal to the project anon/publishable key is anonymous), each with a comment naming what authorizes it
    - Confirm `scripts/run-deno.mjs` dispatches the five functions and still skips `supabase/functions/research/`; add a case to `scripts/run-deno.test.ts`
    - _Requirements: 1.3, 1.11, 21.9, 24.3_

  - [x] 14.6 Write route tests
    - Every method, content type, and size rejection; the authorization matrix (owner, other user, other anonymous session, expired credential, no credential, wrong secret, missing secret, a user token and the publishable key presented to internal routes); the `404` equivalence; Progress_Topic returned to a registered owner only; no credentials, hashes, secrets, topics, or stack traces in any response or log entry
    - _Requirements: 19.7, 20.1, 20.2, 20.7, 20.8, 20.10, 20.11, 21.1, 21.2, 21.3, 21.4, 21.7, 23.12_

  - [x] 14.7 Write worker batch tests
    - Over the doubles: consumption bounded by `WORKER_BATCH_SIZE`, lease held by another invocation leaves the message untouched, terminal job archives, malformed and unknown-version messages archive without execution, abort budget classified as `timeout`, summary contains counts only
    - _Requirements: 7.1, 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 23.13_

- [x] 15. Write security and reliability tests
  - [x] 15.1 Extend the Architecture_Test
    - Fail when `domain/` or `application/` contains `@supabase/supabase-js`, `pgmq`, `node:`, or a `Deno` reference, when `StageContext` or `StageServices` exposes a Provider_Port, a database client, or a repository, or when a circular import exists; add negative checks proving each rule can fail
    - _Requirements: 1.2, 1.4, 1.9_

  - [x] 15.2 Write malicious input and leak tests
    - Queue messages with SQL-like, oversized, wrong-type, and extra-field content; a forged message cannot inject configuration, identity, or a stage for a terminal session; serialization of `ProgressView`, route responses, and Application_Errors contains no credential, hash, secret, topic, or stack; cache keys contain no readable content or session identifier
    - _Requirements: 17.9, 22.1, 22.2, 22.5, 22.7, 23.13_

  - [x] 15.3 Write reliability failure tests
    - Over the doubles: unavailable and rate-limited providers retried with the computed delay, non-retryable provider failure failing the session, cache storage failure treated as a miss, queue publication failure from the scheduler returning `{ ok: false }` and failing the session through the Spec 02 use case, a worker crash between job completion and advance repaired, and previously committed data unchanged after each failure
    - _Requirements: 6.6, 15.17, 22.9, 23.4, 23.7_

  - [x] 15.4 Write the Deno portability test for the pipeline
    - Extend the research portability test so `deno check` passes on `mod.ts` and on each of the five Edge Function entry points, skipping with an explicit log line when Deno is not installed
    - _Requirements: 1.11, 23.14_

- [x] 16. Update the contributor documentation
  - [x] 16.1 Add the Research Pipeline section to `CONTRIBUTING.md`
    - Describe the directory layout, layer rules, job lifecycle, queue and worker flow, cache layer and key parameters, Research_Pool, progress mechanism (polling for anonymous visitors, private Realtime for registered owners), the five routes and their authorization, how to run the pipeline tests and `pnpm test:db`, the one-time Vault secret commands and worker schedule, and the scope boundary
    - State that Spec 05 owns the real Stage_Handlers and that a deployment without them fails sessions closed
    - _Requirements: 24.1, 24.4_

- [x] 17. Final checkpoint - Completion
  - Run the aggregate `pnpm check` and ensure type checking, linting, formatting, tests, database tests, and the existing guard checks report zero failures
  - Confirm the existing Research Core and Provider Integration test assertions are textually unchanged and still pass, and that no unused dependency or code was introduced
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 25.1, 25.2, 25.3, 25.4, 25.5_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every test required by Requirement 23 is a non-optional task
- Each task references specific requirements for traceability
- Only Property 1 uses generator-based testing (`fast-check`); every other property is an exhaustive, parametrized, or database test
- This spec implements against Spec 03 Ports and doubles, so Spec 03 implementation must be completed before the tasks that import them
- The default suite needs no network, database, or provider credentials; database tests run only through `pnpm test:db` against a local or isolated target

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4", "1.5"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.1", "4.2"] },
    { "id": 5, "tasks": ["4.3", "4.4", "4.5", "4.6", "5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3", "5.5", "5.7"] },
    { "id": 7, "tasks": ["5.4", "5.8", "6.1"] },
    { "id": 8, "tasks": ["5.6", "6.2", "6.3", "7.1"] },
    { "id": 9, "tasks": ["6.4", "7.2", "7.3"] },
    { "id": 10, "tasks": ["7.4", "7.5"] },
    { "id": 11, "tasks": ["8"] },
    { "id": 12, "tasks": ["9.1"] },
    { "id": 13, "tasks": ["9.2", "9.3"] },
    { "id": 14, "tasks": ["9.4", "9.5", "9.6", "9.7"] },
    { "id": 15, "tasks": ["10"] },
    { "id": 16, "tasks": ["11.1"] },
    { "id": 17, "tasks": ["11.2", "11.3", "11.4", "11.5", "11.6"] },
    { "id": 18, "tasks": ["11.7"] },
    { "id": 19, "tasks": ["12.1", "12.2", "12.3", "12.4"] },
    { "id": 20, "tasks": ["12.5", "12.6", "12.7", "12.8", "12.9", "12.10"] },
    { "id": 21, "tasks": ["13"] },
    { "id": 22, "tasks": ["14.1"] },
    { "id": 23, "tasks": ["14.2", "14.3", "14.4"] },
    { "id": 24, "tasks": ["14.5"] },
    { "id": 25, "tasks": ["14.6", "14.7"] },
    { "id": 26, "tasks": ["15.1", "15.2", "15.3", "15.4"] },
    { "id": 27, "tasks": ["16.1"] },
    { "id": 28, "tasks": ["17"] }
  ]
}
```
