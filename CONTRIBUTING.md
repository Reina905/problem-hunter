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

| Script                  | Purpose                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`        | Type checks `packages/contracts` and `apps/web`, the root scripts, and the Edge Functions (`deno check`).         |
| `pnpm lint`             | Runs ESLint on the whole repository. Explicit `any` and unused variables are errors.                              |
| `pnpm format:check`     | Verifies Prettier formatting without changing files.                                                              |
| `pnpm format`           | Applies Prettier formatting.                                                                                      |
| `pnpm test`             | Runs Vitest unit and contract tests, then the Deno tests for Edge Functions. Needs no network or provider keys.   |
| `pnpm test:db`          | Runs database tests against the local database. Refuses to run unless the target is classified local or isolated. |
| `pnpm check:migrations` | Migration safety check: fails on a data-losing statement without a preceding data-safety marker.                  |
| `pnpm check:hooks`      | Hook guard check: verifies exactly three enabled, valid drift-guard hooks exist in `.kiro/hooks/`.                |
| `pnpm check:secrets`    | Scans Git-tracked files for known secret patterns.                                                                |
| `pnpm check:schema`     | Verifies the local database schema matches the schema produced by the committed migrations.                       |
| `pnpm check`            | Aggregate quality check: runs all of the scripts above except `build` and `format`.                               |
| `pnpm build`            | Produces a production build of the web application.                                                               |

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

The repository is the source of truth for the hosted Supabase project. Any change made to the cloud project through the Supabase power or MCP tools (schema, RLS policies, functions, triggers, queues, Realtime publications, Edge Function code) must leave a matching file in `supabase/migrations/` or `supabase/functions/`. The three hooks in `.kiro/hooks/` enforce this and report drift. Do not add, remove, disable, or edit them without updating the hook guard check. Secrets are recorded in `.env.example` by name only.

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

Each check exits non-zero on failure and prints the failing file and rule. Add tests for new business rules, validation boundaries, and failure scenarios. The default test suite must pass without Gemini, Tavily, or any other provider credentials.

## Dependency justifications

Dependencies are pinned by `pnpm-lock.yaml`. Before adding one, check that the platform or an existing dependency does not already cover the need.

| Dependency                                  | Workspace | Why it is there                                                                                                        |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------- |
| `zod`                                       | contracts | Runtime validation and inferred types. The only runtime dependency of the contracts package; runs on Node.js and Deno. |
| `next`, `react`, `react-dom`                | web       | Web application framework and UI.                                                                                      |
| `@problem-hunter/contracts`                 | web       | Workspace dependency (`workspace:*`) so the web app uses the same schemas as the backend.                              |
| `typescript`                                | root      | Strict type checking for all workspaces.                                                                               |
| `eslint`, `@eslint/js`, `typescript-eslint` | root      | One shared lint configuration; `typescript-eslint` enforces no explicit `any` and no unused variables.                 |
| `prettier`                                  | root      | One shared formatter. Kept separate from ESLint to avoid overlapping rules.                                            |
| `vitest`                                    | root      | Single Node.js test runner for unit, contract, web, and database tests.                                                |
| `pg`, `@types/pg`                           | root      | Used by the database tests and the schema drift check to connect to local Postgres. No ORM is used.                    |
| `@types/node`                               | root, web | Node.js types for the repository scripts and the web app.                                                              |
| `@types/react`, `@types/react-dom`          | web       | React type definitions.                                                                                                |

No property-based testing dependency is included. It is added only when the first property test is written (see `.kiro/steering/testing.md`). Do not add Redis, Nx, Bazel, Turborepo, or other tools listed as restrictions in `.kiro/steering/tech-stack.md`.

## Foundation scope boundary

Foundation (Spec 01) delivers only the technical base: the monorepo, the web application shell, the contracts package, the Supabase structure, the complete initial schema with RLS enabled and deny-by-default, the Health Edge Function, the toolchain, and this documentation.

It deliberately leaves out, for later specs:

- The research engine and agent logic.
- Provider adapters (Gemini, Tavily, public-data APIs).
- Cache logic and cache administration endpoints.
- Authorization policies (owner-based RLS policies). Until they exist, `anon` and `authenticated` roles are denied on every table.

See the roadmap in [`.kiro/steering/spec-roadmap.md`](.kiro/steering/spec-roadmap.md).

## License

This project is licensed as stated in [`LICENSE`](LICENSE).
