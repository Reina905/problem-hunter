# Implementation Plan: Research Core

## Overview

Implementation language: TypeScript (Node.js for Vitest and `packages/contracts`; Deno-compatible code under `supabase/functions/research/`), as defined in the design. Tasks are ordered by dependency: contracts schemas and the env schema, tooling edits (Vitest include and alias, TypeScript projects, `run-deno.mjs` eligibility, `.env.example`), the domain layer, application errors, ports, and use cases, in-memory doubles and the test harness, default adapters and `mod.ts`, port contract suites, use case tests, concurrency tests, architecture and portability tests, serialization tests, documentation, and a final checkpoint.

The design's ten Correctness Properties are exhaustive or parametrized tests over small enumerated domains (Decision D3). Per `.kiro/steering/testing.md` §12, no property-based testing library is added. Each property has its own test sub-task and is tagged in its test file with `// Feature: research-core, Property N: <title>`.

Test sub-tasks that Requirements 2, 15, and 16 make mandatory are not marked optional. Only tests that add coverage beyond those requirements carry the `*` postfix. This spec adds no Supabase repository, no Edge Function route, no migration, no provider code, and no runtime dependency other than Zod.

## Tasks

- [x] 1. Add Research Core schemas to the contracts package
  - [x] 1.1 Implement the research configuration schemas
    - Create `packages/contracts/src/research-configuration.ts` with `ConfigurationInputSchema` (strict object: `audience`, `region`, optional `industry`, `languages`) and `ResearchConfigurationSchema` (transform to NFC, trim, collapse whitespace, lowercase and de-duplicate language codes, drop empty industry, then enforce length limits, ISO 639-1 shape, and 1 to 5 languages)
    - Reject control characters other than ordinary whitespace and bidirectional override or isolate characters (U+202A to U+202E, U+2066 to U+2069) in every text field
    - Failure details carry field paths and rule names only, never rejected values
    - Export the inferred `ConfigurationInput` and `ResearchConfiguration` types
    - _Requirements: 1.3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4.1, 4.2, 4.3, 4.4, 4.5_

  - [x] 1.2 Implement the session view schema and failure codes
    - Create `packages/contracts/src/session-view.ts` with `FAILURE_CODES` (`provider_error`, `invalid_output`, `timeout`, `limit_exceeded`, `internal_error`), `FailureCodeSchema`, and a strict `SessionViewSchema` (`id` UUID, `status` from `SessionStatusSchema`, `configuration`, `scope: "standard"`, optional `failureCode`, `isSaved`, ISO `createdAt` and `updatedAt`)
    - Include no owner identifier, credential, credential hash, or cause field
    - _Requirements: 1.3, 5.1, 5.6, 6.1, 10.5, 10.7_

  - [x] 1.3 Implement the Research Core environment schema
    - Create `packages/contracts/src/research-core-env.ts` with `ResearchCoreEnvSchema` for the eight variables (`ANONYMOUS_SESSION_TTL_SECONDS`, the five `SCOPE_STANDARD_MAX_*`, `ANONYMOUS_MAX_ACTIVE_SESSIONS`, `USER_MAX_ACTIVE_SESSIONS`) and `parseResearchCoreEnv`
    - Use a shared positive safe-integer refinement; a missing, zero, negative, non-integer, or unsafe value fails with the variable name and never the value
    - Add the cross-field rule that `SCOPE_STANDARD_MAX_EXTRACTIONS` must not exceed `SCOPE_STANDARD_MAX_SOURCES`, naming both variables
    - Leave `BackendEnvSchema` and `parseBackendEnv` unchanged and hold no fallback values in code
    - _Requirements: 1.3, 6.2, 6.3, 6.4, 6.5, 6.6, 9.1_

  - [x] 1.4 Export the new schemas from the package entry point
    - Add named re-exports for the three new modules to `packages/contracts/src/index.ts`
    - Keep the package free of Node built-ins, React, Next.js, Supabase, and provider SDK imports and add no dependency beyond Zod
    - _Requirements: 1.3, 1.8_

  - [x] 1.5 Write tests for the configuration schema
    - **Property 1: Normalization is idempotent**
    - **Property 2: Normalization round-trips through JSON**
    - Parametrized tests over a fixed fixture list of representative and boundary inputs (length limits 2 and max, NFC versus NFD text, whitespace runs, empty industry, duplicate and mixed-case language codes, six languages, non-string fields, missing fields, extra fields including `scope`, `sources`, `status`, `userId`, `anonymousSessionId`, `isSaved`, control characters, bidirectional characters)
    - Assert idempotence (parse the normalized output again) and JSON round-trip equality for every accepted fixture
    - Assert failure details contain field paths and rule names and never the rejected values
    - **Validates: Requirements 3.1 to 3.9, 4.1 to 4.7, 16.1**

  - [x] 1.6 Write tests for the Research Core environment schema
    - One valid fixture with the D4 reference values, then for each of the eight variables a missing, zero, negative, non-integer, and unsafe-integer case
    - Assert the error names the variable and contains no attempted value; assert the extractions-over-sources case names both variables; assert `BackendEnvSchema` behavior is unchanged
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 16.7_

  - [x] 1.7 Write unit tests for the session view schema
    - Accept a valid view; reject any extra field (`userId`, `anonymousSessionId`, `credentialHash`, `cause`), a non-UUID `id`, an unknown status, and a non-`standard` scope
    - _Requirements: 10.5, 10.7_

- [x] 2. Apply tooling and repository edits
  - [x] 2.1 Extend the root Vitest configuration
    - Add `supabase/functions/research/**/*.test.ts` to `test.include` in `vitest.config.mjs`
    - Add a `resolve.alias` for `@problem-hunter/contracts` pointing at `packages/contracts/src/index.ts` so tests under `supabase/functions/research/` resolve the contracts package without a build step
    - Confirm the existing network guard in the Vitest setup file applies to the new path
    - _Requirements: 1.6, 1.7, 16.10_

  - [x] 2.2 Add the TypeScript projects and deno import map for the research directory
    - Create `supabase/functions/research/tsconfig.core.json` (extends `tsconfig.base.json`, `include: ["domain", "application"]`, `types: []`, `allowImportingTsExtensions`, `noEmit`) so the Domain_Layer and Application_Layer type check without Node type definitions
    - Create `supabase/functions/research/tsconfig.json` (extends the base, `include: ["."]`, `types: ["node"]`) covering `infra/`, `testing/`, and every test file
    - Create `supabase/functions/research/deno.json` with an import map for `@problem-hunter/contracts` and `zod`
    - Add both `tsc --noEmit -p` invocations to the root `typecheck` script, and confirm `lint` and `format:check` globs cover the directory
    - Add a `package.json` or workspace-resolution path only if needed to resolve `@problem-hunter/contracts`; add no new workspace package
    - _Requirements: 1.2, 1.5, 1.6, 1.8_

  - [x] 2.3 Document the Research Core settings in `.env.example`
    - Add a `--- Research Core ---` subsection with the eight variables and the D4 reference values (86400, 40, 24, 20, 16, 3, 1, 3), each with a one-line comment
    - Use no `NEXT_PUBLIC_` prefix and no secret value
    - _Requirements: 6.3, 6.6, 9.1_

  - [x] 2.4 Verify `run-deno.mjs` eligibility for the research directory
    - Keep the discovery logic of `scripts/run-deno.mjs` unchanged: it dispatches only functions that have an `index.ts`, so `supabase/functions/research/` (which has `mod.ts` and no `index.ts`) is skipped
    - Add a case to the existing `scripts/` tests (or a new `scripts/run-deno.test.ts` if none exists) that asserts the research directory is not dispatched and that the existing `health` function still is
    - _Requirements: 1.2, 16.8_

- [x] 3. Checkpoint - Contracts and tooling complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement the domain layer
  - [x] 4.1 Create the owner, principal, failure, and configuration modules
    - Create `domain/owner.ts` (`Owner` discriminated union, `sameOwner` without type assertions)
    - Create `domain/principal.ts` (`Principal` union: user, anonymous with optional credential, system)
    - Create `domain/failure.ts` (`FailureCode` re-exported from contracts, `FailureRecord` with `code` and `failedAtStatus`)
    - Create `domain/configuration.ts` re-exporting the `ResearchConfiguration` type from the contracts package
    - Import only the contracts package and other domain modules; use explicit `.ts` extensions
    - _Requirements: 1.1, 1.5, 5.6, 7.1, 8.4, 2.1_

  - [x] 4.2 Implement the Research_Session aggregate
    - Create `domain/research-session.ts` with the `ResearchSession` interface (readonly fields, `scope: "standard"`), `createResearchSession` (status `pending`, `isSaved` false, `failure` null), `restoreResearchSession`, and `assertFailureInvariant`
    - Reject a Failure_Record on a non-`failed` session and a `failed` session without one
    - _Requirements: 5.7, 6.1, 7.1, 10.1_

  - [x] 4.3 Implement the Session_Lifecycle
    - Create `domain/lifecycle.ts` with the ordered stage list, `nextAdvanceStatus`, `canFail`, `isActiveStatus`, `isTerminalStatus`, `transition`, `fail`, and the `ACTIVE_STATUS_COUNT` constant (9)
    - Return `{ ok: false, reason: "INVALID_TRANSITION" }` for rejected moves instead of throwing; return new session values and never mutate the input; record `failedAtStatus` as the status held before the failing transition
    - Derive the status values from the existing `SessionStatusSchema`, not a second definition
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.8, 9.5_

  - [x] 4.4 Write tests for the lifecycle transition table
    - **Property 3: The lifecycle permits exactly the defined transitions**
    - Evaluate all 121 ordered pairs of Session_Status values and assert the permitted set (pending to first stage, each stage to the next, last stage to `completed`, each Active_Status to `failed`) and that every other pair, including skips, backward moves, and moves out of `completed` or `failed`, is rejected with `INVALID_TRANSITION`
    - Assert `transition` and `fail` return new values and leave the input unchanged
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.8, 5.9, 16.2**

  - [x] 4.5 Write tests for the Failure_Record invariant
    - **Property 4: The Failure_Record invariant holds for every reachable session state**
    - Enumerate every session reachable by permitted transition sequences from `pending` (advance chains of every length, with a failure applied at every Active_Status) and assert a Failure_Record exists if and only if the status is `failed`, with `failedAtStatus` equal to the prior status
    - Assert `assertFailureInvariant` and `restoreResearchSession` reject both violating shapes
    - **Validates: Requirements 5.6, 5.7, 16.2**

  - [x] 4.6 Write unit tests for owner, principal, and creation defaults
    - `sameOwner` for equal and unequal users, equal and unequal anonymous sessions, and mixed kinds
    - `createResearchSession` yields `pending`, `standard`, `isSaved` false, null failure
    - _Requirements: 6.1, 7.1, 10.1_

- [x] 5. Implement the application layer
  - [x] 5.1 Implement application errors and the Error_Mapper
    - Create `application/errors.ts` with `ERROR_CODES`, the fixed `SAFE_MESSAGES` table, `ApplicationError` (stores `cause`, never serialized), and a total `errorMapper` that reads only the fixed table and validates its output with `ApiErrorSchema`
    - Map any non-`ApplicationError` value to `INTERNAL_ERROR` with the fixed message
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

  - [x] 5.2 Define the ports and the settings type
    - Create the eight port interfaces under `application/ports/` (`ResearchSessionRepository` with `insertIfUnderActiveCap`, `findById`, `countActiveForOwner`, `conditionalUpdateStatus`, `conditionalChangeOwner`, `setSaved`; `AnonymousSessionRepository`; `Clock`; `IdGenerator`; `CredentialGenerator`; `CredentialHasher`; `StageScheduler`; `ScopeLimitsProvider`)
    - Not-applied conditional results are explicit values that also carry the current session; they never throw
    - Create `application/settings.ts` with the `ResearchCoreSettings` data type derived from `ResearchCoreEnvSchema` output
    - Use only domain types, contracts types, and standard TypeScript types; define no `UsageLimiter` port and no port without a use case that needs it
    - _Requirements: 2.2, 2.3, 6.7, 7.3, 9.1, 9.2, 9.6, 11.5, 12.7, 12.10, 14.1, 14.2, 14.5_

  - [x] 5.3 Implement the Session_View mapper
    - Create the `toSessionView` mapper in `application/` (for example `application/session-view.ts`) that converts a `ResearchSession` into a `SessionView` with ISO timestamps, `failureCode` only when present, and no owner or credential data
    - Validate the result with `SessionViewSchema` in tests, not at runtime on every call
    - _Requirements: 7.8, 10.5, 10.7_

  - [x] 5.4 Write tests for the Error_Mapper
    - For every `ErrorCode`, assert the mapped `ApiError` has the matching code and fixed message and passes `ApiErrorSchema`
    - Assert plain `Error`, string, `null`, `undefined`, object, and `ApplicationError` with a sensitive cause each map without stack, cause, or input text
    - _Requirements: 13.2, 13.3, 13.4, 13.5, 13.6, 16.7_

  - [x] 5.5 Implement the `CreateResearchSession` use case
    - Create `application/use-cases/create-research-session.ts` as `makeCreateResearchSession(deps)`
    - Raise `FORBIDDEN` for a System_Principal; validate input with the contracts schema and raise `VALIDATION_FAILED`; resolve the owner from the Principal only (user, known unexpired credential, or a new Anonymous_Session whose credential is returned once and whose hash only is stored, with expiry from `anonymousSessionTtlSeconds`); raise `AUTHENTICATION_REQUIRED` for an unknown or expired credential
    - Insert through `insertIfUnderActiveCap` with the owner-type maximum and raise `LIMIT_EXCEEDED` when not applied; request `audience_research` from the scheduler exactly once; on scheduler failure mark the session `failed` with `internal_error` through a conditional update and raise `INTERNAL_ERROR` carrying the cause
    - _Requirements: 6.1, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.5, 9.2, 9.3, 10.1, 10.2, 10.3, 10.4_

  - [x] 5.6 Implement the `GetResearchStatus` use case
    - Create `application/use-cases/get-research-status.ts`
    - Raise `VALIDATION_FAILED` for a non-UUID id and `FORBIDDEN` for a System_Principal; resolve the owner from the Principal (credential lookup, expiry check) and return the same `NOT_FOUND` for a missing session and a session owned by another Owner
    - _Requirements: 7.4, 7.5, 7.7, 8.1, 8.2, 8.5, 10.5, 10.6_

  - [x] 5.7 Implement the `SaveResearchSession` use case
    - Create `application/use-cases/save-research-session.ts` following the design's save flow
    - Raise `AUTHENTICATION_REQUIRED` for an Anonymous_Principal and `FORBIDDEN` for a System_Principal; a direct save requires the user to own the session, sets `isSaved`, and is idempotent for a repeat; a transfer save resolves the credential (`AUTHENTICATION_REQUIRED` when unknown or expired), calls `conditionalChangeOwner`, and raises `NOT_FOUND` when not applied (unowned or already transferred), changing no state
    - _Requirements: 7.4, 7.5, 8.1, 8.2, 8.5, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

  - [x] 5.8 Implement the `AdvanceResearchSession` Engine entry point
    - Create `application/use-cases/advance-research-session.ts`
    - Raise `FORBIDDEN` for any non-system Principal before touching state; compute the target with `nextAdvanceStatus` and raise `INVALID_TRANSITION` for an expected status with no advance; apply `conditionalUpdateStatus` on the expected status
    - When not applied return `already_advanced` with the current view (or `NOT_FOUND` when the session is missing) and request no stage; when applied request the new stage exactly once, and request none for `completed`
    - _Requirements: 5.5, 8.3, 8.4, 12.1, 12.2, 12.3, 12.4, 12.7, 12.9, 12.10, 12.11, 12.12_

  - [x] 5.9 Implement the `FailResearchSession` Engine entry point
    - Create `application/use-cases/fail-research-session.ts`
    - Raise `FORBIDDEN` for any non-system Principal; validate the Failure_Code; return `already_terminal` with the existing view for a Terminal_Status
    - Apply the failure through `conditionalUpdateStatus` and, on a lost race, re-read the returned session and retry against the new status, bounded by `ACTIVE_STATUS_COUNT` attempts, so the final status is `failed` with `failedAtStatus` equal to the status it was applied from
    - _Requirements: 8.3, 8.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.11, 12.12_

  - [x] 5.10 Write unit tests for the Session_View mapper
    - Assert a pending session, a failed session (with `failureCode`), and a saved session map correctly, and every result passes `SessionViewSchema`
    - _Requirements: 10.5, 10.7_

- [x] 6. Checkpoint - Domain and application complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement the in-memory doubles and the test harness
  - [x] 7.1 Implement the simple in-memory doubles
    - Create under `testing/`: `fixed-clock.ts` (settable and advanceable), `sequential-id-generator.ts` (deterministic UUID-shaped ids), `fixed-credential-generator.ts` (deterministic sequence), `stub-credential-hasher.ts` (deterministic, not the production hash), `in-memory-anonymous-session-repository.ts` (lookup by credential hash, failure injection), and `in-memory-stage-scheduler.ts` (records every request in order, injectable failure and rejection)
    - Export nothing from `testing/` through `mod.ts`
    - _Requirements: 15.1, 15.6_

  - [x] 7.2 Implement the in-memory `ResearchSessionRepository` with Failure_Hook placement
    - Create `testing/in-memory-research-session-repository.ts` with a `FailureHooks` constructor argument (`before(operation)` synchronous and may throw; `after(operation)` may be async, delay, or throw) and a `RepositoryOperationName` union
    - Implement `insertIfUnderActiveCap`, `conditionalUpdateStatus`, and `conditionalChangeOwner` as one synchronous compare-and-swap block each, with no `await` between the read and the write; call `before` strictly before the read and `after` strictly after the write, including on the not-applied branches
    - Return explicit not-applied results carrying the current session and never throw for a mismatch; check `assertFailureInvariant` before every write; implement `findById`, `countActiveForOwner`, and `setSaved`; add failure injection for every operation
    - Add no lock class, because no Conditional_Operation needs an Interleaving_Point; if one is later unavoidable, guard it with one explicit lock released in `finally`
    - _Requirements: 9.2, 9.4, 11.5, 12.7, 14.5, 15.1, 15.7, 15.8_

  - [x] 7.3 Create the use case test harness
    - Create `testing/test-harness.ts` that wires every double, the default settings object, and the five use case factories into one object with helpers to build principals, seed sessions in a given status, and create anonymous sessions
    - Keep it under `testing/` so it is never exported by `mod.ts`
    - _Requirements: 15.1, 15.6, 16.3_

- [x] 8. Implement the default adapters and the production entry
  - [x] 8.1 Implement the default port implementations
    - Create under `infra/`: `system-clock.ts`, `crypto-id-generator.ts` (`crypto.randomUUID`), `crypto-credential-generator.ts` (32 random bytes from `crypto.getRandomValues`, base64url, 256 bits), `subtle-credential-hasher.ts` (`crypto.subtle` SHA-256, hex), and `static-scope-limits-provider.ts` (returns the limits from `ResearchCoreSettings` synchronously)
    - Use only Web-standard APIs, with no `node:` import
    - _Requirements: 6.7, 7.3, 14.3_

  - [x] 8.2 Create `mod.ts` and the composition surface
    - Create `supabase/functions/research/mod.ts` exporting the domain types and functions, application types, errors, error mapper, use case factories, and the `infra/` defaults
    - Export nothing from `testing/`; add no Supabase repository, endpoint, or `index.ts`
    - _Requirements: 1.2, 14.3, 14.4, 15.6_

  - [x] 8.3 Write unit tests for the static scope limits provider
    - Assert the provider returns exactly the five configured limits for `standard` and holds no fallback values
    - _Requirements: 6.2, 6.3, 6.7_

- [x] 9. Implement the port contract suites
  - [x] 9.1 Implement the `ResearchSessionRepository` contract suite
    - Create `testing/contracts/research-session-repository.contract.ts` exporting `runResearchSessionRepositoryContractSuite(createRepository)`
    - Assert the capped insert (applied under the maximum, not applied at it, terminal sessions not counted), `findById`, owner-scoped counting, conditional status update (applied and not-applied results carrying the current session, never throwing), conditional ownership change, `setSaved`, and exactly-K-of-N outcomes for N concurrent calls through `Promise.all` for each Conditional_Operation, using only port methods
    - _Requirements: 9.2, 9.4, 9.5, 11.5, 12.7, 14.5, 15.2, 15.4, 15.5_

  - [x] 9.2 Implement the anonymous repository and stage scheduler contract suites
    - Create `anonymous-session-repository.contract.ts` (create and find by hash, unknown hash returns null) and `stage-scheduler.contract.ts` (returns an ok result for a session id and stage and no provider-specific value)
    - _Requirements: 12.10, 15.2, 15.5_

  - [x] 9.3 Implement the clock, id generator, credential generator, and hasher contract suites
    - Create one suite file each for `Clock` (returns a `Date`, non-decreasing), `IdGenerator` (UUID-shaped, unique across many calls), `CredentialGenerator` (at least 256 bits of decoded entropy, unique, URL-safe), and `CredentialHasher` (deterministic, distinct inputs give distinct hashes, output differs from the input and is never the raw credential)
    - _Requirements: 7.3, 15.2, 15.5_

  - [x] 9.4 Run every suite against its doubles and default implementations
    - Add test files that invoke each suite against the in-memory double, and against the default implementation for `Clock`, `IdGenerator`, `CredentialGenerator`, and `CredentialHasher`
    - _Requirements: 15.3, 15.5_

- [x] 10. Checkpoint - Doubles, adapters, and contract suites pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Write the use case tests
  - [x] 11.1 Write `CreateResearchSession` tests
    - Persist a pending session with the normalized configuration, `standard` scope, resolved owner, `isSaved` false; request `audience_research` exactly once; new anonymous session returns the credential once, stores only its hash, and expires at creation time plus the TTL; known credential reuse; unknown, malformed, and expired credential give `AUTHENTICATION_REQUIRED`; invalid input gives `VALIDATION_FAILED` and persists nothing; an owner id in the input is ignored or rejected; user and anonymous caps give `LIMIT_EXCEEDED` and create nothing; a terminal session stops counting; scheduler failure marks the session `failed` with `internal_error` and raises `INTERNAL_ERROR`
    - _Requirements: 6.1, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 9.2, 9.3, 9.5, 10.1, 10.2, 10.3, 10.4, 16.3_

  - [x] 11.2 Write `GetResearchStatus` tests
    - Owner reads the view with every listed field; non-UUID id gives `VALIDATION_FAILED`; another user, another Anonymous_Session, and a missing id return the same `NOT_FOUND` with the same message; expired and unknown credentials give `AUTHENTICATION_REQUIRED`
    - _Requirements: 8.1, 8.2, 10.5, 10.6, 16.3_

  - [x] 11.3 Write the save-flow tests
    - Direct save by the owning user sets the flag and returns the view; a repeat returns the same view and changes no state (idempotence); transfer with a valid credential changes the owner to the user and sets `isSaved`; a repeat with the same credential after the transfer raises `NOT_FOUND` and changes no state; an unknown or expired credential raises `AUTHENTICATION_REQUIRED` and changes no ownership; a credential that does not own the session raises `NOT_FOUND`; an Anonymous_Principal raises `AUTHENTICATION_REQUIRED`; a user who does not own the session gets `NOT_FOUND`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.6, 11.7, 16.3_

  - [x] 11.4 Write `AdvanceResearchSession` and `FailResearchSession` tests
    - Advance walks `pending` through all eight stages to `completed` with one stage request per stage and none for `completed`; stale expected status returns `already_advanced`, changes nothing, and requests no stage; a terminal expected status raises `INVALID_TRANSITION`; a missing session gives `NOT_FOUND`; fail records the code and `failedAtStatus` from every Active_Status; fail on a Terminal_Status returns `already_terminal` and changes nothing; user, anonymous, and unknown principals raise `FORBIDDEN` and change no state
    - _Requirements: 8.3, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 16.3_

  - [x] 11.5 Write the authorization matrix tests
    - **Property 10: Ownership gates every read and write, indistinguishably from absence**
    - For each use case, cover access by the owner, another registered user, another Anonymous_Session, an expired Anonymous_Session, and a Principal of the wrong type; assert the error codes and messages for a non-owner equal those for a missing session, and that no state changes
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.5, 16.3**

  - [x] 11.6 Write the failure-injection tests
    - Inject a failure or rejection into each port operation each use case calls (repository operations through the Failure_Hook, anonymous repository, scheduler, hasher, credential generator, id generator, clock)
    - Assert each use case raises `INTERNAL_ERROR` or the specified Application_Error, and previously committed valid state is unchanged (including the failed-with-`internal_error` session after a scheduler failure)
    - _Requirements: 10.4, 14.5, 16.4_

- [x] 12. Write the concurrency tests
  - [x] 12.1 Write the Conditional_Operation tests for the repository double
    - **Property 5: Capped insert admits exactly the permitted number of concurrent creations**
    - **Property 6: Ownership change admits exactly one concurrent transfer**
    - **Property 7: Status update admits exactly one concurrent transition from a given status**
    - For each Conditional_Operation start N calls (N above the permitted successes) through one `Promise.all`; assert exactly `maxActive` applied results for the capped insert, exactly one applied result for each conditional status update and each conditional ownership change, and not-applied results (carrying the updated session) for all others
    - **Validates: Requirements 9.2, 9.4, 11.5, 12.7, 14.5, 15.7, 16.5, 16.11**

  - [x] 12.2 Write the Failure_Hook placement test
    - **Property 9: No Interleaving_Point exists in a Conditional_Operation**
    - For each Conditional_Operation and for hook placements no-op, delay (in `after`), and throw (in `before` and in `after`), record hook invocations and repository reads and writes; assert `before` runs only before the read, `after` only after the write, and nothing runs between them
    - Assert a throwing `before` leaves state unchanged and a throwing `after` does not undo the committed write; assert a call started immediately after a delayed `after` begins already sees the committed write
    - **Validates: Requirements 15.7, 15.8, 16.12**

  - [x] 12.3 Write the use case concurrency tests
    - Duplicate `AdvanceResearchSession` delivery: exactly one `advanced`, one `already_advanced` with the same final view, exactly one stage request
    - Concurrent creation at the maximum (maximum 2, five concurrent calls): exactly two succeed, three raise `LIMIT_EXCEEDED`, exactly two `audience_research` requests
    - Concurrent association of one session by two users through one credential: exactly one applies, the other raises `NOT_FOUND`, final owner is the applying user, `isSaved` is true
    - _Requirements: 9.4, 11.5, 12.4, 12.7, 16.5_

  - [x] 12.4 Write the advance and fail interleaving tests
    - **Property 8: Failure wins every Advance/Fail interleaving**
    - Control the order of the two conditional updates deterministically through the repository double's Failure_Hook (gate or delay in `after`, never between read and write), covering interleaving A (advance applied first, fail loses once, then retries against the new status) and interleaving B (fail applied first, advance not applied)
    - Assert in both: final status `failed`, exactly one Failure_Record, `failedAtStatus` equal to the status the failure was applied from, and zero stage requests for any advance call that lost its conditional update; in interleaving A assert the stage request made before the failure may exist and is not asserted away
    - Assert the final status is always one the Session_Lifecycle permits
    - **Validates: Requirements 12.8, 12.11, 12.12, 16.5**

- [x] 13. Write the architecture, boundary, and portability tests
  - [x] 13.1 Implement the Architecture_Test
    - Create `supabase/functions/research/architecture-test.test.ts` that statically scans import specifiers in `domain/` and `application/`
    - Fail on a Next.js, React, `@supabase/*`, provider SDK, `node:` or bare Node built-in, or `Deno` import; fail when `domain/` imports `application/`, `infra/`, or `testing/`; fail when `application/` imports `infra/` or `testing/`; fail on a circular import among domain and application modules; fail on a relative import without a `.ts` extension
    - Use `node:fs` and `node:path` only in this test file, never in `domain/` or `application/`
    - Add negative checks that run the scan helpers against small in-memory violating samples, proving each rule can fail
    - _Requirements: 1.1, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [x] 13.2 Implement the Architecture_Test presence check
    - Create `supabase/functions/research/architecture-test-presence.test.ts` that asserts `architecture-test.test.ts` exists and contains at least one test case, without re-implementing the layering scan
    - _Requirements: 2.7_

  - [x] 13.3 Write the `mod.ts` boundary test
    - Assert `mod.ts` re-exports nothing from `testing/`, imports no Supabase client or provider SDK, and exposes the five use case factories, `errorMapper`, and the default implementations
    - Assert the research directory has no `index.ts`, no migration was added, and `apps/web` contains no Research Core import
    - _Requirements: 1.4, 1.8, 14.4, 15.6_

  - [x] 13.4 Write the Deno portability test
    - Create `supabase/functions/research/mod.deno-portability.test.ts` (a Vitest test) that spawns `deno check --config supabase/functions/research/deno.json supabase/functions/research/mod.ts`, then `deno test` for the directory with no `--allow-*` flag
    - When `deno --version` fails, log `[deno:research] SKIPPED: Deno is not installed.` and pass, consistent with `scripts/run-deno.mjs`
    - Require no network access, database, or provider credentials
    - _Requirements: 1.2, 1.7, 16.8, 16.10_

- [x] 14. Write the serialization and leak tests
  - [x] 14.1 Write the serialization safety tests
    - Build a Session_View, an Application_Error for every Error_Code (with a sensitive cause attached), and the `ApiError` each maps to; run `JSON.stringify` on each
    - Assert the output contains none of: the literal Anonymous_Credential, the Credential_Hash, any `userId` or `anonymousSessionId` value, `cause`, `stack`, or the rejected input values from a failed validation
    - Assert use case results for create expose the credential exactly once and no view or error repeats it, and that no log-like output from the doubles contains a credential or hash
    - _Requirements: 3.8, 7.8, 10.7, 13.4, 13.6, 16.6_

- [x] 15. Checkpoint - All Research Core tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Update the contributor documentation
  - [x] 16.1 Add the Research Core section to `CONTRIBUTING.md`
    - Describe the location `supabase/functions/research/`, the layer rules (domain depends on nothing, application on domain and contracts, infra and testing implement application ports), how to run its tests (`pnpm vitest run supabase/functions/research`, the Deno portability check when Deno is installed, and the aggregate `pnpm check`), the new env variables, and the scope boundary (no Supabase repository, no Edge Function route, no provider code, no migration; those belong to Specs 03 and 04)
    - Record the Spec 04 obligations: read the stored status before executing a requested stage, and add the Failure_Record columns by migration
    - Remove any unused code or dependency this spec introduced
    - _Requirements: 17.3, 17.4_

- [x] 17. Final checkpoint - Ensure all tests pass
  - Run the aggregate `pnpm check` and ensure type checking, linting, formatting, tests, and the existing guard checks report zero failures; ask the user if questions arise.
  - _Requirements: 17.1, 17.2_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every test required by Requirements 2, 15, and 16 is a non-optional task
- Each task references specific requirements for traceability
- Correctness properties are exhaustive or parametrized tests, not randomized tests, and no property-based testing library is added
- Tests need no network access, database, or provider credentials; Deno-based steps are skipped with an explicit log line when Deno is absent
- Test files sit beside their implementation, except the Architecture_Test files, which sit at the research directory root

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "2.1", "2.3", "2.4"] },
    { "id": 1, "tasks": ["1.2", "2.2"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["1.5", "1.6", "1.7"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.1", "5.1"] },
    { "id": 6, "tasks": ["4.2", "4.6", "5.4"] },
    { "id": 7, "tasks": ["4.3", "5.2", "5.3"] },
    { "id": 8, "tasks": ["4.4", "4.5", "5.5", "5.6", "5.7", "5.8", "5.9", "5.10"] },
    { "id": 9, "tasks": ["6"] },
    { "id": 10, "tasks": ["7.1", "7.2", "8.1", "9.1", "9.2", "9.3"] },
    { "id": 11, "tasks": ["7.3", "8.2", "8.3", "9.4"] },
    { "id": 12, "tasks": ["10"] },
    { "id": 13, "tasks": ["11.1", "11.2", "11.3", "11.4", "11.5", "11.6", "12.1", "12.2", "12.3", "12.4", "13.1", "13.2", "13.3", "13.4", "14.1"] },
    { "id": 14, "tasks": ["15"] },
    { "id": 15, "tasks": ["16.1"] },
    { "id": 16, "tasks": ["17"] }
  ]
}
```
