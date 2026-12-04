# Implementation Plan: Application

## Overview

Implementation language: TypeScript, as defined in the design. Node.js and React 19 / Next.js 16 for `apps/web` and `packages/contracts`; Deno-compatible code under `supabase/functions/research/` and the four new Edge Function directories; SQL for the two migrations; Node scripts for deployment tooling; Playwright for the end-to-end suite.

**Ordering rationale.** Tasks are ordered by dependency: (1) contracts and environment schemas, (2) tooling, dependencies, `.env.example`, and `config.toml`; (4) additive backend changes (`anonymousExpiresAt`, Error_Mapper codes, `route-http.ts` additions); (5) pure Domain rules with enumerated round-trip fixtures; (7) Ports, In_Memory_Doubles, Port_Contract_Suites, and use cases; (8) migrations, Supabase implementations, composition root, and database tests; (10) the four Edge routes with authorization matrices; (12) Web_App foundation (tokens, theme, font, shell); (13) Credential_Proxy; (14) browser modules with injected dependencies; (15) views in product order; (17) Web_Architecture_Test; (18) Fake_Backend and Playwright journeys; (19) deployment tooling and the confirmed staged deployment; (20) documentation; (21) the final completion task. Checkpoints sit after each major block.

**Dependency on Specs 01 to 05.** All five are implemented. This spec reuses their Ports, `route-http.ts` helpers, `makeSaveResearchSession`, `ResultsReader`, Contracts_Package schemas, the Architecture_Test, and the database test setup, and changes none of their behavior (Requirement 36.8). The assertions of their tests stay textually unchanged apart from the inventory additions of Requirement 37.3, which task 8.8 performs through new helper files.

**Testing conventions.** Property-based testing is not used in this spec (`.kiro/steering/testing.md` section 12 reserves it for evidence relationship integrity and job state transitions, and no `fast-check` dependency is added here). All 13 Correctness Properties are therefore realized as example-based or table-driven Vitest tests over explicit, hand-written, finite fixture lists, including the enumerated adversarial fixture set of Requirement 25.16. Each property test is tagged in its file with `// Feature: application, Property N: <title>`. Property 6 and Property 13 run as Port_Contract_Suites against the In_Memory_Doubles (task 7.2) and against the Supabase implementations (task 8.7). Test sub-tasks that Requirement 35 or a Correctness Property makes mandatory are not marked optional. Only tests that add coverage beyond those requirements carry the `*` postfix.

**Execution constraints.** Component tests select `jsdom` per file with the `@vitest-environment jsdom` docblock; the default environment stays `node`. The default suite (`pnpm test`) needs no network, provider credentials, or database. Database tests run only through `pnpm test:db`. End-to-end tests run only through `pnpm test:e2e`. The only deployment action in this plan is the Edge Function deployment of task 19.4, which the agent performs only after the user confirms explicitly at execution time. Deploying the Web_App to Vercel is not part of this plan (Requirement 33.13). Only the dependencies of Requirement 1.7 are added.

## Tasks

- [x] 1. Add Application schemas to the contracts package
  - [x] 1.1 Implement the application contract schemas
    - Create `packages/contracts/src/application-contracts.ts` with `ContentKindSchema`, `ResearchCreateResponseSchema`, `ResearchCreateClientResponseSchema`, `ResearchSaveRequestSchema`, `ResearchSaveResponseSchema`, `LibraryPageSchema`, `ReferenceSetSchema`, `SpecificationItemSchema`, `SpecificationSectionSchema`, `ProductSpecificationSchema` (thirteen sections in the fixed order, `sources` and `claims` indexes), `SpecificationRequestSchema`, `SpecificationResponseSchema`, `KiroExportRequestSchema`, and `KiroSpecExportSchema`, with the constants and inferred types of the design
    - Make every object strict, bound every string and array, reuse `HttpUrlSchema`, and define no field for markup, owner, credential hash, checkpoint, prompt, or cache data (the `anonymousCredential` field of `ResearchCreateResponseSchema` is the only exception)
    - Reject an `anonymousCredential` without `anonymousExpiresAt`, and make the client schema reject any body that still carries the credential
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.9, 2.10_

  - [x] 1.2 Implement the application and public web environment schemas
    - Create `packages/contracts/src/application-env.ts` with `ApplicationEnvSchema` and `parseApplicationEnv` for `EXPORT_LIMIT_ANONYMOUS_PER_PERIOD`, `EXPORT_LIMIT_USER_PER_PERIOD`, `EXPORT_LIMIT_PERIOD_SECONDS`, `EXPORT_MAX_BYTES`, and `LIBRARY_PAGE_SIZE_MAX`, as strict positive-safe-integer fields with no defaults, naming the variable and never its value in every error
    - Create `packages/contracts/src/public-web-env.ts` with `PublicWebEnvSchema` and `parsePublicWebEnv` returning an `ok` or `invalidNames` result
    - Leave every existing environment schema unchanged
    - _Requirements: 27.1, 29.1, 29.2, 29.3, 29.4, 29.6_

  - [x] 1.3 Export the new schemas from the package entry point
    - Add named re-exports of the new files to `packages/contracts/src/index.ts` without changing any existing export
    - Keep the package free of Node built-ins, React, Next.js, Supabase, and provider SDK imports
    - _Requirements: 2.7, 1.3, 36.8_

  - [x] 1.4 Write contract tests for the application schemas
    - Valid, malformed, and adversarial inputs for every new schema: extra fields (`ownerId`, `credentialHash`, `checkpoint`, `prompt`), `javascript:`, `data:`, and `file:` URLs, over-long strings and arrays, wrong section order, wrong or unsafe Kiro document names (`../x`, `/x`, `.hidden`, a backslash), a credential without an expiry, and a client body that contains `anonymousCredential`
    - Round-trip: serializing valid `ProductSpecification` and `LibraryPage` values to JSON and parsing them yields equal values
    - Assert the existing Contracts_Package tests still pass with unchanged assertions
    - _Requirements: 2.2, 2.6, 2.7, 2.8, 2.9, 2.10, 35.3_

  - [x] 1.5 Write tests for the environment schemas
    - One valid fixture with the reference values (10, 50, 86400, 262144, 50); for each variable a missing, empty, zero, negative, fractional, exponent-form, and above-safe-integer case; assert every failure names the variable and contains no attempted value
    - Public env: invalid scheme, empty key, and absent variables return `ok: false` with names only
    - Assert the existing Foundation, Research_Core, Provider, Pipeline, and Agent environment schemas accept and reject the same inputs as before
    - _Requirements: 27.1, 29.1, 29.2, 29.3, 29.6, 35.1_

- [x] 2. Apply tooling, dependency, and configuration edits
  - [x] 2.1 Extend the root Vitest configuration
    - Add the four new function directories and `apps/web/**/*.test.{ts,tsx}` (including the Credential_Proxy tests) to `test.include` in `vitest.config.mjs`
    - Enable the automatic JSX transform for `apps/web` tests; keep the default environment `node` with `jsdom` chosen per test file
    - Confirm the existing network guard and credential removal in `vitest.setup.mjs` apply to the new paths
    - _Requirements: 36.1, 35.9_

  - [x] 2.2 Add the apps/web ESLint restrictions
    - Add one config object scoped to `apps/web/**` in `eslint.config.mjs` that bans `console` except `console.error`, bans `dangerouslySetInnerHTML` outside `components/theme/ThemeBootstrap.tsx`, and bans `innerHTML`, `eval`, and `new Function`
    - Leave the rules for every other directory unchanged
    - _Requirements: 32.4, 36.6, 21.7_

  - [x] 2.3 Document the new variables and register the routes in configuration
    - Add the five server variables to the Server_Secrets group of `.env.example` with the reference values and a one-line comment each; confirm the two `NEXT_PUBLIC_*` variables are in the Public_Variables group; add no secret value and no `NEXT_PUBLIC_` secret
    - Add `[functions.research-save]`, `[functions.research-library]`, `[functions.generate-specification]`, and `[functions.export-kiro-spec]` entries to `supabase/config.toml` with `verify_jwt = false` and the standard comment
    - _Requirements: 28.12, 29.4, 29.7, 36.4_

  - [x] 2.4 Add the end-to-end script and CI step
    - Add the script `test:e2e` to the root `package.json` and a CI step that installs Chromium and runs `pnpm test:e2e` after `pnpm check` in `.github/workflows/ci.yml`
    - Keep `pnpm test` free of any Playwright requirement
    - _Requirements: 36.5, 35.9_

  - [x] 2.5 Add the permitted dependencies and their justifications
    - Add `@supabase/supabase-js` to `apps/web` dependencies; `jsdom`, `@testing-library/react`, and `@testing-library/dom` to `apps/web` development dependencies; and `@playwright/test` to the root development dependencies, each pinned through `pnpm-lock.yaml`
    - Add a "Dependency justifications" entry for each in `CONTRIBUTING.md`; add no UI, CSS, animation, smooth-scroll, state, data-fetching, Markdown, ZIP, date, or analytics library
    - _Requirements: 1.7, 1.8, 36.7_

- [x] 3. Checkpoint - Contracts and tooling complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Apply the additive backend changes
  - [x] 4.1 Add the Error_Mapper codes
    - Append `RESEARCH_NOT_COMPLETE`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `METHOD_NOT_ALLOWED`, and `ANONYMOUS_ACCESS_EXPIRED` to `ERROR_CODES` and `SAFE_MESSAGES` in `supabase/functions/research/application/errors.ts` with the fixed messages of the design; leave `errorMapper` unchanged
    - Add new tests only: each new code maps to its safe message and leaks no cause, input, or credential
    - _Requirements: 28.6, 36.8_

  - [x] 4.2 Add the `route-http.ts` helpers
    - Add `EXPOSED_HEADERS`, `statusForApplicationErrorCode`, and `binaryResponse` to `supabase/functions/_shared/route-http.ts` as new exports only; change no existing export, signature, default behavior, or emitted header
    - Write new tests in a new test file: status mapping of the five codes with fallback to `statusForErrorCode`, binary response headers (`Content-Disposition`, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options`, `Access-Control-Expose-Headers`), allow-listed origins only, and no wildcard
    - _Requirements: 26.14, 28.7, 28.8_

  - [x] 4.3 Add `anonymousExpiresAt` to the createResearchSession use case
    - Add the optional `anonymousExpiresAt` field to the use case result for new and existing Anonymous_Sessions only; change no other field or behavior
    - Add new tests only: new and existing Anonymous_Session with an injected clock asserting `anonymousExpiresAt` equals creation time plus `ANONYMOUS_SESSION_TTL_SECONDS`, and no field for a user Principal
    - _Requirements: 39.1, 39.4, 39.5_

  - [x] 4.4 Return `anonymousExpiresAt` from `research-create`
    - Add the ISO 8601 UTC field to the `research-create` response for every anonymous response and never for a user; leave `research-status` unchanged
    - Add new route tests only: the field and its ISO format, absence for a user, and validation of the body with `ResearchCreateResponseSchema`; alter no existing assertion
    - _Requirements: 39.2, 39.3, 39.4, 36.8_

- [x] 5. Implement the pure export Domain rules
  - [x] 5.1 Implement text escaping and sanitizing
    - Create `domain/export/text-escape.ts` with `sanitizeItemText`, `escapeMarkdownText`, `unescapeMarkdownText`, `codeSpan`, `parseCodeSpan`, and `clipText`
    - Collapse newlines, remove C0 and C1 controls and U+202A to U+202E and U+2066 to U+2069, keep right-to-left letters, escape every ASCII punctuation character, and use a code span delimiter longer than the longest backtick run
    - Write table-driven tests over the adversarial set: Markdown control characters at line start and middle, links, images, autolinks, HTML, `javascript:` URLs, backtick runs, bidi override characters, instruction-like text, 5000-character text, and right-to-left text
    - _Requirements: 25.12, 1.4, 1.5, 35.1_

  - [x] 5.2 Implement the Opportunity_Slug
    - Create `domain/export/opportunity-slug.ts` with `opportunitySlug` and `RESERVED_DEVICE_NAMES` using NFKD, mark removal, lowercase, hyphenation, 48-character truncation, and the `opportunity-<8 hex>` fallback
    - **Property 4: The Opportunity_Slug is always a safe, pattern-conforming name**
    - Table-driven test over accented, non-Latin, `../`, `..\`, `/etc/passwd`, control characters, empty, 300-character, right-to-left, and reserved names, asserting `^[a-z0-9]+(-[a-z0-9]+)*$`
    - **Validates: Requirements 26.10, 26.11**

  - [x] 5.3 Implement the Export_Period function
    - Create `domain/export/export-period.ts` with `exportPeriod` returning `start`, `end`, and `secondsRemaining`
    - **Property 5: The Export_Period is the epoch-aligned window containing the instant**
    - Table-driven test for the first and last second of a window, the boundary between two windows, and a leap day
    - **Validates: Requirements 27.4**

  - [x] 5.4 Implement CRC-32 and the store-only ZIP writer
    - Create `domain/export/crc32.ts` and `domain/export/zip-writer.ts` with `writeStoreZip`, `kiroArchiveEntries`, and `ZipNameError` (UTF-8 flag, fixed 1980-01-01 time, no extra fields, fixed entry order, unsafe-name rejection)
    - **Property 3: The ZIP writer is a correct, deterministic, store-only archive**
    - Test with an independent minimal reader that walks the end-of-central-directory record and central directory; assert names, sizes, CRC-32 values, the `0xCBF43926` vector for `123456789`, extracted content, byte-identical repeated output, and rejection of every unsafe name
    - **Validates: Requirements 26.12, 26.13, 26.16**

  - [x] 5.5 Create the enumerated export fixtures
    - Create `testing/fixtures/export-fixtures.ts` with a realistic Opportunity detail, Trace_Bundle, and Session_View, plus the enumerated adversarial text set of Requirement 25.16 and the mutation table used by the Kiro validator tests
    - Keep fixtures small and free of live content; validate them against the Contracts_Package schemas
    - _Requirements: 25.16, 26.17, 35.3_

  - [x] 5.6 Implement the Specification_Composer
    - Create `domain/export/specification-composer.ts` with `composeProductSpecification`, `checkTraceConsistency`, `checkReferenceIntegrity`, and `SPECIFICATION_GENERATOR_VERSION`, following the section mapping of Decision D2 (thirteen sections, Content_Kind assignment, `template` origin, `clipText` at 1000, DD8 `generatedAt`, DD10 scope grouping, DD25 indexes)
    - Reference sets come only from Trace_Bundle identifiers; the function reads no clock, random source, or provider
    - Write tests: determinism (equal inputs give equal output), every section present in order, Content_Kind per source field, reference identifiers all exist in the trace, empty sections for missing data, persona omitted when null, and consistency-check failures (`opportunity_mismatch`, `pain_point_mismatch`, `claim_missing`, `source_missing`)
    - _Requirements: 25.4, 25.5, 25.6, 25.7, 25.8, 25.9, 35.1_

  - [x] 5.7 Implement the Opportunity_File renderer and parser
    - Create `domain/export/opportunity-file.ts` with `renderOpportunityFile`, `parseOpportunityFile`, and `checkOpportunityFile` using the layout of the design (fixed notice, fixed numbered headings, item lines with labels, reference lines, sources list, code spans for titles and URLs)
    - **Property 1: The Opportunity_File round-trips and never lets item text become Markdown structure**
    - Run the enumerated fixture set: same sections, item counts, kinds, references, and sanitized texts after parsing; every ASCII punctuation character of item text is backslash-escaped; each code span delimiter exceeds the enclosed backtick run; repeated renders are byte-identical; `checkOpportunityFile` rejects a tampered file
    - **Validates: Requirements 25.12, 25.13, 25.14, 25.15, 25.16, 25.20**

  - [x] 5.8 Implement the Kiro renderers and validator
    - Create `domain/export/kiro-export.ts` with `renderKiroExport`, `parseKiroExport`, and `validateKiroExport` producing `requirements.md`, `design.md`, and `tasks.md` from the Product_Specification only, with fixed headings, an "Evidence" line per requirement, "Assumption to validate" marking, task checkboxes with requirement references, scaffolding only in `tasks.md`, and no Excerpt
    - **Property 2: The Kiro_Spec_Export round-trips and keeps every requirement's evidence**
    - Run the enumerated fixture set for the round-trip, and the mutation table (removed Evidence line, task without checkbox, task without requirement reference, dropped heading, identifier absent from the trace, document over the size limit) asserting each is rejected
    - **Validates: Requirements 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.8, 26.9, 26.17, 25.14**

- [x] 6. Checkpoint - Backend additions and Domain rules complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement Ports, doubles, contract suites, and use cases
  - [x] 7.1 Implement the Ports, settings, and library cursor
    - Create `application/ports/export-limiter.ts` (`ExportLimiter`, `ExportKind`, `ExportUsageRequest`, `ExportUsageDecision`), `application/ports/research-library-reader.ts` (`ResearchLibraryReader`, `LibraryQuery`, `LibraryRows`), `application/application-settings.ts` (`toApplicationSettings` with the DD27 and library-size bounds, naming the variable on failure), and `application/library-cursor.ts` (`encodeLibraryCursor`, `decodeLibraryCursor` with the checksum of DD7)
    - Leave `ResearchSessionRepository` and its Port_Contract_Suite unchanged
    - Write tests: settings bounds, cursor round trip, and rejection of malformed, over-long, wrong-version, and tampered cursors
    - _Requirements: 24.3, 24.5, 27.5, 29.8, 1.4, 1.5_

  - [x] 7.2 Implement the In_Memory_Doubles and the Port_Contract_Suites
    - Create `testing/in-memory-export-limiter.ts` (per-owner serialization) and `testing/in-memory-research-library-reader.ts`, and the suites `testing/contracts/export-limiter.contract.ts` and `testing/contracts/research-library-reader.contract.ts`
    - **Property 6: The Export_Limiter counts distinct operations, repeats for free, and stays atomic**
    - **Property 13: The library reader orders and pages without gaps or repeats**
    - Run both suites against the doubles: first record, free repeat at the limit, denial of a new combination at the limit, independence per owner and period, and `N` concurrent distinct combinations with limit `L < N` allowing exactly `L`; ordering, gap-free pages, `savedOnly`, empty page, and isolation between users
    - **Validates: Requirements 24.4, 24.9, 27.2, 27.5, 27.6, 27.9**

  - [x] 7.3 Implement the owner resolver and the library use case
    - Create `application/export-owner.ts` (`makeExportOwnerResolver`: user identifier or Anonymous_Session found by credential hash, no client-supplied identifier) and `application/use-cases/list-research-library.ts` (user Principal only, limit and cursor validation, `toSessionView` mapping, `LibraryPageSchema` validation)
    - Write tests with the doubles: owner kinds, expired and unknown credentials, system Principal refused, `AUTHENTICATION_REQUIRED` for a non-user, `VALIDATION_FAILED` for a bad limit or cursor, no owner field in the page, `saved` filter, and no rows of other users
    - _Requirements: 24.1, 24.2, 24.5, 24.6, 24.7, 24.8, 27.3, 35.1_

  - [x] 7.4 Implement the export use case
    - Create `application/use-cases/export-opportunity.ts` with `makeExportOpportunity` (`specification`, `opportunityFile`, `kiroArchive`) and `ExportLimitExceededError`, following the ordered steps of the design: owner-scoped lookup, `completed` check, session-filtered reads, consistency check, compose, schema and reference checks, render, structural check, size check, then `ExportLimiter.record`
    - Write tests with doubles covering: `NOT_FOUND` equivalence for missing, foreign, and other-session Opportunity; `RESEARCH_NOT_COMPLETE` with no usage; inconsistent trace gives `INTERNAL_ERROR` and no usage; failed structural check and oversized output give no usage; limiter exception gives `INTERNAL_ERROR` without detail; denial gives `ExportLimitExceededError`; `json` records no usage; a repeated call is byte-identical and counts once; bounded number of database calls
    - _Requirements: 25.2, 25.3, 25.4, 25.10, 25.11, 25.15, 25.20, 26.1, 26.9, 26.15, 27.2, 27.6, 27.7, 27.8, 28.11, 35.5_

- [x] 8. Add migrations, Supabase implementations, and database tests
  - [x] 8.1 Create the export usage migration
    - Create `supabase/migrations/20261206000000_application_export_usage.sql` with the `export_usage` table, owner CHECK, kind CHECK, composite Opportunity foreign key, `UNIQUE NULLS NOT DISTINCT` operation key, indexes, Row Level Security with no policy, explicit `service_role` grants, and the `record_export_usage` function (`SECURITY INVOKER`, empty `search_path`, advisory lock, execute revoked from `PUBLIC`, `anon`, and `authenticated`)
    - Confirm the file passes the Migration_Safety_Check and the schema drift check
    - _Requirements: 34.1, 34.2, 34.3, 34.4, 34.5, 34.6, 34.7, 27.5, 27.10_

  - [x] 8.2 Create the library migration
    - Create `supabase/migrations/20261206000100_application_library.sql` with the `research_sessions_user_created_idx` index and the keyset function `list_user_research_sessions` (`SECURITY DEFINER`, empty `search_path`, parameters only, execute granted to `service_role` only)
    - Confirm the file passes the Migration_Safety_Check and the schema drift check
    - _Requirements: 34.1, 34.4, 34.5, 34.7, 24.4_

  - [x] 8.3 Implement the Supabase adapters and the composition root
    - Create `infra/supabase-export-limiter.ts`, `infra/supabase-research-library-reader.ts`, and `infra/application-composition.ts` (`makeApplicationComposition`, two lazy service-role clients built only after authorization, no provider variables required); add `export { parseRow as parseSessionRow }` to `infra/supabase-research-session-repository.ts`
    - Strictly parse RPC results; normalize failures to `DatabaseError`; never serialize detail
    - Write tests with an injected fake RPC client: request construction, response parsing, malformed rows, and lazy construction order
    - _Requirements: 24.3, 24.4, 27.5, 28.10, 29.8, 34.4_

  - [x] 8.4 Export the new Research_Core surface
    - Extend `supabase/functions/research/mod.ts` additively with the two Ports, settings, use-case factories, `ExportLimitExceededError`, the composition root, and `opportunitySlug`
    - Extend the Deno portability test to cover the new exports; confirm the Spec 02 Architecture_Test scans the new Domain, Application, and `infra/` files without any change to its assertions
    - _Requirements: 1.10, 36.3, 36.8_

  - [x] 8.5 Write database tests for export usage
    - Create `supabase/tests/db/application-export-usage.test.ts` asserting each constraint and unique key, the owner CHECK, the kind CHECK, the composite foreign key, cascades on session, Anonymous_Session, and user deletion, privileges and Row Level Security, the atomic limit under concurrent connections, the idempotent repeat, and the period boundary
    - Run only through `pnpm test:db`
    - _Requirements: 34.8, 34.9, 27.5, 27.6, 27.9, 27.10_

  - [x] 8.6 Write database tests for the library function
    - Create `supabase/tests/db/application-library.test.ts` asserting ordering, keyset pagination without gaps or repeats across equal timestamps, the `saved` filter, isolation between users and from anonymous rows, invalid parameters, and function privileges
    - _Requirements: 34.8, 34.9, 24.4, 24.6, 24.8_

  - [x] 8.7 Run the Port_Contract_Suites against Supabase
    - Create `supabase/tests/db/application-store-contracts.test.ts` running `runExportLimiterContractSuite` and `runResearchLibraryReaderContractSuite` against the Supabase implementations
    - **Property 6: The Export_Limiter counts distinct operations, repeats for free, and stays atomic**
    - **Property 13: The library reader orders and pages without gaps or repeats**
    - **Validates: Requirements 24.9, 27.5, 27.9**

  - [x] 8.8 Apply the permitted inventory additions
    - Create `supabase/tests/db/application-helpers.ts` with `seedApplicationRows`; add `"export_usage"` and one seeded call to `rls.test.ts` and `schema-constraints.test.ts` inventories, and the two new migration file names to the list in `supabase/functions/research/mod.test.ts`
    - Remove or weaken no existing entry or assertion; do not edit `helpers.ts`
    - _Requirements: 37.3, 1.10, 34.8_

- [x] 9. Checkpoint - Persistence and use cases complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Implement the four Application_Routes
  - [x] 10.1 Implement `research-save`
    - Create `supabase/functions/research-save/{index.ts,deno.json,deno.lock}` with `makeResearchSaveHandler`: user Principal only, strict 1024-byte body, credential read only from `x-anonymous-credential`, the DD4 translation (`NOT_FOUND` fallback to the user-owned path, `ANONYMOUS_ACCESS_EXPIRED` for an unknown or expired credential), response validated by `ResearchSaveResponseSchema`, one log entry per request
    - Write route tests: owner user, repeated save returns `200` unchanged, anonymous-to-user transfer, foreign and missing sessions return identical `404`, expired credential returns `401 ANONYMOUS_ACCESS_EXPIRED` with ownership unchanged, anonymous caller returns `401 AUTHENTICATION_REQUIRED`, concurrent transfer yields one winner, wrong method and bad bodies rejected, and no credential or owner identifier in any response or log
    - **Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically**
    - **Validates: Requirements 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 28.1, 28.2, 28.3, 28.4, 28.5, 28.6, 28.9, 28.13, 35.4, 35.5**

  - [x] 10.2 Implement `research-library`
    - Create `supabase/functions/research-library/{index.ts,deno.json,deno.lock}`: user Principal only, strict query (`limit`, `cursor`, `saved=true`), repeated or unknown parameters rejected, `LibraryPageSchema` response, no owner or credential fields
    - Write route tests: unauthenticated and anonymous callers return `401`, parameter and cursor rejections, pagination, `saved` filter, isolation between users, and the authorization matrix rows that apply
    - **Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically**
    - **Validates: Requirements 24.1, 24.2, 24.5, 24.6, 24.7, 24.8, 28.1, 28.2, 28.5, 28.6, 28.9, 28.13, 35.4**

  - [x] 10.3 Implement `generate-specification`
    - Create `supabase/functions/generate-specification/{index.ts,deno.json,deno.lock}`: strict body, `json` returns `SpecificationResponseSchema` with no usage, `markdown` returns the Opportunity_File through `binaryResponse` with `text/markdown; charset=utf-8`, `Content-Disposition`, `nosniff`, and the size bound; `429 LIMIT_EXCEEDED` with `Retry-After` and the export message on denial
    - Write route tests: the full authorization matrix (owner user, other user, owning anonymous session, other anonymous session, expired credential, no credential, Opportunity of another session, session not `completed`), `404` equivalence, `409`, document headers, idempotent byte-identical output, usage counted once, failure tests (inconsistent trace, failed structural check, database failure in the limiter) delivering nothing, and no leakage in bodies or logs
    - **Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically**
    - **Validates: Requirements 25.1, 25.2, 25.3, 25.10, 25.11, 25.15, 25.20, 27.7, 27.8, 28.1, 28.2, 28.3, 28.4, 28.5, 28.6, 28.7, 28.9, 28.11, 28.13, 35.4, 35.5**

  - [x] 10.4 Implement `export-kiro-spec`
    - Create `supabase/functions/export-kiro-spec/{index.ts,deno.json,deno.lock}`: strict body, `application/zip` response with `Content-Disposition` (`<slug>.zip`), `Content-Length`, `Cache-Control: no-store`, `nosniff`, exposed headers; no archive on any validation or limit failure
    - Write route tests: the same authorization matrix, archive contents read back with the independent ZIP reader, usage recorded after validation and before delivery, `429` with `Retry-After`, concurrency with limit `L`, and failure tests delivering no archive
    - **Property 7: The four routes expose only the owner's data and answer missing and foreign resources identically**
    - **Validates: Requirements 26.1, 26.9, 26.14, 26.15, 27.7, 27.8, 27.9, 28.1, 28.4, 28.5, 28.6, 28.9, 28.13, 35.4, 35.5**

  - [x] 10.5 Verify discovery and configuration of the new functions
    - Confirm `scripts/run-deno.mjs` discovers and checks the four new directories without a behavior change; add assertions (never change existing ones) to `scripts/run-deno.test.ts` listing them
    - Confirm the Vitest include covers every new route test and that `supabase/config.toml` lists each route with `verify_jwt = false`
    - _Requirements: 36.2, 28.12, 36.8_

- [x] 11. Checkpoint - Backend complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Build the Web_App foundation
  - [x] 12.1 Create the Design_Tokens and global styles
    - Create `apps/web/app/tokens.css` (light block, `[data-theme="dark"]` block, no-JavaScript `prefers-color-scheme` fallback) with every token of the design (colors, signal colors, type scale, weights, tracking, radii, shadows, focus ring per DD15, easing, durations, spacing, touch target) and `apps/web/app/globals.css` (base element rules, focus-visible ring, reveal classes, hero word keyframes, seam draw, reduced-motion block, smooth scroll only when motion is allowed)
    - Use no color literal outside `tokens.css`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.11, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 5.1, 5.2, 5.4, 5.5, 30.6_

  - [x] 12.2 Add the DM Sans font and license
    - Commit the variable `woff2` file and `OFL.txt` under `apps/web/app/fonts/`, and create the `next/font/local` loader (weights 300 to 900, `swap`, CSS variable `--font-dm-sans`); fetch the font file from its upstream OFL release once at authoring time and make no build-time or run-time network request
    - Confirm `apps/web/web.integration.test.ts` still builds offline
    - _Requirements: 4.1, 32.3, 36.8_

  - [x] 12.3 Implement public configuration, id checks, and Client_Error mapping
    - Create `lib/public-env.ts` (literal `process.env.NEXT_PUBLIC_*` reads, `PublicWebEnvResult`), `lib/ids.ts` (`isUuid`), and `lib/client-error.ts` (`toClientError`, fixed messages, `Retry-After` parsing bounded to 1..604800)
    - Write table-driven tests for the status and code mapping, `anonymousAccessExpired` and `activeResearchLimit` flags, `Retry-After` acceptance and rejection, and configuration errors that name the variable and no value
    - _Requirements: 10.3, 10.5, 10.6, 29.3, 29.5, 35.1_

  - [x] 12.4 Implement the Theme_System
    - Create `lib/theme.ts`, `components/theme/theme-bootstrap-script.ts` (constant string, no interpolation), `ThemeBootstrap.tsx`, and `ThemeToggle.tsx`; apply `data-theme` and `color-scheme` before first paint, follow system changes only while no preference is stored, and store `ph-theme`
    - Write tests: `resolveTheme` over all six `(stored, systemPrefersDark)` cases, invalid stored values ignored, `localStorage` unavailable, toggle label and keyboard operation, persisted choice, and a hash test that computes the SHA-256 of the bootstrap script and compares it with the value recorded in `CONTRIBUTING.md` (add that value there)
    - **Property 11: Theme resolution is total and both Themes meet the contrast minimums** (resolution half)
    - **Validates: Requirements 3.6, 3.7, 3.8, 3.9, 3.10, 3.12, 32.8**

  - [x] 12.5 Implement the contrast computation and test
    - Create `lib/contrast.ts` and `apps/web/theme-contrast.test.ts` that parse `tokens.css` for both Themes, composite alpha colors, and assert every foreground and background pair of the design table meets 4.5:1 for text and 3:1 for large text, control borders, and focus indicators; assert signal colors are never used as text color and only appear in the allowed folders
    - **Property 11: Theme resolution is total and both Themes meet the contrast minimums** (contrast half)
    - **Validates: Requirements 3.4, 3.5, 4.7, 37.7**

  - [x] 12.6 Implement the motion hooks
    - Create `hooks/use-reduced-motion.ts`, `hooks/use-media-query.ts`, and `hooks/use-reveal.ts` (adds the hidden class only after attach and only when motion is allowed; adds `reveal-in` once)
    - Write component tests: no hidden state under `prefers-reduced-motion: reduce`, class added once on intersect, and no hidden state before the hook attaches
    - _Requirements: 5.3, 5.5, 5.7, 35.2_

  - [x] 12.7 Implement shared presentation primitives
    - Create `components/icons/Icon.tsx` (authored inline SVG, one id per shape), `components/live-region/LiveRegion.tsx`, `components/dialog/Dialog.tsx` (`role="dialog"`, `aria-modal`, focus trap, Escape, focus return), and `components/view-state/ViewState.tsx` (loading with `aria-busy`, empty, error with retry, unavailable)
    - Reproduce no image, mascot, logo, copy, or icon set of kerny.io
    - _Requirements: 4.8, 30.5, 31.1, 31.2, 31.3, 31.5_

  - [x] 12.8 Write tests for the primitives
    - Dialog focus trap, Escape, and focus return; ViewState roles and retry callback once per activation; LiveRegion politeness
    - _Requirements: 22.3, 31.4, 30.2_

  - [x] 12.9 Implement the page shell and root layout
    - Create `components/shell/{SkipLink,NavBar,NavMenu,Footer,PageHeading}.tsx`, `hooks/use-route-focus.ts`, the `AppProviders` with the configuration notice, and update `app/layout.tsx` (`lang="en"`, `suppressHydrationWarning` for the two bootstrap attributes, ThemeBootstrap in `<head>`, font variable, skip link first, floating `header`/`nav`, `main`, `footer`); leave the `AuthEntry` as a slot that task 15.4 fills
    - Include the dark-section inversion, `aria-current="page"`, the 768 px menu with `aria-expanded` and `aria-controls`, the footer text of Requirement 6.7, and the route focus move to the `h1`
    - Keep `apps/web/web.integration.test.ts` passing (title, "Problem Hunter", three security headers) and leave `next.config.ts` headers unchanged
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 30.1, 30.3, 30.4, 32.5, 3.12_

  - [x] 12.10 Write component tests for the shell
    - Navigation by role and accessible name: skip link first, links, `aria-current`, menu open and Escape returning focus, call to action contrast class on inversion, footer statement, and the theme toggle inside the nav
    - _Requirements: 6.1, 6.5, 6.6, 6.7, 30.8, 35.2_

- [x] 13. Implement the Credential_Proxy
  - [x] 13.1 Implement the proxy building blocks
    - Create `app/api/ph/_proxy/{allow-list,same-origin,anonymous-cookie,upstream,proxy-log}.ts`: the frozen 15-entry allow-list with methods, query parameters, and body caps; the same-origin check (`Sec-Fetch-Site` first, `Origin` fallback, both absent rejected); cookie read, set, and clear helpers with the exact attributes; bounded upstream fetch with the 14 s and 29 s timeouts and the 2 MiB cap; structured logging without secrets
    - _Requirements: 38.2, 38.3, 38.5, 38.6, 38.11, 38.13, 9.1_

  - [x] 13.2 Write unit tests for the building blocks
    - Cookie attribute strings on set and clear, expired credential gives no cookie, same-origin matrix for helper functions, upstream timeout and oversize mapping, log entry contains no secrets
    - _Requirements: 9.1, 38.6, 38.13_

  - [x] 13.3 Implement the proxy handler and route entry
    - Create `app/api/ph/_proxy/proxy.ts` (`handleProxyRequest` in the order of the design) and `app/api/ph/[route]/route.ts` (Node runtime, dynamic, every method exported); implement the identity header matrix, `credential-clear`, `research-create` cookie setting with credential removal from the body, the clear rules on `AUTHENTICATION_REQUIRED` and `ANONYMOUS_ACCESS_EXPIRED`, header pass-through allow-list, and fixed error bodies; never copy an upstream `Set-Cookie`
    - _Requirements: 38.1, 38.4, 38.7, 38.8, 38.9, 38.10, 38.12, 9.1, 9.8, 10.1, 10.9, 22.9, 32.2_

  - [x] 13.4 Write the Proxy_Test_Suite
    - With a fake upstream `fetch`, assert: allow-list and `404` for any other path; header and query-parameter filtering; body and response limits; method and media-type rejections; `x-ph-identity` validation; the identity matrix (`user`, `anonymous` with and without cookie, `research-save` with both, with either selector, and without a token); dropped client-supplied `x-anonymous-credential`; clears on `ANONYMOUS_ACCESS_EXPIRED` and `AUTHENTICATION_REQUIRED`; cookie attributes; removal of `anonymousCredential` from the body; the same-origin matrix including port and scheme mismatches; timeouts and transport failures; no upstream `Set-Cookie` copied; and `OPTIONS` answered `405`
    - _Requirements: 38.14, 35.11, 9.1, 9.2, 9.7_

  - [x] 13.5 Write the proxy no-secret-leakage tests
    - **Property 8: No credential or token appears in any browser-visible output** (proxy half)
    - For every Proxy_Test_Suite case assert the credential, cookie value, and access token appear in no response body, no response header other than the cookie's own `Set-Cookie`, and no log entry
    - **Validates: Requirements 38.15, 32.9, 35.11, 9.3**

- [x] 14. Implement the browser client modules
  - [x] 14.1 Implement the Api_Client and download helper
    - Create `lib/api-client.ts` (typed routes, `x-ph-identity`, bearer token only for `user` or `research-save`, route-schema validation, 15 s and 30 s timeouts, abort on unmount, no logging, no automatic retry of exports, `Retry-After` exposure) and `lib/download.ts` (`saveDownload`, filename validation `^[a-z0-9-]{1,48}\.(md|zip)$` with fixed fallbacks, object URL revoked after use)
    - Write tests: each route builds only `/api/ph/<route>` URLs, UUID checks skip the request, schema failure gives `unexpected_response`, error mapping never carries server text, timeout and abort, download content-type check and filename fallback, and no retry of export requests after any failure
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 26.18, 32.7, 35.1_

  - [x] 14.2 Implement the Hint_Store
    - Create `lib/hint-store.ts` with `makeHintStore` (keys `ph-ownership` and `ph-pending-save`, cap 50, expiry pruning, memory fallback, `lastAnonymousRemoved` only on conversion or expiry, Pending_Save cleanup)
    - Write tests: upsert and cap eviction (no credential clear on eviction), expiry deletion, conversion to `user`, memory fallback when storage throws, malformed stored data, and Pending_Save deletion rules
    - _Requirements: 9.4, 9.5, 9.6, 9.10, 9.11, 35.1_

  - [x] 14.3 Implement the Supabase_Client_Module
    - Create `lib/supabase-client.ts` as the only `createClient(` call, using the two public variables, PKCE, session persistence, and exposing only Auth and Realtime operations; return `null` when the public env is invalid or on the server
    - Write tests with an injected factory: only the allowed operations are exposed, and no client is created when the configuration is invalid
    - _Requirements: 22.12, 22.9, 29.3, 1.2_

  - [x] 14.4 Implement `useApiResource`
    - Create `hooks/use-api-resource.ts` with the four-state result, abort on unmount and key change, late result ignored, and one load per `retry()`
    - Write component tests for loading, empty, success, error, retry once per activation, and abort on unmount
    - _Requirements: 31.1, 31.4, 10.4_

  - [x] 14.5 Implement the Poll_Controller
    - Create `features/progress/poll-controller.ts` with the injected clock, timers, random source, fetch, and visibility source: 2 to 3 s cadence, 20 s reconciliation while subscribed, failure backoff from 3 s to 30 s with `Retry-After` up to 60 s, one request in flight, `requestNow` replacement rule, hidden-tab pause, terminal stop, `unavailable` handling, identity switch retry, five-failure notice, and dispose
    - **Property 12: The Poll_Controller keeps one request in flight and bounds its backoff**
    - Table-driven scenarios: steady success, failure run, longer and shorter `Retry-After`, hidden then visible, terminal status, identity switch, and fifth consecutive failure
    - **Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.10, 11.11, 12.5, 12.6**

  - [x] 14.6 Implement the Realtime_Subscription
    - Create `features/progress/realtime-subscription.ts` with an injected channel factory: subscribe only to `progress:<viewed sessionId>`, validate each payload with `ProgressViewSchema`, request a status read on `SUBSCRIBED`, hand off to polling on error, timeout, or close, update the token on refresh, and remove the channel on close
    - Write tests with a fake channel: subscribe, message receipt, invalid payload ignored, wrong topic refused, error with polling fallback, resubscribe, token refresh, and cleanup
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.6, 12.7, 12.8, 12.10, 12.11_

  - [x] 14.7 Implement session identity and the progress hook
    - Create `features/research-session/session-identity.ts` (`requestWithSessionIdentity`, `pickIdentity`, in-memory last-success map holding identities only) and `features/progress/use-research-progress.ts` wiring the Api_Client, Poll_Controller, Realtime_Subscription, visibility, and live-region announcement of status changes
    - Write tests: hint-driven identity choice, single repeat as `anonymous` after `authentication` or `not_found` when no hint exists, no repeat for exports, announcement once per status change, and switch of identity after a completed save
    - _Requirements: 9.7, 10.10, 11.8, 11.9, 12.9, 14.7_

- [x] 15. Build the views
  - [x] 15.1 Implement the labels and badges
    - Create `components/labels/{label-tables.ts,KindMarker.tsx,StatusBadge.tsx,Legend.tsx}` with the fixed Content_Kind and Audit_Status tables, border styles of at least 2 px, and the legend disclosure
    - **Property 10: Content_Kind and Audit_Status markers are fixed and pairwise distinct**
    - Component tests: each marker's label, icon id, and border style equal the fixed table and are pairwise distinct; each badge's text and icon equal the table, the accessible name contains the text, and the badge renders the status it receives without deriving one
    - **Validates: Requirements 20.1, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9**

  - [x] 15.2 Implement the Source_Link and escaped rendering
    - Create `components/source-link/SourceLink.tsx` (validates with `HttpUrlSchema`, renders `a` only for `http` or `https` with `target="_blank"` and `rel="noopener noreferrer"`, plain text otherwise, punycode host, full URL in the accessible description, `dir="auto"`)
    - **Property 9: External text renders as inert text and external links use only safe schemes**
    - Render fixtures containing `<script>`, `<img onerror>`, `javascript:` and `data:` URLs, and Markdown in every text field; assert no element, attribute, or link is created from them
    - **Validates: Requirements 21.1, 21.2, 21.3, 21.4, 21.5, 21.7, 21.8**

  - [x] 15.3 Implement the assembly line signature
    - Create `components/assembly-line/AssemblyLine.tsx` with authored inline SVG modules, the stitched seam, variants `hero`, `progress`, and `compact`, decorative `aria-hidden`, and a fully drawn static state under reduced motion
    - _Requirements: 4.9, 4.11, 13.3, 5.4, 5.6_

  - [x] 15.4 Write tests for the assembly line
    - Module states map to text supplied by the caller; the seam renders drawn with no transition under reduced motion; the SVG is `aria-hidden`
    - _Requirements: 4.9, 5.4_

  - [x] 15.5 Implement authentication and the Auth_Modal
    - Create `features/auth/{AuthProvider.tsx,AuthModal.tsx,AuthEntry.tsx,auth-errors.ts}`: sign up, sign in, and sign out through the Supabase_Client_Module; `onAuthStateChange` handling for `SIGNED_IN` (completes a Pending_Save once), `TOKEN_REFRESHED`, and `SIGNED_OUT`; removal of `code` and error parameters from the address bar; constant same-origin `emailRedirectTo`; no redirect target read from any URL; fill the `AuthEntry` slot of the layout
    - Component tests: focus trap, Escape, and focus return; field validation with fixed non-echoing messages; five error categories without server text; confirmation-required message; Pending_Save continuation; sign-out leaves hints and cookie unchanged
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.10, 22.11, 22.14, 22.15, 9.9, 35.2_

  - [x] 15.6 Implement the Landing_Page
    - Create `features/landing/*` and update `app/page.tsx` as server components: hero with the slogan and "Evidence Before Ideas" (word reveal), the problem, the eight stages in order, the four agents, the four source categories as text, the "stitched result" dark band, the honesty section, and calls to action to `/discover`; no statistic, testimonial, or user count
    - Keep `apps/web/web.integration.test.ts` passing
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 4.10, 4.11, 5.2_

  - [x] 15.7 Write tests for the Landing_Page
    - Contains the slogan, the principle, the eight stage names, the four agents, the non-guarantee statement, and no digits presented as statistics; illustrations are `aria-hidden` or have text alternatives; content renders without reveal classes
    - _Requirements: 7.2, 7.3, 7.5, 7.7, 7.8_

  - [x] 15.8 Implement the Discover_Form
    - Create `features/discover/{DiscoverForm.tsx,discover-model.ts,languages.ts}` and `app/discover/page.tsx`: required Region, Audience, and Languages (18 languages, one to five), optional Industry, validation with `ResearchConfigurationSchema` mapped to fixed non-echoing messages, focus to the first failing field, single pending submission, hint recorded before navigation, one repeat after cleared cookie, active-research message on `limit_exceeded`, and values held only in component state
    - Component tests: each rule message, `aria-invalid` and `aria-describedby`, no value echo, disabled pending submit, body contains only the four fields, identity selector by sign-in state, and the failure paths keeping the entered values
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.12, 35.2, 35.6_

  - [x] 15.9 Implement the Progress_Experience and session gate
    - Create `features/progress/{ProgressExperience.tsx,PreliminaryFindings.tsx,progress-model.ts}`, `features/research-session/{SessionGate.tsx,AnonymousExpiryNotice.tsx}`, and `hooks/use-leave-confirmation.ts`: eight-stage ordered list with text states, icons, and `aria-current="step"`; "Stage N of 8"; agent name; sources found and reused; pending and failed messages by `failureCode`; preliminary Pain_Point titles from stage 3 per change of stage; anonymous expiry notice from the Ownership_Hint; browser leave confirmation for a completed, anonymous, unsaved session; notice for explorer routes while a session is active
    - Component tests: all eight stages present in order, states conveyed by text and icon, no announcement without a change, connection notice after five failures, failure message per code, preliminary panel without actions, and the loading and error rules before the first response
    - _Requirements: 13.1, 13.2, 13.4, 13.5, 13.6, 13.8, 13.9, 13.10, 13.11, 14.7, 23.9, 11.5, 11.6, 35.2_

  - [x] 15.10 Implement the Results_Dashboard and session view
    - Create `features/results/{ResultsDashboard.tsx,results-model.ts,limitation-messages.ts}`, `features/research-session/ResearchSessionView.tsx`, and `app/research/[sessionId]/page.tsx`: configuration summary, Pain_Points with their Opportunity_Cards, counts with text labels, Audience_Profile labeling, fixed limitation sentences by code, links to the four explorers and the legend, audit disclaimer, partial-results banner and no export action for `failed`, empty states, and the single `research-results` request handed over from the Progress_Experience on terminal status
    - Component tests: completed, failed with and without findings, empty completed session, each limitation code sentence, and the loading, error, and unavailable states
    - _Requirements: 13.7, 13.12, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.8, 14.9, 14.10, 14.11, 20.7, 35.2_

  - [x] 15.11 Implement the Pain_Point_Explorer
    - Create `features/pain-points/{PainPointExplorer.tsx,PainPointDetailView.tsx,pain-point-model.ts}` and the two route pages: list with validation-status filter and frequency sort in the browser, "AI estimate" intensity, frequency worded as observation, detail with claims, evidence, competitors, gaps, Opportunity_Cards, per-claim evidence links, UUID check before any request, and the four states
    - Component tests: filter and sort, labels, not-found for an invalid id without a request, 404 state, and claim links
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 21.6, 35.2_

  - [x] 15.12 Implement the Market_Explorer
    - Create `features/market/{MarketExplorer.tsx,CompetitorCard.tsx,market-model.ts}` and the route page: competitors with pricing ("Price not available" for `unavailable`, price text with Source_Link for `documented`), gaps as interpretations, economic indicators with "Unavailable" for null, a statement for a null Market_Context, and the four states
    - Component tests for each pricing status, null indicator values, and the null context
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 35.2_

  - [x] 15.13 Implement the Opportunity_Explorer and cards
    - Create `features/opportunities/{OpportunityExplorer.tsx,OpportunityCard.tsx,opportunity-model.ts}` and the route page: cards grouped by Pain_Point with Status_Badge, source indicator linking to the evidence view, "See more" link with an accessible name containing the Opportunity name, Audit_Status filter in the browser, "Preliminary, not fully audited" marker and no export actions for `failed`, and the four states
    - Component tests for the card content, the link names, filtering, and the failed-session marker
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 21.6, 35.2_

  - [x] 15.14 Implement the save flow and export actions
    - Create `features/save/{SaveAction.tsx,SaveDialog.tsx,save-flow.ts}` and `features/export/{DownloadOpportunityFile.tsx,CreateWithKiro.tsx,export-messages.ts}`: `runSave` outcomes (`saved`, `cannot_save_here`, `anonymous_access_expired`, `sign_in_again`, `failed`) with the hint, Pending_Save, and credential-clear rules; two-choice dialog for visitors; one request per click, pending state, download through `saveDownload`, fixed messages per Client_Error kind, reset time and disabled button after `limit_exceeded`, and no automatic retry
    - Component and unit tests for every outcome and message, button disabled until the reset time, the Kiro note, and the live-region announcements
    - _Requirements: 23.9, 23.10, 23.11, 23.12, 23.13, 23.14, 23.15, 26.18, 26.19, 25.19, 27.12, 9.10, 9.11, 10.10, 35.2_

  - [x] 15.15 Implement the Opportunity_Page
    - Create `features/opportunities/{OpportunityPage.tsx,ScoreList.tsx,PersonaCard.tsx,OpportunityPreview.tsx,AuditSection.tsx}` and the route page: every `OpportunityDetailSchema` field with its Kind_Marker, eight scores each labeled "AI estimate" with direction text and "Not enough evidence" for null (no overall score), the labeled persona, the labeled illustrative preview built only from the name and main features, the `#audit` section reading `opportunity-audit` only, the persistent Sources section, and the Save, "Create with Kiro", and specification actions disabled with a reason unless `completed`
    - Component tests: persona label and absence of photo, name, and quotation markup; preview label and content limits; null scores; audit not-yet-audited state; sources always visible; 404 state; and actions disabled for non-completed sessions
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10, 19.6, 19.8, 20.2, 35.2_

  - [x] 15.16 Implement the Evidence_Explorer
    - Create `features/evidence/{EvidenceExplorer.tsx,evidence-query.ts}` and the route page: exactly-one valid filter from the query string (otherwise unfiltered), `limit` 20, "Load more" appending the next page, supporting and contradicting evidence distinguished by text, icon, and border, excerpt origin, accessibility, and Source_Links
    - Component tests: filter parsing (two filters, a non-UUID), pagination append, contrast of supporting and contradicting markers, and the four states
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.7, 35.2_

  - [x] 15.17 Implement the Specification_Page
    - Create `features/specification/SpecificationPage.tsx` and the route page: thirteen sections, Kind_Marker per item, "Assumption to validate" for hypotheses, "Generic scaffolding, not derived from research" for template items, reference links to the Evidence_Explorer and Source_Links from the `sources` index, empty-section text, and download actions disabled with a reason unless `completed`
    - Component tests for each label rule, reference rendering, empty sections, and the disabled actions
    - _Requirements: 25.17, 25.18, 25.19, 35.2_

  - [x] 15.18 Implement the Library_Page
    - Create `features/library/LibraryPage.tsx` and `app/library/page.tsx`: sign-in prompt and no request when signed out; "Saved" (default) and "All research" tabs as a `tablist`; pages of 12 with "Load more"; entries with audience, region, industry, languages, status text, saved indicator text, date, and link; no rename or delete
    - Component tests for the signed-out state with no request, tab switching, pagination, and the four states
    - _Requirements: 24.10, 24.11, 24.12, 24.13, 35.2_

  - [x] 15.19 Write the table-driven view-state tests
    - Render every data view in loading, empty, error, and success states with a fake Api_Client and assert the visible text and roles of each, plus a fixed message per Client_Error kind with no server text, one shared `not_found` and `authentication` message with links to Home and Discover, and exactly one request per retry activation
    - _Requirements: 31.1, 31.2, 31.3, 31.4, 31.6, 35.2_

  - [x] 15.20 Write the accessibility component tests
    - Query the Navigation, Discover_Form, Auth_Modal, Progress_Experience, Opportunity_Card, and Status_Badge by role and accessible name only; assert one `h1` per page, no skipped heading levels, labelled controls, named icon-only controls, `aria-busy` loading states, and live-region announcements limited to changes
    - _Requirements: 30.1, 30.2, 30.3, 30.4, 30.5, 30.7, 30.8, 35.2_

  - [x] 15.21 Write the credential-absence scan over every view
    - **Property 8: No credential or token appears in any browser-visible output** (view half)
    - Render every view with fixtures that carry a sentinel credential and access token and scan the document, the URL, `localStorage`, `sessionStorage`, `document.cookie`, and console output for either sentinel
    - **Validates: Requirements 9.3, 32.9, 35.2**

- [x] 16. Checkpoint - Web_App views complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 17. Add the Web_App architecture and security tests
  - [x] 17.1 Implement the Web_Architecture_Test
    - Create `apps/web/web-architecture.test.ts` scanning `apps/web` (excluding tests, `node_modules`, and `.next`) and failing on: imports from `supabase/`, provider SDKs, `pg`, or Node built-ins in client code; `.from(`; `createClient(` outside `lib/supabase-client.ts`; `document.cookie`; the cookie name or `x-anonymous-credential` outside `app/api/ph/`; storage keys other than `ph-theme`, `ph-ownership`, and `ph-pending-save`; `dangerouslySetInnerHTML` outside `ThemeBootstrap.tsx`; `innerHTML`, `eval`, or `new Function`; and any `process.env` read not starting with `NEXT_PUBLIC_` apart from `NODE_ENV`
    - Match import statements and call expressions rather than substrings; include a negative fixture proving each rule fails when violated
    - _Requirements: 1.2, 1.9, 21.7, 32.2_

  - [x] 17.2 Write static security checks for the Web_App
    - Assert route handlers exist only under `app/api/ph/`, no Server Action exists, no server component or layout reads cookies, request headers, or the user session, inline `style` attributes use only code constants, and no source file references a third-party host
    - _Requirements: 32.2, 32.3, 32.6_

- [x] 18. Build the Fake_Backend and end-to-end suite
  - [x] 18.1 Create the Playwright configuration and web launcher
    - Create `e2e/playwright.config.ts` (Chromium only, no retries, `webServer` running the launcher) and `e2e/start-web.mjs` (builds `apps/web` with `NEXT_PUBLIC_SUPABASE_URL` pointing at the Fake_Backend, then runs `next start`)
    - Require the browser download only for `pnpm test:e2e`
    - _Requirements: 35.8, 35.9, 36.5_

  - [x] 18.2 Implement the Fake_Backend
    - Create `e2e/fake-backend/{main.ts,server.ts,scenario.ts,auth.ts,fixtures.ts,fixtures.test.ts}`: a Node HTTP server implementing the Existing_Routes and Application_Routes contracts (scripted eight-stage progress, results, evidence, export documents built with the real domain functions, limit scenarios) and the minimal Supabase Auth endpoints; validate every fixture against the Contracts_Package schemas in `fixtures.test.ts`; implement no WebSocket (polling covers registered users)
    - _Requirements: 35.3, 35.8, 35.9_

  - [x] 18.3 Implement the E2E support helpers
    - Create `e2e/support/{network-audit.ts,credential-scan.ts}` and a theme fixture: record every request and assert each targets only the Web_App or Fake_Backend origin and none targets `/functions/v1/`; scan page, URL, storage, and cookies readable by scripts for sentinels; parametrize journeys by Theme
    - _Requirements: 32.3, 9.3, 35.7_

  - [x] 18.4 Write the research journey tests
    - Journeys: start anonymous research and submit the Discover form (region, audience, languages, optional industry); monitor progress through all eight stages by polling; explore problems, competitors, and opportunities; review evidence; run in the light and dark Themes; assert the interface-facing items 1, 2, 16 to 21, 27, and 29 to 32 of `doc/spec-project.md` section 22
    - _Requirements: 35.6, 35.7, 37.8, 8.8, 11.1, 13.1_

  - [x] 18.5 Write the opportunity and export journey tests
    - Journeys: open an opportunity with "See more" and reach its sources; save by downloading the opportunity file; generate the product specification; export the Kiro ZIP and read its three entries with a reader in the test; assert the limit message and disabled state on denial; run in both Themes
    - _Requirements: 35.6, 35.7, 25.19, 26.18, 26.19, 27.12_

  - [x] 18.6 Write the registration and save journey tests
    - Journeys: save by registering with and without email confirmation (including completion from a second tab), save existing research after sign-in, library listing of the saved research, and sign-out leaving the anonymous cookie in place
    - _Requirements: 35.6, 22.7, 22.8, 23.12, 23.13, 24.11, 9.9_

  - [x] 18.7 Write the theme and reduced-motion journey tests
    - Assert no flash of the wrong Theme on first paint, a persisted explicit choice, system changes followed only without a stored choice, and one journey with `prefers-reduced-motion: reduce` emulated showing final states with no animated position or scale change
    - _Requirements: 35.6, 35.7, 3.6, 3.7, 3.9, 5.4, 37.7_

  - [x] 18.8 Write the keyboard-only journey test
    - Complete the path from Home to an Opportunity_Page with the keyboard only, asserting focus order, the skip link, the menu, modal focus trapping, and focus on the `h1` after navigation
    - _Requirements: 30.8, 30.2, 30.3, 35.6_

  - [x] 18.9 Write the build-output and network audit specs
    - Create `e2e/build-output.spec.ts` scanning `apps/web/.next` for server-secret names and sentinels, and assert across all journeys that no browser request targets an Edge Function URL or a third-party host
    - **Property 8: No credential or token appears in any browser-visible output** (build output half)
    - **Validates: Requirements 32.1, 32.3, 38.15, 37.9**

- [x] 19. Add deployment tooling and perform the confirmed deployment
  - [x] 19.1 Implement the deployment script
    - Create `scripts/deploy-functions.mjs`: refuse to run without `--confirm` or without `supabase/.temp/project-ref`; compute the redeployment set by scanning imports of every `supabase/functions/*/index.ts` for `../research/` and `../_shared/` (DD23); deploy `research-library` first, then the remaining routes and redeployed functions; print no secret value; stop on the first failure
    - _Requirements: 33.1, 33.2, 33.11, 33.12_

  - [x] 19.2 Write tests for the deployment script
    - Test the import-scan set computation, the stage ordering, and the refusal without `--confirm` or a project reference, without invoking the CLI
    - _Requirements: 33.2, 33.12_

  - [x] 19.3 Implement the deployment check script
    - Create `scripts/deployment-check.mjs` asserting without any paid provider call: `health` is `200`; `research-status` for a random UUID returns a controlled `404` or `401` with no stack trace; `research-library` without a token is `401`; each Application_Route returns `405` for a wrong method; preflight returns the allow-origin header only for allowed origins; `cache-stats` and `cache-invalidate` reject requests without the administration secret; the worker schedule exists and targets `research-worker`; and it lists security advisor WARN and ERROR findings
    - _Requirements: 33.7, 33.8, 33.9_

  - [x] 19.4 Write the deployment runbook
    - Create `doc/deployment.md` with the deployment order and stages, Edge Function secrets by name, hosted Auth settings and the confirmation checklist item (OQ1, OQ2 placeholders), Vercel environment (`NEXT_PUBLIC_*` only), the Deployment_Check procedure, the manual live check with real providers (excluded from the default suite), the known intended advisor findings, the drift exclusion list, and the statement that the maintainer deploys the Web_App to Vercel
    - _Requirements: 33.3, 33.5, 33.6, 33.9, 33.10, 33.13, 37.5_

  - [x] 19.5 Perform the staged Edge Function deployment after explicit confirmation
    - Before any cloud action, ask the user with the `user_input` tool for explicit confirmation to deploy and for confirmation that the Edge Function secrets are set by the user; do nothing and report the task as blocked if the user does not confirm
    - After confirmation: re-apply `public.claim_stage_job` from its migration file, apply the two new migrations through the repository files, run `node scripts/deploy-functions.mjs --confirm` in the staged order, run `scripts/deployment-check.mjs`, run the drift guard hooks and the schema drift check and require "in sync", and record the result in `doc/deployment.md` without secrets
    - Never print or write a secret value
    - _Requirements: 33.1, 33.2, 33.3, 33.4, 33.5, 33.7, 33.8, 33.9, 33.11, 33.12, 37.5, 37.6_

- [x] 20. Update repository documentation
  - [x] 20.1 Update `CONTRIBUTING.md`
    - Describe the Web_App structure and how to run and test it, the Theme tokens, the Anonymous_Cookie and Credential_Proxy, the four Application_Routes and their authorization rules, the export limits (per Anonymous_Session, with rate limiting of repeated creation owned by Spec 07), the dependency justifications, the recorded bootstrap script SHA-256, the E2E suite, the interface voice with examples, the Secure-cookie note for Safari, and the scope boundary; replace the statement that the Web_App is a shell
    - _Requirements: 36.7, 4.10, 27.11, 32.8, 37.10, 22.13_

- [x] 21. Final checkpoint - Completion
  - Run the aggregate `pnpm check` and `pnpm test:e2e` and ensure type checking, linting, formatting, tests, database tests, and the existing guard checks report zero failures
  - Confirm the assertions of the Specs 01 to 05 tests are textually unchanged apart from the inventory additions of task 8.8, that no unused dependency or code was introduced, that every migration and function of this spec has a repository file, and that the Deployment_Check result is recorded
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 37.1, 37.2, 37.3, 37.4, 37.5, 37.6, 37.7, 37.9, 36.8, 35.10_

- [ ] 22. UI polish amendment (Requirements 40 to 47)
  - [x] 22.1 Add `lucide-react`, its allow-list entry, and the Web_Architecture_Test rules
    - Run `pnpm --filter @problem-hunter/web add lucide-react` (the workspace package name of `apps/web`), choosing a release whose `peerDependencies` include `react@^19`; commit the updated `pnpm-lock.yaml`; confirm the offline `apps/web/web.integration.test.ts` build still passes
    - Add the single string `"lucide-react"` to the `apps/web/package.json` list of the runtime-dependency allow-list test in `supabase/functions/research/mod.test.ts`; change no other line of that file
    - Extend `apps/web/web-architecture.test.ts` to fail on a `lucide-react` import outside `components/icons/Icon.tsx` and on a namespace, default, or `lucide-react/dynamic` import, with one passing and one failing fixture per rule
    - _Requirements: 1.7, 45.2, 45.11, 47.7, 37.3_

  - [x] 22.2 Migrate the Icon_Component to `lucide-react`
    - Rewrite `apps/web/components/icons/Icon.tsx`: a frozen `ICON_COMPONENTS` record of named lucide imports keeps every existing `IconId` and the `data-icon` attribute, and adds `sun`, `moon`, `sign-in`, `sign-out`, `chevron-down`, `external-link`, `code`, `check`, `arrow-right`, `inbox`, `file-search`, and the eight stage identifiers (`stage-audience` to `stage-audit`); decorative icons are `aria-hidden` and not focusable, an icon with `title` has `role="img"` and an accessible name; no color literal; no brand logo
    - Add `icon-map.test.ts`: the identifier-to-icon map is injective, every identifier used by `components/labels/label-tables.ts` exists, and the eight stage identifiers are distinct; keep the Kind_Marker and Status_Badge tests unchanged
    - Keep the authored `AssemblyLine` glyphs and the Opportunity_Preview as authored SVG and CSS
    - _Requirements: 45.1, 45.2, 45.3, 45.4, 45.9, 45.10, 45.12, 20.9, 4.8_

  - [x] 22.3 Add the polish tokens and extend the contrast test
    - Add to `apps/web/app/tokens.css`, for both Themes, `--color-surface-tint`, `--color-placeholder`, `--color-stage-1` to `--color-stage-8` with their `-tint` tokens, `--color-on-stage`, `--gradient-surface`, `--gradient-wash` (accent opacity at most 12%), `--shadow-inset`, `--shadow-card-hover`, `--nav-offset`, `--press-scale`, `--lift-card`, and `--lift-stage`, with the values and rules of design DD33
    - Extend `apps/web/theme-contrast.test.ts` with the pair table of Property 15 (stage tints, on-stage, placeholder, both gradient stops and the composited wash, tooltip, and footer colors) and the check that the eight stage fills are pairwise distinct in each Theme
    - **Property 15: Stage, placeholder, gradient, tooltip, and footer colors meet the contrast minimums in both Themes**
    - **Validates: Requirements 43.2, 43.3, 40.12, 46.4, 45.7, 44.4, 47.6**

  - [x] 22.4 Add the stylesheet rule tests for color literals, transitions, and stage tokens
    - Create `apps/web/stylesheet-rules.test.ts` with a small tokenizer over the text of every `.css` file under `apps/web` (no CSS parser dependency) and rules: no color literal outside `app/tokens.css` (Requirement 41.6); `transition` and `transition-property` list only `transform`, `opacity`, `color`, `background-color`, `border-color`, and `box-shadow`, and never `all` (46.9); no `--color-stage-*` token as a `color` value (47.6); each rule with passing and failing fixtures
    - Fix every report of the first run (including the white literal in `components/shell/shell.css` and any literal in `app/globals.css`) by replacing the literal with a token; change no Theme value and no behavior
    - The spacing rule (46.10) and the reduced-motion counterpart rule (47.5) are added in task 22.15, after the polished stylesheets exist
    - _Requirements: 41.6, 46.9, 47.1, 47.6, 3.1_

  - [x] 22.5 Implement the IconButton, the Theme toggle, the sign-in entry, and the menu icons
    - Create `components/icon-button/IconButton.tsx` (icon, visually hidden or visible label, `role="tooltip"` Tooltip_Label equal to the name, hover and focus display, Escape dismissal without moving focus, `--touch-target` size, tooltip colors from `--color-inverse-surface` and `--color-on-inverse`, opacity-only transition under reduced motion) and its stylesheet
    - Update `components/theme/ThemeToggle.tsx` (moon in the light Theme, sun in the dark Theme, accessible name from `toggleLabel`), `features/auth/AuthEntry.tsx` ("Sign in" with `sign-in` and "Sign out" with `sign-out`, label visually hidden below 768 px with the accessible name intact), and `components/shell/NavMenu.tsx` (menu and close icons from the Icon_Component, `aria-expanded`, `aria-controls`)
    - Update `ThemeToggle.test.tsx`, `auth.test.tsx`, and `shell.test.tsx` and add `IconButton.test.tsx`: icon by Theme, accessible names unchanged, tooltip text and Escape dismissal, narrow-viewport label hiding with `matchMedia` stubbed, 44 by 44 px minimum size class, and Escape closing the menu with focus return
    - _Requirements: 45.5, 45.6, 45.7, 45.8, 3.8, 6.2, 6.5, 30.4, 47.2_

  - [~] 22.6 Fix the Nav_Header backdrop
    - Update `components/shell/shell.css` and `app/globals.css` so that `.nav-header` has a transparent background, no shadow, no border, no `backdrop-filter`, no painting pseudo-element, and `pointer-events: none` with `pointer-events: auto` on the pill and the open menu panel; set `html` and `body` to `--color-canvas`; pad `main` with `var(--nav-offset)`; add `aria-label="Primary"` to the header navigation
    - Add a component test that renders the layout and asserts the header classes, the `aria-label`, and that `shell.css` sets no background on `.nav-header` (a CSS text assertion); the pixel check is added in task 22.17
    - _Requirements: 41.1, 41.2, 41.3, 41.7, 44.8, 6.8_

  - [x] 22.7 Implement the Site_Footer
    - Create `lib/product-links.ts` (`PRODUCT_LINKS.repository = "https://github.com/Reina905/problem-hunter"`) and rewrite `components/shell/Footer.tsx` with the brand block and slogan, `nav aria-label="Footer"` with Home, Discover, and Library (`aria-current="page"` through a small client child), the "Source code on GitHub" link (`target="_blank"`, `rel="noopener noreferrer"`, generic icon, not a Source_Link), the Requirement 6.7 statement, token-only styles in a new `footer.css` with a three-column grid from 768 px and one column below, 44 px link targets, and no digit in the visible text
    - Add `Footer.test.tsx`: the three links and their destinations, the GitHub link attributes and constant, the statement, the two distinct navigation names, `aria-current`, and the absence of digits in the text content
    - _Requirements: 44.1, 44.2, 44.3, 44.4, 44.5, 44.6, 44.7, 44.8, 6.7, 47.2_

  - [x] 22.8 Fix the Landing_Page hero layout
    - Update `features/landing/Hero` and `features/landing/landing.css` so that the wordmark text, heading, slogan, supporting text, and calls to action flow as one vertical stack with `gap: var(--space-4)`, no absolute or fixed positioning, no negative margin or offset, a heading `line-height` of at least 1.05, `overflow-wrap: anywhere`, and a top padding of `var(--nav-offset)` plus `var(--space-4)`; keep the hero word reveal, the slogan, "Evidence Before Ideas", and the call to action
    - Extend `LandingPage.test.tsx` and add a CSS text test: no hero text selector sets `position: absolute` or `fixed` or a negative margin or offset, and the heading line-height token is at least 1.05; the geometric check is added in task 22.17
    - _Requirements: 42.1, 42.3, 42.5, 42.6, 7.9, 4.2_

  - [~] 22.9 Implement the Stage_Cards
    - Create `features/landing/StageCard.tsx` and update `StagesSection` and `landing.css`: eight cards in one `ol` in stage order, each with the number as text, the name, an authored one-sentence description, a stage icon, the `data-stage` attribute that selects the Stage_Color, the `--stage-index` stagger constant, the reveal hook with a 60 ms stagger, the hover and `:focus-within` lift, badge scale, border color, and `--shadow-card-hover`, the press return, a reduced-motion block that adds no reveal state and no transform, and the no-JavaScript final state
    - Add `StageCards.test.tsx`: eight cards in order with the same names as the Progress_Experience, eight distinct icon identifiers, number text, no `reveal-armed` class under reduced motion, final state without JavaScript, and the reveal hook test of Requirement 5.7 extended with a Stage_Card
    - _Requirements: 43.1, 43.2, 43.4, 43.5, 43.6, 43.7, 43.8, 43.9, 5.7, 47.2, 47.5_

  - [x] 22.10 Implement the region data and the combobox model
    - Create `features/discover/regions.ts` (`REGION_LIST`: at least 8 world regions, then at least 40 countries in alphabetical order, unique labels of 2 to 80 characters) and `features/discover/combobox-model.ts` (`normalizeForSearch`, `rankRegions`, `moveHighlight`, `reduceRegionKey`, `MAX_LANGUAGES`, `toggleLanguage`, `typeAheadMatch`) as pure functions, and add `DISCOVER_PLACEHOLDERS` to `discover-model.ts`
    - Add `combobox-model.test.ts`, `regions.test.ts`, and `languages.test.ts`: the key table of Requirement 40.6, ranking groups, case and diacritic folding, the no-match case, highlight bounds without wrap, language toggle with the cap of five and `blocked`, Language_List order, type-ahead buffer, every region label valid under `ResearchConfigurationSchema`, and every language code valid ISO 639-1
    - **Property 14: Region ranking and language selection are total, bounded, and order-stable**
    - **Validates: Requirements 40.2, 40.3, 40.5, 40.9, 40.10, 8.2**

  - [x] 22.11 Implement the Region_Combobox and the Language_Multiselect and integrate them in the Discover_Form
    - Create `components/combobox/useListboxPopup.ts`, `features/discover/RegionCombobox.tsx`, and `features/discover/LanguageMultiselect.tsx` with the roles, ARIA attributes, keys, free text, no-match status, chips with "Remove <language>" buttons, cap announcement, live-region match count, 44 px options, outside-press and blur closing, scroll into view, and a popup that never widens the page at 320 px; update `DiscoverForm.tsx` and `discover.css` to use them, show the four Field_Placeholders in the `--color-placeholder` color, and keep the validation, fixed messages, `aria-invalid`, `aria-describedby`, focus on the first failing field, no value echo, request body, and state-only storage of Requirement 8
    - Add `RegionCombobox.test.tsx` and `LanguageMultiselect.test.tsx` and update `DiscoverForm.test.tsx`: every attribute of Requirement 40.1 and 40.8, every key of 40.6 and 40.9, free text submitted unchanged, the no-match status, pointer selection that keeps focus on the control, the cap message, chip removal, closing on outside press and blur, placeholders in all four fields while empty, validation display with focus on the combobox element, and no echo of the typed text
    - _Requirements: 40.1, 40.4, 40.5, 40.6, 40.7, 40.8, 40.9, 40.10, 40.11, 40.12, 40.13, 40.14, 40.15, 8.1, 8.2, 8.3, 8.4, 8.5, 8.12, 47.2_

  - [x] 22.12 Add the shared polish classes
    - Add to `app/globals.css` the classes `.depth`, `.depth-lift`, `.wash`, `.press`, `.control`, and `.skeleton` with the definitions of the design (token surfaces and gradients, hairline border, `--shadow-card` plus `--shadow-inset`, lift on hover and `:focus-within`, press scale, accent border on control focus, 1.6 s shimmer), and the reduced-motion block that removes every transform and animation of these classes and keeps only color, background, border, and shadow changes of at most 180 ms
    - Keep the focus ring of Requirement 4.7 unchanged and unclipped on every class
    - _Requirements: 46.2, 46.3, 46.6, 46.7, 46.8, 46.12, 46.16, 4.7, 5.4_

  - [~] 22.13 Apply the polish pass to the Polish_Scope views
    - Apply `.wash`, `.depth`, `.depth-lift`, `.press`, and `.control` to exactly the elements of Requirement 46.1: the Hero_Block, agent cards, source-category cards, the "stitched result" band, the honesty panel, the Discover_Form panel, the Progress_Experience summary and stage items (the running item also gets an accent border), the Results_Dashboard header, count tiles, and Pain_Point groups, the Opportunity_Card (with the "See more" arrow shift), and each Opportunity_Page section; give the Interactive_Set its hover, focus-visible, and active states; use only `--space-*` tokens for margins, paddings, and gaps, with `--space-9` and `--space-8` for Landing_Page sections and `--space-5` and `--space-4` for panel padding
    - Do not change any Kind_Marker, Status_Badge, "AI estimate", "AI-synthesized", "Illustrative concept" label, source indicator, or Source_Link, and add no statistic, testimonial, rating, user count, or invented text
    - Run the existing component tests for those labels and views and keep them passing unchanged
    - _Requirements: 46.1, 46.2, 46.3, 46.5, 46.6, 46.7, 46.8, 46.10, 46.14, 46.15, 46.16, 20.9, 21.7_

  - [~] 22.14 Implement the Skeleton and EmptyPanel view states
    - Create `components/view-state/Skeleton.tsx` (variants `cards`, `rows`, and `page`, `aria-hidden` shapes, static under reduced motion) and an `EmptyPanel` in `ViewState.tsx` (a `.depth` panel with a decorative icon, a title, one sentence, and one action, in the voice of Requirement 4.10); wire the Loading state of every data view of Requirement 31.1 (including the Progress_Experience before its first response, with the `rows` variant of eight rows) to a Skeleton with `aria-busy="true"`, a visually hidden loading text that names the content, and the reserved layout space
    - Extend `view-states.test.tsx` (the table-driven test of Requirement 31.6): each data view shows its Skeleton variant while loading, keeps `aria-busy`, hides the shapes from assistive technology, shows the loading text, and shows the empty panel with its icon, explanation, and exactly one action; no number appears as a statistic
    - _Requirements: 46.11, 46.12, 46.13, 31.1, 31.5, 31.6, 47.2_

  - [~] 22.15 Enable the spacing and reduced-motion stylesheet rules
    - Extend `apps/web/stylesheet-rules.test.ts` with the spacing rule (every `margin`, `padding`, `gap`, `row-gap`, and `column-gap` value in the stylesheets of the Polish_Scope is `0`, `auto`, a `--space-*` token, or a `calc()` over those) and the reduced-motion counterpart rule (every rule that sets a non-`none` `transform` on `:hover`, `:active`, `:focus-within`, a reveal class, or inside `@keyframes` has a counterpart in a `@media (prefers-reduced-motion: reduce)` block that sets `transform: none` or `animation: none`), with passing and failing fixtures
    - Fix every report in the Polish_Scope stylesheets without changing a visual value that a token already defines
    - _Requirements: 46.10, 46.16, 47.1, 47.5, 5.4_

  - [~] 22.16 Update the E2E specs to the new Discover controls
    - Create `e2e/support/discover.ts` with `fillDiscoverForm(page, { region, chooseRegion, audience, industry, languages })` (type in the Region_Combobox, optionally click the matching option, open the Language_Multiselect and click each language by role `option` and name, then close it) and replace the Region `fill` and the language checkbox steps in `research-journey`, `registration-save-journey`, `opportunity-export-journey`, and `theme-motion-journey` with it
    - Update `keyboard-journey.spec.ts` to complete the form with the keyboard only: type the region, Tab, type the audience, Tab to the Languages combobox, ArrowDown and Space twice, Escape, Tab, submit, and assert focus lands on the Region combobox after a failed submission
    - Add two scenarios in `research-journey.spec.ts`: a region that is not in the list ("Patagonia") reaches the `research-create` body unchanged, and a region chosen from the list ("Colombia") does too; assert the five-language cap message
    - _Requirements: 47.8, 40.5, 40.9, 40.10, 35.6, 30.8_

  - [~] 22.17 Add the layout regression and reduced-motion E2E specs
    - Create `e2e/layout-regression.spec.ts`, parametrized over the light and dark Themes and the viewport widths 320, 768, and 1280 px: hide the navigation pill and compare the screenshot of the Nav_Header box with the page rendered without the Nav_Header on `/`, `/discover`, and `/library`; sample the top 96 px of `/discover` and `/library` for the canvas color; run the Overlap_Check (pairwise disjoint hero text boxes and heading word boxes after the animations finish, an 8 px gap between the wordmark text and the heading, 16 px between the navigation pill and the first hero text, no horizontal scroll), and repeat it with the root font size doubled
    - Add a reduced-motion test (`reducedMotion: "reduce"`): Stage_Cards and the Opportunity_Card have `opacity` 1 at load and `transform: none` while hovered, a pressed button has `transform: none`, and a Skeleton shown by a delayed Fake_Backend scenario has no running animation
    - _Requirements: 41.4, 41.5, 42.2, 42.3, 42.4, 42.5, 43.7, 46.16, 47.3, 47.4_

  - [~] 22.18 Update `CONTRIBUTING.md`
    - Add the `lucide-react` row to "Dependency justifications" (ISC, tree-shakeable named imports, inline SVG, no runtime CSS, offline build, single `Icon` wrapper), replace the statement that icons and illustrations are authored inline SVG with the statement that interface icons come from `lucide-react` through `components/icons/Icon.tsx` and illustrations remain authored, mention the stylesheet rules (no color literal outside `tokens.css`, spacing tokens, transition properties, reduced-motion counterparts), the new tokens, and the `fillDiscoverForm` E2E helper; update the "Dependency justifications" sentence that lists the packages
    - Run Prettier on the file so the table stays aligned
    - _Requirements: 1.7, 45.11, 36.7_

- [~] 23. Final checkpoint - UI polish amendment complete
  - Run the aggregate `pnpm check` and `pnpm test:e2e` and ensure type checking, linting, formatting, tests, database tests, and the existing guard checks report zero failures, including the layout regression spec in both Themes at 320, 768, and 1280 px
  - Confirm that the assertions of the Specs 01 to 05 tests are textually unchanged apart from the inventory additions of task 8.8 and the single `lucide-react` allow-list entry of task 22.1, that `lucide-react` is the only dependency added, that no unused code was introduced, and that the offline `apps/web/web.integration.test.ts` build passes
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 47.1, 47.2, 47.3, 47.4, 47.5, 47.6, 47.7, 47.8, 47.9, 47.10, 37.1, 37.3, 37.4, 35.12_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every test required by Requirement 35 and every Correctness Property test is a non-optional task
- Each task references specific requirements for traceability
- Property-based testing is not used (`.kiro/steering/testing.md` section 12); all 13 properties are example-based or table-driven tests over enumerated fixtures, tagged `// Feature: application, Property N: <title>`
- Task 19.5 is the only cloud action and requires explicit user confirmation at execution time; the Vercel deployment of the Web_App is a manual maintainer action and is not a task
- Task 12.2 needs the DM Sans variable font file once at authoring time; the build and the tests never use the network
- The default suite needs no network, database, or provider credentials; database tests run only through `pnpm test:db`; end-to-end tests run only through `pnpm test:e2e`
- Task 8.8 is the only place where existing test files are edited, and only by adding inventory entries and one setup call
- Tasks 22 and 23 amend the completed plan after the review of the deployed Web_App (Requirements 40 to 47, Decisions D17 to D19). Tasks 1 to 21 and their checkboxes are unchanged. Task 22.1 adds the one inventory entry `lucide-react` to the allow-list of `supabase/functions/research/mod.test.ts` and no other edit to a test of Specs 01 to 05
- Properties 14 and 15 are table-driven tests like the first 13 and carry the tag `// Feature: application, Property N: <title>`
- Task 22 changes no backend code, no migration, and no Edge Function, so it needs no deployment; the stripe and hero fixes are verified by the pixel and bounding-box checks of task 22.17 and not by a named root cause (design Note N21)
- Task 22.4 adds the stylesheet rules that hold at once; task 22.15 adds the spacing and reduced-motion rules after the polished stylesheets of tasks 22.9 to 22.14 exist, so the suite stays green between tasks

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2", "2.3", "2.5"] },
    { "id": 1, "tasks": ["1.3", "2.4"] },
    { "id": 2, "tasks": ["1.4", "1.5"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.1", "4.2", "4.3", "5.1", "5.2", "5.3", "5.4", "5.5"] },
    { "id": 5, "tasks": ["4.4", "5.6"] },
    { "id": 6, "tasks": ["5.7", "5.8"] },
    { "id": 7, "tasks": ["6"] },
    { "id": 8, "tasks": ["7.1", "8.1", "8.2"] },
    { "id": 9, "tasks": ["7.2", "8.5", "8.6", "8.8"] },
    { "id": 10, "tasks": ["7.3", "7.4"] },
    { "id": 11, "tasks": ["8.3"] },
    { "id": 12, "tasks": ["8.4", "8.7"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1", "10.2", "10.3", "10.4"] },
    { "id": 15, "tasks": ["10.5"] },
    { "id": 16, "tasks": ["11"] },
    { "id": 17, "tasks": ["12.1", "12.2", "12.3"] },
    { "id": 18, "tasks": ["12.4", "12.5", "12.6", "12.7", "13.1", "14.1", "14.2", "14.3", "14.4"] },
    { "id": 19, "tasks": ["12.8", "12.9", "13.2", "13.3", "14.5", "14.6", "15.1", "15.2", "15.3"] },
    { "id": 20, "tasks": ["12.10", "13.4", "14.7", "15.4", "15.5", "15.6"] },
    { "id": 21, "tasks": ["13.5", "15.7", "15.8", "15.9", "15.14", "15.18"] },
    { "id": 22, "tasks": ["15.12", "15.13", "15.15", "15.16", "15.17"] },
    { "id": 23, "tasks": ["15.10", "15.11"] },
    { "id": 24, "tasks": ["15.19", "15.20", "15.21"] },
    { "id": 25, "tasks": ["16"] },
    { "id": 26, "tasks": ["17.1", "17.2", "19.1", "19.3"] },
    { "id": 27, "tasks": ["18.1", "18.2", "18.3", "19.2", "19.4"] },
    { "id": 28, "tasks": ["18.4", "18.5", "18.6", "18.7", "18.8", "18.9"] },
    { "id": 29, "tasks": ["19.5", "20.1"] },
    { "id": 30, "tasks": ["21"] },
    { "id": 31, "tasks": ["22.1", "22.3", "22.10"] },
    { "id": 32, "tasks": ["22.2", "22.4"] },
    { "id": 33, "tasks": ["22.5", "22.7", "22.8", "22.11", "22.12"] },
    { "id": 34, "tasks": ["22.6", "22.9", "22.14"] },
    { "id": 35, "tasks": ["22.13"] },
    { "id": 36, "tasks": ["22.15", "22.16", "22.17", "22.18"] },
    { "id": 37, "tasks": ["23"] }
  ]
}
```
