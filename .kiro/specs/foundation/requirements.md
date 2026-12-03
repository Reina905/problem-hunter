# Requirements Document

## Introduction

This document defines Spec 01 (Foundation) of the Problem Hunter roadmap. Foundation establishes the technical base on which all later specs are built: a pnpm workspace monorepo, a Next.js web application shell, a Supabase backend structure, a version-controlled PostgreSQL migration workflow with the complete initial database schema protected by Row Level Security, a shared Zod contracts package that runs in both Node.js and Deno, a strict TypeScript and quality toolchain, environment and secrets management, and contributor documentation.

Foundation contains no research logic, no provider integrations, no cache logic, and no agent logic. Those belong to Specs 02 to 05. The database scope is the migration workflow and the full initial schema structure: Foundation creates every table listed in section 14.1 of `doc/spec-project.md`, with constraints, relationships, and Row Level Security deny-by-default, and contains no business logic. Later specs refine the schema through new migrations and add the Row Level Security policies that belong to them (Specs 02 to 07, consolidated in Spec 07). Security, testing, and validation are part of this spec, following `.kiro/steering/security.md` and `.kiro/steering/testing.md`.

Expected outcome: a functional, well-organized monorepo that is ready for feature development.

## Glossary

- **Monorepo**: The single Git repository `problem-hunter` that contains all applications, packages, and backend resources.
- **Workspace**: A pnpm workspace package declared in `pnpm-workspace.yaml`.
- **Web_App**: The Next.js application located at `apps/web`.
- **Contracts_Package**: The shared package located at `packages/contracts` that holds Zod schemas and the TypeScript types inferred from them.
- **Supabase_Backend**: The directory `supabase/` containing `config.toml`, `migrations/`, and `functions/`.
- **Edge_Function**: A Supabase Edge Function that runs on the Deno runtime.
- **Health_Function**: The Edge Function `health` at `supabase/functions/health` that reports service liveness and proves that Edge Functions can consume the Contracts_Package.
- **Migration**: A versioned SQL file in `supabase/migrations/` that changes the PostgreSQL schema.
- **Initial_Schema**: The complete set of twenty tables listed in section 14.1 of `doc/spec-project.md` (`research_sessions`, `anonymous_sessions`, `research_jobs`, `sources`, `evidence_records`, `claims`, `pain_points`, `pain_point_evidence`, `competitors`, `market_analyses`, `market_gaps`, `business_opportunities`, `opportunity_claims`, `opportunity_scores`, `opportunity_audits`, `agent_runs`, `search_cache`, `extraction_cache`, `ai_analysis_cache`, `cache_locks`), with the fields of sections 14.2 and 14.3 and columns derived from sections 8, 11, and 12, created by the first Migration.
- **Cache_Table**: One of `search_cache`, `extraction_cache`, `ai_analysis_cache`, or `cache_locks`.
- **Evidence_Table**: One of `sources`, `evidence_records`, `claims`, `pain_point_evidence`, `opportunity_claims`, or `opportunity_audits`.
- **Internal_Table**: A Cache_Table, `research_jobs`, or `agent_runs`. Internal_Tables are used only by trusted backend execution and are never exposed to client roles.
- **Audit_Status**: One of Verified, Partially Supported, Unsupported, Contradicted, Needs Review.
- **Job_State**: One of Queued, Running, Completed, Failed, Cancelled.
- **RLS**: PostgreSQL Row Level Security.
- **Client_Facing_Table**: A table in the `public` schema that is reachable through Supabase client APIs. Every table of the Initial_Schema is a Client_Facing_Table for the purpose of RLS enforcement.
- **Toolchain**: The set of tools selected by Foundation: TypeScript (type checking), ESLint (linting), Prettier (formatting), Vitest (unit and contract tests for Node.js packages), and the Deno test runner (Edge Function tests).
- **Quality_Check**: A repository-level command that runs type checking, linting, formatting verification, or tests.
- **Env_Example**: The file `.env.example` at the repository root.
- **Server_Secret**: A credential that must remain server-side: `LLM_API_KEY`, `SEARCH_API_KEY`, the Supabase service role key, and database credentials.
- **Public_Variable**: An environment variable that is safe to expose to the browser, identified by the `NEXT_PUBLIC_` prefix.
- **Drift_Guard_Hooks**: The Kiro hooks in `.kiro/hooks/` that keep the repository synchronized with the hosted Supabase project.
- **Contributor_Guide**: The documentation that explains setup, commands, structure, and contribution rules.
- **Hook_Guard_Check**: The Quality_Check that verifies the guarded state of the Drift_Guard_Hooks.
- **Guarded_State**: The state in which each of the three named Drift_Guard_Hook files (`supabase-block-ddl-via-sql.json`, `supabase-drift-after-cloud-change.json`, `supabase-drift-session-check.json`) exists in `.kiro/hooks/` and is present, valid, and enabled. Other hook files are allowed.
- **Data_Losing_Statement**: A SQL statement in a Migration that alters an existing table in a way that can lose data: `DROP TABLE`, `DROP COLUMN`, `ALTER COLUMN ... TYPE` that narrows the column type, `TRUNCATE`, or `DELETE` without a `WHERE` clause or against existing rows.
- **Data_Safety_Marker**: A SQL comment line of the form `-- data-safety: <backup|preserve> <description>` inside a Migration, where `<description>` is non-empty and names the backup or data-preserving step.
- **Migration_Safety_Check**: The Quality_Check that detects Data_Losing_Statements in Migrations and verifies the presence of a Data_Safety_Marker.
- **Database_Target_Classifier**: The function used by database tests that classifies a database connection URL as local, isolated, hosted, or unrecognized.
- **Session_Status**: One of the eleven research session statuses: Pending, Audience Research, Pain Discovery, Pain Validation, Market Research, Market Gap Analysis, Opportunity Generation, Opportunity Evaluation, Evidence Audit, Completed, Failed.

## Requirements

### Requirement 1: Monorepo Workspace Structure

**User Story:** As a contributor, I want a pnpm workspace monorepo with the documented layout, so that I can navigate the repository and add features without restructuring it.

#### Acceptance Criteria

1. THE Monorepo SHALL contain a root `package.json`, a `pnpm-workspace.yaml`, a committed `pnpm-lock.yaml`, and a `tsconfig.base.json`.
2. THE `pnpm-workspace.yaml` SHALL declare exactly the Workspaces `apps/web` and `packages/contracts`.
3. THE Monorepo SHALL place the web application in `apps/web`, shared contracts in `packages/contracts`, backend resources in `supabase/`, project documentation in `doc/`, and Kiro configuration in `.kiro/` at the repository root.
4. THE Monorepo SHALL contain only the directories and files required by Foundation functionality, with no placeholder directories for later specs.
5. THE Monorepo SHALL NOT include Nx, Bazel, Turborepo, Redis, or any other tool listed as a technology restriction in `.kiro/steering/tech-stack.md`.
6. THE root `package.json` SHALL pin the package manager version through the `packageManager` field and declare the supported Node.js version through the `engines` field.
7. WHEN a contributor runs `pnpm install --frozen-lockfile` on a clean checkout, THE Monorepo SHALL install all Workspace dependencies without modifying `pnpm-lock.yaml`.
8. THE root `package.json` SHALL expose scripts for type checking, linting, formatting verification, and testing that run across all Workspaces.
9. THE `.gitignore` SHALL exclude dependency directories, build output, local environment files, and local Supabase state, and SHALL NOT exclude the `.kiro/` directory.

### Requirement 2: Strict TypeScript Configuration

**User Story:** As a developer, I want a single strict TypeScript baseline shared by all Workspaces, so that type safety is consistent across the project.

#### Acceptance Criteria

1. THE `tsconfig.base.json` SHALL enable strict type checking and SHALL enable `noUncheckedIndexedAccess`.
2. THE Web_App and THE Contracts_Package SHALL each extend `tsconfig.base.json` from their own `tsconfig.json`.
3. WHEN the type check Quality_Check runs on the Monorepo, THE Toolchain SHALL report zero type errors for all Workspaces.
4. IF a source file in a Workspace uses an implicit `any`, THEN THE type check Quality_Check SHALL fail.
5. THE ESLint configuration SHALL report an error for explicit `any` and for unused variables.

### Requirement 3: Web Application Shell

**User Story:** As a developer, I want a minimal Next.js application that builds and runs, so that Spec 06 can add the product interface on a working base.

#### Acceptance Criteria

1. THE Web_App SHALL be a Next.js application written in TypeScript with the App Router, located at `apps/web`.
2. THE Web_App SHALL organize source code into the areas `app/`, `components/`, `features/`, `hooks/`, `lib/`, and `public/` only when each area contains at least one file used by implemented functionality.
3. WHEN a visitor requests the root route `/`, THE Web_App SHALL return an HTTP 200 response rendering a minimal page that identifies the product as Problem Hunter.
4. THE Web_App SHALL import shared types and schemas from the Contracts_Package through the Workspace dependency declaration.
5. THE Web_App SHALL NOT contain research execution logic, agent logic, provider implementations, or cache logic.
6. THE Web_App SHALL read only Public_Variables from the browser bundle and SHALL read Server_Secrets in no file under `apps/web`.
7. THE Web_App SHALL send the response headers `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY` on every route.
8. WHEN the build Quality_Check runs, THE Web_App SHALL complete a production build without errors.

### Requirement 4: Contracts Package

**User Story:** As a developer, I want a shared Zod contracts package that works in both Next.js and Deno, so that frontend and backend use one definition of each data structure.

#### Acceptance Criteria

1. THE Contracts_Package SHALL export Zod schemas and the TypeScript types inferred from them, and SHALL contain no business logic.
2. THE Contracts_Package SHALL declare Zod as its only runtime dependency.
3. THE Contracts_Package SHALL NOT depend on Next.js, React, Supabase client libraries, Node.js built-in modules, or provider SDKs.
4. THE Contracts_Package SHALL export a schema for Session_Status that contains exactly the eleven values defined in the Glossary.
5. THE Contracts_Package SHALL export a schema for the standard API error response containing a machine-readable error code and a user-safe message, with no field for stack traces or internal details.
6. THE Contracts_Package SHALL export a schema for the Health_Function response.
7. THE Contracts_Package SHALL expose its public API through a single entry point.
8. WHEN the Health_Function imports the Contracts_Package, THE Deno runtime SHALL resolve and execute the schemas without Node.js-specific shims.
9. WHEN the Web_App imports the Contracts_Package, THE Next.js build SHALL resolve and execute the schemas without errors.
10. FOR ALL values of the Session_Status schema, parsing the value and then serializing it to JSON and parsing it again SHALL produce an equal value (round-trip property).
11. IF an input does not match a schema, THEN THE schema SHALL return a validation failure that does not echo the full rejected input.

### Requirement 5: Supabase Backend Structure and Configuration

**User Story:** As a developer, I want the Supabase backend structure and local configuration in the repository, so that anyone can run the backend locally and the repository stays the source of truth.

#### Acceptance Criteria

1. THE Supabase_Backend SHALL contain `config.toml`, a `migrations/` directory, and a `functions/` directory.
2. THE `config.toml` SHALL configure the local project for the services used by Problem Hunter: database, Auth, Edge Functions, Realtime, and Storage.
3. THE `config.toml` SHALL enable anonymous sign-ins only if a later spec requires them, and in Foundation SHALL leave email sign-up configuration at the documented local defaults.
4. THE `config.toml` SHALL contain no secrets, API keys, or hosted project credentials.
5. THE Supabase_Backend SHALL store each Edge Function in its own directory under `supabase/functions/`, and SHALL store code shared between functions in `supabase/functions/_shared/` only when at least two functions use it.
6. WHEN a contributor starts the local Supabase stack, THE Supabase_Backend SHALL apply all Migrations in order and start without errors.
7. THE Supabase_Backend SHALL declare the Edge Function dependencies in a Deno-compatible manner and SHALL NOT import Web_App code.
8. WHERE the hosted Supabase project is changed through the Supabase power or MCP tools, THE Monorepo SHALL contain the matching file in `supabase/migrations/` or `supabase/functions/`.
9. THE Monorepo SHALL keep the Drift_Guard_Hooks in the Guarded_State, as verified by Requirement 12.

### Requirement 6: Health Edge Function

**User Story:** As an operator, I want a minimal health endpoint, so that I can verify that Edge Functions deploy and can consume shared contracts.

#### Acceptance Criteria

1. WHEN a GET request is sent to the Health_Function, THE Health_Function SHALL return HTTP 200 and a JSON body that conforms to the health response schema of the Contracts_Package.
2. THE Health_Function SHALL validate its response against the health response schema before sending it.
3. IF a request uses an HTTP method other than GET or OPTIONS, THEN THE Health_Function SHALL return HTTP 405 with a body that conforms to the standard API error response schema.
4. THE Health_Function SHALL return no environment values, Server_Secrets, stack traces, or infrastructure details in any response.
5. THE Health_Function SHALL restrict CORS to origins configured through environment configuration and SHALL NOT use CORS as an authorization mechanism.
6. THE Health_Function SHALL complete within a bounded execution time and SHALL perform no external provider calls.

### Requirement 7: Database Migration Workflow

**User Story:** As a developer, I want all schema changes to flow through version-controlled migrations, so that the database is reproducible and the repository stays the source of truth.

#### Acceptance Criteria

1. THE Supabase_Backend SHALL store every PostgreSQL schema change as a timestamp-ordered SQL file in `supabase/migrations/`.
2. WHEN all Migrations are applied to an empty local database, THE database SHALL reach the complete Initial_Schema of twenty tables without manual steps.
3. WHEN a database reset is run locally, THE Supabase_Backend SHALL recreate the schema from Migrations alone.
4. THE Contributor_Guide SHALL document the commands to create, apply, reset, and verify Migrations.
5. THE Monorepo SHALL provide a Quality_Check that verifies that the local database schema matches the schema produced by the committed Migrations.
6. IF a Migration contains a Data_Losing_Statement, THEN THE Migration SHALL include a Data_Safety_Marker that precedes the statement.
7. THE Migrations SHALL use parameter-free, deterministic DDL and SHALL contain no secrets or environment-specific values.
8. WHEN the Migration_Safety_Check runs, THE Migration_Safety_Check SHALL scan every file in `supabase/migrations/` for Data_Losing_Statements.
9. IF a Migration contains a Data_Losing_Statement without a preceding Data_Safety_Marker, THEN THE Migration_Safety_Check SHALL exit with a non-zero status code and print the Migration file name and the statement type.
10. THE aggregate Quality_Check SHALL include the Migration_Safety_Check, so that the continuous integration run blocks a Migration that fails it.
11. THE Foundation SHALL include unit tests of the Migration_Safety_Check covering each Data_Losing_Statement type without a Data_Safety_Marker, the same statements with a Data_Safety_Marker, a Data_Safety_Marker with an empty description, and a Migration with only non-destructive statements.

### Requirement 8: Initial Schema with RLS Deny-by-Default

**User Story:** As a security-conscious developer, I want the first migration to create every table of the initial data model with constraints and RLS enabled and no permissive access, so that later specs build on a complete structure and no data is exposed before authorization policies exist.

#### Acceptance Criteria

1. THE first Migration SHALL create all twenty tables of the Initial_Schema, with the `research_sessions` fields of section 14.2 and the Cache_Table fields of section 14.3 of `doc/spec-project.md`, and with columns for the other tables derived from sections 8, 11, 12, and 14 of that document.
2. THE first Migration SHALL contain only structure (tables, constraints, indexes, triggers, RLS settings, and privileges) and no business logic or seed data.
3. THE Initial_Schema SHALL define a primary key on every table.
4. THE Initial_Schema SHALL define foreign keys that make `research_sessions` the root of the ownership chain: `research_jobs`, `sources`, `evidence_records`, `claims`, `pain_points`, `competitors`, `market_analyses`, `market_gaps`, `business_opportunities`, and `agent_runs` SHALL each reference `research_sessions`, directly or through a parent table that references `research_sessions`.
5. THE Initial_Schema SHALL define foreign keys for the relationship tables `pain_point_evidence`, `opportunity_claims`, `opportunity_scores`, and `opportunity_audits` to their parent tables, and SHALL delete child rows when the owning `research_sessions` row is deleted.
6. THE `research_sessions` table SHALL define a foreign key from `user_id` to the Supabase Auth users table, a foreign key from `anonymous_session_id` to `anonymous_sessions`, `created_at` and `updated_at` timestamps, and `is_saved` defaulting to false.
7. THE `research_sessions` table SHALL reject any row where both `user_id` and `anonymous_session_id` are null.
8. THE `research_sessions` table SHALL constrain its `status` column to the eleven Session_Status values and SHALL default new rows to Pending.
9. THE `anonymous_sessions` table SHALL store only a hash of the temporary access credential and an expiration timestamp, and SHALL store no plaintext credential.
10. THE `research_jobs` table SHALL constrain its state column to the Job_State values.
11. THE `claims` table and THE `opportunity_audits` table SHALL constrain their audit status columns to the Audit_Status values.
12. THE `search_cache` table, THE `ai_analysis_cache` table, and THE `cache_locks` table SHALL each enforce a unique `cache_key`, and THE `extraction_cache` table SHALL enforce uniqueness of the pair `canonical_url` and `provider`.
13. THE Cache_Tables SHALL contain `expires_at` and `hit_count` columns as specified in section 14.3 of `doc/spec-project.md`, with `hit_count` defaulting to zero.
14. THE Cache_Tables SHALL contain no foreign key to an Evidence_Table, and THE Evidence_Tables SHALL contain no foreign key to a Cache_Table.
15. THE Initial_Schema SHALL define a trigger that keeps `updated_at` current on every table that has an `updated_at` column.
16. THE first Migration SHALL enable RLS on every table of the Initial_Schema.
17. THE first Migration SHALL define no policy that grants access to the `anon` or `authenticated` roles, and owner-based policies SHALL be left to Specs 02 to 07.
18. WHILE no policy has been defined for an operation on a table of the Initial_Schema, THE database SHALL deny that operation for the `anon` and `authenticated` roles.
19. THE first Migration SHALL revoke all privileges on every Internal_Table from the `anon` and `authenticated` roles.
20. THE first Migration SHALL revoke default privileges on the Initial_Schema tables from the `anon` role.
21. WHEN a database test connects as the `anon` role and selects from or inserts into any table of the Initial_Schema, THE database SHALL return no rows or reject the operation.
22. WHEN a database test connects as an `authenticated` role and selects from or inserts into any table of the Initial_Schema, THE database SHALL return no rows or reject the operation.
23. WHEN a database test inserts a row that violates a primary key, foreign key, unique, or check constraint of the Initial_Schema, THE database SHALL reject the insert.
24. WHEN a database test deletes all rows from every Cache_Table, THE database SHALL retain all rows of every Evidence_Table.

### Requirement 9: Environment Variables and Secrets Management

**User Story:** As a contributor, I want documented environment variables with safe placeholders, so that I can configure the project locally without exposing secrets.

#### Acceptance Criteria

1. THE Env_Example SHALL document the variable names `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, `CACHE_ENABLED`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, `CACHE_REFRESH_ENABLED`, and `CACHE_MAX_ENTRIES`.
2. THE Env_Example SHALL document the Supabase variables required by the Web_App and by local development, including the Public_Variables for the Supabase URL and anonymous key.
3. THE Env_Example SHALL contain only variable names, safe placeholder values, and comments, and SHALL group variables as Public_Variables or Server_Secrets.
4. THE Env_Example SHALL document default values for `LLM_PROVIDER` (`gemini`), `SEARCH_PROVIDER` (`tavily`), `CACHE_ENABLED`, `SEARCH_CACHE_TTL` (604800), `EXTRACTION_CACHE_TTL` (604800), `AI_CACHE_TTL` (259200), `CACHE_REFRESH_ENABLED`, and `CACHE_MAX_ENTRIES` (10000), as given in `doc/spec-project.md`.
5. THE `.gitignore` SHALL exclude every real environment file (`.env`, `.env.local`, and `.env.*.local`) and SHALL NOT exclude Env_Example.
6. THE Monorepo SHALL NOT assign a Server_Secret to a variable with the `NEXT_PUBLIC_` prefix.
7. THE Contracts_Package or a backend module SHALL provide a Zod schema that validates the backend environment configuration, and Foundation SHALL include a unit test of that schema.
8. IF a required backend environment variable is missing or malformed, THEN THE environment validation SHALL fail with an error that names the variable and does not print its value.
9. THE Monorepo SHALL contain a Quality_Check that fails if a file tracked by Git contains a string matching a known secret pattern.
10. THE Foundation SHALL NOT log environment values.

### Requirement 10: Linting, Formatting, and Test Toolchain

**User Story:** As a developer, I want a small, consistent toolchain with one command per check, so that quality checks are fast and reproducible.

#### Acceptance Criteria

1. THE Monorepo SHALL use one tool for each responsibility: TypeScript for type checking, ESLint for linting, Prettier for formatting, Vitest for Node.js unit and contract tests, and the Deno test runner for Edge Function tests.
2. THE Monorepo SHALL define a single shared ESLint configuration and a single shared Prettier configuration at the repository root.
3. WHEN the lint Quality_Check runs, THE Toolchain SHALL lint all TypeScript sources of the Web_App and the Contracts_Package.
4. WHEN the format Quality_Check runs in verification mode, THE Toolchain SHALL fail if any tracked source file is not formatted.
5. WHEN the test Quality_Check runs, THE Toolchain SHALL execute all unit and contract tests without network access and without provider credentials.
6. THE Monorepo SHALL NOT include a property-based testing dependency.
7. THE Monorepo SHALL provide a single aggregate Quality_Check command that runs type checking, linting, format verification, and tests.
8. THE Toolchain SHALL run on the Node.js version declared in `engines` and on the Deno version declared in the Contributor_Guide.
9. THE root `devDependencies` SHALL contain only tools that support repository-level workflows.

### Requirement 11: Foundation Test Coverage

**User Story:** As a maintainer, I want automated tests for the Foundation deliverables, so that regressions in the base are caught before feature work builds on it.

#### Acceptance Criteria

1. THE Contracts_Package SHALL include unit tests that cover valid and invalid inputs for each exported schema, including the eleven Session_Status values and an unknown status.
2. THE Contracts_Package SHALL include a contract test for the round-trip property of the Session_Status schema defined in Requirement 4.
3. THE Health_Function SHALL include Deno tests covering a successful GET, an unsupported method, and schema conformance of both responses.
4. THE Foundation SHALL include database tests that verify the primary key, foreign key, unique, and check constraints of the Initial_Schema, including the Session_Status, Audit_Status, and Job_State check constraints and the cache key uniqueness rules.
5. THE Foundation SHALL include a test that fails if any table in the `public` schema lacks RLS, and database tests that verify deny-by-default for the `anon` and `authenticated` roles on every table of the Initial_Schema.
6. THE Foundation SHALL include a test of the environment validation schema covering a valid configuration, a missing variable, and a malformed variable.
7. THE Foundation SHALL include a database test that deletes all rows from every Cache_Table and verifies that all Evidence_Table rows remain.
8. THE default automated test suite SHALL pass without Gemini, Tavily, or other external provider credentials.
9. THE database tests SHALL run only against a database that the Database_Target_Classifier positively classifies as local or isolated.
10. IF the Database_Target_Classifier classifies the target as hosted or unrecognized, THEN THE database tests SHALL refuse to run and exit with a non-zero status code.
11. THE Foundation SHALL include unit tests of the Database_Target_Classifier covering local URLs, hosted production URLs, and unrecognized URLs, including a malformed URL and a missing URL.

### Requirement 12: Kiro Hooks and Continuous Validation

**User Story:** As a maintainer, I want validation to run automatically during development without slowing every interaction, so that errors surface early.

#### Acceptance Criteria

1. THE Monorepo SHALL keep the three named Drift_Guard_Hooks in `.kiro/hooks/` that guard the Supabase cloud project against changes that lack repository files, and SHALL keep them in the Guarded_State.
2. WHERE a Kiro hook runs type checking, linting, or tests, THE hook SHALL trigger on source file save or on task completion and SHALL run only the Quality_Check relevant to the changed files.
3. THE Contributor_Guide SHALL list the Quality_Checks that must pass before a change is integrated: type checking, linting, format verification, unit and contract tests, and migration consistency.
4. IF a Quality_Check fails, THEN THE Quality_Check command SHALL exit with a non-zero status code and print the failing file and rule.
5. WHEN the Hook_Guard_Check runs, THE Hook_Guard_Check SHALL verify that each of the three named Drift_Guard_Hooks exists and that its hook file is present, parses as valid hook configuration, and is enabled.
6. IF a Drift_Guard_Hook is missing, malformed, or disabled, THEN THE Hook_Guard_Check SHALL exit with a non-zero status code and print the hook file name and the failed condition.
7. THE aggregate Quality_Check SHALL include the Hook_Guard_Check.
8. THE Foundation SHALL include unit tests of the Hook_Guard_Check covering the Guarded_State, a missing hook, a malformed hook, a disabled hook, and an unrelated extra hook (allowed; it does not substitute for a missing named hook).

### Requirement 13: Repository Documentation and Contributor Guidelines

**User Story:** As a new contributor, I want clear documentation, so that I can set up the project, run it, and follow its conventions.

#### Acceptance Criteria

1. THE README SHALL describe the product in one paragraph, link to `doc/spec-project.md`, and list the prerequisites: Node.js, pnpm, Deno, Docker, and the Supabase CLI.
2. THE Contributor_Guide SHALL document the setup steps: clone, install dependencies, copy Env_Example to a local environment file, start the local Supabase stack, and start the Web_App.
3. THE Contributor_Guide SHALL document every root script, including its purpose.
4. THE Contributor_Guide SHALL document the repository layout and the dependency boundaries between `apps/web`, `packages/contracts`, and `supabase/`.
5. THE Contributor_Guide SHALL document the rule that cloud changes made through the Supabase power must leave matching files in `supabase/migrations/` or `supabase/functions/`.
6. THE Contributor_Guide SHALL document the environment variables by name, the distinction between Public_Variables and Server_Secrets, and the rule that real secrets are never committed.
7. THE Contributor_Guide SHALL document the deployment split: Vercel hosts the Web_App and Supabase hosts the backend, each independently deployable.
8. THE Contributor_Guide SHALL document the required Node.js, pnpm, and Deno versions.
9. THE Monorepo SHALL retain the existing `LICENSE` file and SHALL reference it from the README.
10. WHERE the Contributor_Guide is a separate file, THE file SHALL be located in `doc/` or at the repository root as `CONTRIBUTING.md`, and THE README SHALL link to it.

### Requirement 14: Foundation Security Baseline

**User Story:** As a security reviewer, I want the foundation to be secure by default, so that later specs inherit safe defaults.

#### Acceptance Criteria

1. THE Monorepo SHALL contain no committed API keys, service role keys, database passwords, or authentication secrets.
2. THE Web_App SHALL expose no Server_Secret through any `NEXT_PUBLIC_` variable, client component, or build output.
3. IF an error occurs in the Health_Function or the Web_App, THEN THE component SHALL return a controlled error response without stack traces, internal paths, or database details.
4. THE Monorepo SHALL pin dependencies through `pnpm-lock.yaml` and SHALL document the justification for each non-obvious dependency in the Contributor_Guide.
5. WHEN a dependency is added to a Workspace, THE dependency SHALL be declared in the `package.json` of the Workspace that uses it and not in the root unless it supports repository-level workflows.
6. THE Foundation SHALL leave the research engine, provider adapters, cache administration endpoints, and authorization policies for later specs and SHALL record this boundary in the Contributor_Guide.

### Requirement 15: Foundation Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Foundation, so that I know when feature specs can begin.

#### Acceptance Criteria

1. WHEN a contributor follows the Contributor_Guide on a clean machine, THE Monorepo SHALL reach a state where the Web_App runs locally, the local Supabase stack runs with all Migrations applied, and the Health_Function responds.
2. WHEN the aggregate Quality_Check runs on the committed Foundation, THE Monorepo SHALL report zero failures.
3. THE Foundation SHALL satisfy the structure, boundaries, and restrictions defined in `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, and `.kiro/steering/architecture.md`.
4. THE Foundation SHALL leave the Monorepo free of unused dependencies and unused code.
