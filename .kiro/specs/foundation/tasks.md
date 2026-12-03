# Implementation Plan: Foundation

## Overview

Implementation language: TypeScript (Node.js for `apps/web`, `packages/contracts`, and `scripts/`; Deno for Supabase Edge Functions), as defined in the design. Tasks are ordered by dependency: monorepo and tooling, contracts, web shell, Supabase structure and initial migration, database target gate and database tests, Health function, quality-check scripts, documentation, and a final checkpoint.

The design's seven Correctness Properties are exhaustive or parametrized tests over small enumerated domains. Per `.kiro/steering/testing.md` §12, no property-based testing library is added. Test sub-tasks are optional (`*`) and each property has its own sub-task.

## Tasks

- [x] 1. Initialize monorepo and shared tooling
  - [x] 1.1 Create root workspace files
    - Create root `package.json` with `packageManager`, `engines`, and `private: true`
    - Create `pnpm-workspace.yaml` declaring exactly `apps/web` and `packages/contracts`
    - Create `.gitignore` excluding dependencies, build output, `.env`, `.env.local`, `.env.*.local`, and local Supabase state, and not excluding `.kiro/` or `.env.example`
    - Do not add Nx, Bazel, Turborepo, Redis, or any property-based testing library
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.9, 9.5, 10.6_

  - [x] 1.2 Configure TypeScript, ESLint, and Prettier
    - Create `tsconfig.base.json` with `strict` and `noUncheckedIndexedAccess` enabled
    - Create one shared flat ESLint config at the root (error on explicit `any` and unused variables, using `@typescript-eslint`)
    - Create one shared Prettier config at the root
    - Keep root `devDependencies` limited to repository-level tools
    - _Requirements: 2.1, 2.4, 2.5, 10.1, 10.2, 10.9, 14.5_

  - [x] 1.3 Configure Vitest for Node workspaces
    - Add a root Vitest config that covers `packages/contracts`, `apps/web`, and `scripts/`
    - Ensure tests need no network access or provider credentials
    - _Requirements: 10.1, 10.5, 11.8_

  - [x] 1.4 Create `.env.example`
    - Document `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, `CACHE_ENABLED`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES`, `ALLOWED_ORIGINS`, and the Supabase variables
    - Use defaults from the requirements (`gemini`, `tavily`, 604800, 604800, 259200, 10000)
    - Group variables as Public_Variables (`NEXT_PUBLIC_*`) or Server_Secrets, with safe placeholders only, and no Server_Secret under a `NEXT_PUBLIC_` name
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.6_

- [x] 2. Implement the contracts package
  - [x] 2.1 Scaffold `packages/contracts` and the session status schema
    - Create `package.json` (Zod as the only runtime dependency) and `tsconfig.json` extending `tsconfig.base.json`
    - Create `src/session-status.ts` with `SessionStatusSchema` (eleven values) and the inferred `SessionStatus` type
    - No Node built-ins, React, Next.js, Supabase, or provider SDK imports
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 2.2_

  - [x] 2.2 Implement API error and health schemas
    - Create `src/api-error.ts` (`code`, `message`, no stack or internals field)
    - Create `src/health.ts` (`status: "ok"`, `service`, ISO `timestamp`)
    - _Requirements: 4.5, 4.6_

  - [x] 2.3 Implement backend environment schema and parser
    - Create `src/env.ts` with `BackendEnvSchema` and `parseBackendEnv`
    - On failure throw an error that names the offending variables and never includes any value
    - _Requirements: 9.7, 9.8, 9.10_

  - [x] 2.4 Create the single package entry point
    - Create `src/index.ts` with named re-exports only
    - Ensure validation failures never echo the full rejected input
    - _Requirements: 4.7, 4.11_

  - [x] 2.5 Write contract test for session status round-trip
    - **Property 1: Session status round-trip**
    - Iterate all eleven values (parse, JSON serialize, parse again, deep equal) and assert an unknown status is rejected
    - **Validates: Requirements 4.4, 4.10, 11.1, 11.2**

  - [x] 2.6 Write unit tests for API error and health schemas
    - Valid and invalid inputs for each schema, and a check that rejected input is not echoed in the failure
    - _Requirements: 4.5, 4.6, 4.11, 11.1_

  - [x] 2.7 Write unit tests for environment validation
    - **Property 5: Backend environment validation names the failure without leaking values**
    - One valid fixture, then for each required variable a missing case and a malformed case; assert the message contains the variable name and no attempted value of any variable
    - **Validates: Requirements 9.7, 9.8, 11.6**

- [x] 3. Checkpoint - Contracts complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Build the web application shell
  - [x] 4.1 Create the Next.js App Router shell
    - Create `apps/web/package.json` (depends on `@problem-hunter/contracts` via `workspace:*`), `tsconfig.json` extending the base, `app/layout.tsx`, and `app/page.tsx` as a server component identifying Problem Hunter
    - Create only the directories that contain files in use; no research, agent, provider, or cache code
    - Use no Server_Secret in any file under `apps/web`
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 14.2_

  - [x] 4.2 Add security headers
    - Create `apps/web/next.config.ts` with `headers()` setting `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY` on every route
    - _Requirements: 3.7_

  - [x] 4.3 Write web integration tests
    - `GET /` returns 200 and contains "Problem Hunter"; the three security headers are present on `/` and one other route
    - Assert the contracts import resolves and type-checks
    - _Requirements: 3.3, 3.4, 3.7, 4.9_

- [x] 5. Create the Supabase structure and initial schema
  - [x] 5.1 Create `supabase/config.toml`
    - Configure database, Auth, Edge Functions, Realtime, and Storage for local development
    - Leave anonymous sign-ins disabled and include no secrets or hosted credentials
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

  - [x] 5.2 Write the initial migration: tables and constraints
    - Create `supabase/migrations/<timestamp>_initial_schema.sql` with all twenty tables, primary keys, foreign keys (`ON DELETE CASCADE` toward `research_sessions`), unique constraints, and CHECK constraints (Session_Status, Job_State, Audit_Status)
    - `research_sessions`: FK to `auth.users` and `anonymous_sessions`, `is_saved` default false, `status` default Pending, and a CHECK that `user_id` or `anonymous_session_id` is not null
    - `anonymous_sessions` stores only a credential hash and `expires_at`
    - Cache tables: unique `cache_key` (`search_cache`, `ai_analysis_cache`, `cache_locks`), unique `(canonical_url, provider)` for `extraction_cache`, `expires_at`, `hit_count` default 0, and no FK to or from Evidence_Tables
    - Structure only, with no seed data, secrets, or data-losing statements
    - _Requirements: 7.1, 7.2, 7.7, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14_

  - [x] 5.3 Add `updated_at` trigger, RLS, and privileges to the migration
    - Create the `updated_at` trigger function and attach it to every table with an `updated_at` column
    - `ENABLE ROW LEVEL SECURITY` on all twenty tables and define no policy
    - `REVOKE ALL` on the Internal_Tables from `anon` and `authenticated`, and revoke default privileges from `anon`
    - _Requirements: 8.15, 8.16, 8.17, 8.18, 8.19, 8.20_

- [x] 6. Database target gate and database tests
  - [x] 6.1 Implement the Database_Target_Classifier
    - Create `scripts/db-target.ts` exporting `classifyDatabaseUrl` returning `local | isolated | hosted | unrecognized` (malformed or missing URL is `unrecognized`)
    - _Requirements: 11.9, 11.10_

  - [x] 6.2 Write unit tests for the classifier
    - **Property 6: Database target classification is total and conservative**
    - Cover local, isolated, hosted production, unrecognized, malformed, and missing URLs; assert only local and isolated are allowed
    - **Validates: Requirements 11.9, 11.10, 11.11**

  - [x] 6.3 Set up the database test project and gate
    - Add a Vitest project for database tests using `pg`, with a setup file that throws before any test when `classifyDatabaseUrl(DATABASE_URL)` is not local or isolated
    - Add helpers to run as `anon` and `authenticated` roles and to seed minimal related rows
    - _Requirements: 11.9, 11.10_

  - [x] 6.4 Write database tests for schema constraints
    - All twenty tables exist with a primary key; orphan inserts rejected; CHECK constraints reject out-of-range `status`, job state, and both `audit_status` columns; cache key uniqueness (including `(canonical_url, provider)`); both-null owner rejected; `updated_at` trigger fires; no FK between Cache_Tables and Evidence_Tables
    - _Requirements: 7.2, 8.3, 8.4, 8.5, 8.7, 8.8, 8.10, 8.11, 8.12, 8.14, 8.15, 8.23, 11.4_

  - [x] 6.5 Write database tests for RLS deny-by-default
    - **Property 2: RLS deny-by-default across the Initial Schema**
    - For every table, role in `{anon, authenticated}`, and operation in `{SELECT, INSERT}`, assert zero rows or rejection; also assert no table in `public` lacks RLS
    - **Validates: Requirements 8.16, 8.17, 8.18, 8.21, 8.22, 11.5**

  - [x] 6.6 Write database test that cache deletion preserves evidence
    - **Property 3: Cache deletion preserves evidence**
    - Seed rows in every Evidence_Table and Cache_Table, delete all Cache_Table rows, assert Evidence_Table row counts are unchanged
    - **Validates: Requirements 8.14, 8.24, 11.7**

- [x] 7. Implement the Health Edge Function
  - [x] 7.1 Create `supabase/functions/health`
    - Create `index.ts` handling GET (200, response validated with `HealthResponseSchema`), OPTIONS (CORS preflight), other methods (405 with `ApiErrorSchema`), and a generic 500 `INTERNAL_ERROR` body
    - Read the CORS allow-list from `ALLOWED_ORIGINS` with no wildcard; no provider calls, database access, env values, or stack traces in responses
    - Add Deno import map or `deno.json` resolving `@problem-hunter/contracts` to `packages/contracts/src` without Node shims
    - _Requirements: 4.8, 5.5, 5.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 14.3_

  - [x] 7.2 Write Deno tests for the Health function
    - Successful GET conforms to `HealthResponseSchema`; non-GET returns 405 conforming to `ApiErrorSchema`; no secret values appear in any response body
    - _Requirements: 6.1, 6.3, 6.4, 11.3_

- [x] 8. Implement quality-check scripts and aggregate commands
  - [x] 8.1 Implement the Migration_Safety_Check
    - Create `scripts/check-migration-safety.ts` scanning `supabase/migrations/*.sql` for `DROP TABLE`, `DROP COLUMN`, narrowing `ALTER COLUMN ... TYPE`, `TRUNCATE`, and `DELETE` without `WHERE`
    - Require a preceding `-- data-safety: (backup|preserve) <non-empty description>` marker; otherwise print file, statement type, and line to stderr and exit non-zero
    - _Requirements: 7.6, 7.8, 7.9_

  - [x] 8.2 Implement the Hook_Guard_Check
    - Create `scripts/check-hooks.ts` asserting that each of the three named drift-guard JSON files in `.kiro/hooks/` exists, is valid hook configuration, and is not disabled (other hook files are allowed); print file name and failed condition and exit non-zero otherwise
    - _Requirements: 12.1, 12.4, 12.5, 12.6_

  - [x] 8.3 Implement the secret-pattern scan
    - Create `scripts/check-secrets.ts` scanning `git ls-files` for known secret patterns, printing file and rule without printing the matched value, and exiting non-zero on a match
    - _Requirements: 9.9, 14.1, 12.4_

  - [x] 8.4 Write tests for the Migration_Safety_Check
    - **Property 4: Migration safety marker detection**
    - Use fixtures under `scripts/__fixtures__/`: each of the five statement types without a marker (fails), with a valid marker (passes), a marker with an empty description (fails), and a non-destructive-only migration (passes)
    - **Validates: Requirements 7.6, 7.9, 7.11**

  - [x] 8.5 Write tests for the Hook_Guard_Check
    - **Property 7: Hook guard completeness**
    - Cover the guarded state, a missing hook, a malformed hook, a disabled hook, and an unrelated extra hook
    - **Validates: Requirements 12.1, 12.5, 12.6, 12.8**

  - [x] 8.6 Write tests for the secret scan and the no-PBT-dependency rule
    - A fixture with a fake key pattern fails and a clean fixture passes; assert no known property-based testing package appears in any workspace `package.json`
    - _Requirements: 9.9, 10.6_

  - [x] 8.7 Implement the schema consistency check
    - Create `scripts/check-schema-drift.ts` that compares the local database schema to the one produced by committed migrations (using the Supabase CLI diff), and exits non-zero with the difference summary
    - Refuse to run unless the target is local or isolated
    - _Requirements: 7.3, 7.5, 5.8_

  - [x] 8.8 Wire root scripts and the aggregate check
    - In root `package.json` add `typecheck` (`tsc -b --noEmit` plus `deno check` for functions), `lint`, `format:check`, `test` (Vitest plus `deno test`), `test:db`, `check:migrations`, `check:hooks`, `check:secrets`, `check:schema`, and `check` running all in order
    - `test:db` is skipped with a clear log line when no local or isolated target is configured, and never silently passes
    - Add the `build` script for `apps/web`
    - _Requirements: 1.7, 1.8, 3.8, 7.10, 10.3, 10.4, 10.5, 10.7, 12.2, 12.4, 12.7_

- [x] 9. Write repository documentation
  - [x] 9.1 Write README and CONTRIBUTING
    - `README.md`: one-paragraph product description, link to `doc/spec-project.md`, prerequisites (Node.js, pnpm, Deno, Docker, Supabase CLI), links to `CONTRIBUTING.md` and `LICENSE`
    - `CONTRIBUTING.md`: setup steps, tool versions, every root script, repository layout and dependency boundaries, migration commands (create, apply, reset, verify), the cloud-change-leaves-files rule, environment variables and the Public_Variable vs Server_Secret distinction, the Vercel/Supabase deployment split, required quality checks, dependency justifications, and the Foundation scope boundary
    - _Requirements: 7.4, 12.3, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 14.4, 14.6_

- [x] 10. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Correctness properties are implemented as exhaustive or parametrized tests, not randomized tests, and no property-based testing library is added
- Database tests run only against a local or isolated database and need no provider credentials

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "1.4", "2.1"] },
    { "id": 3, "tasks": ["2.2", "2.3"] },
    { "id": 4, "tasks": ["2.4"] },
    { "id": 5, "tasks": ["2.5", "2.6", "2.7"] },
    { "id": 6, "tasks": ["3"] },
    { "id": 7, "tasks": ["4.1", "5.1"] },
    { "id": 8, "tasks": ["4.2", "5.2"] },
    { "id": 9, "tasks": ["4.3", "5.3"] },
    { "id": 10, "tasks": ["6.1", "7.1", "8.1", "8.2", "8.3"] },
    { "id": 11, "tasks": ["6.2", "6.3", "7.2", "8.4", "8.5", "8.6", "8.7"] },
    { "id": 12, "tasks": ["6.4", "6.5", "6.6", "8.8"] },
    { "id": 13, "tasks": ["9.1"] },
    { "id": 14, "tasks": ["10"] }
  ]
}
```
