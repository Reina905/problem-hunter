# Problem Hunter — Project Structure Guidelines

## 1\. Project Organization Philosophy

Problem Hunter uses a pnpm-based monorepo.

The repository must maintain a clear separation between:

- Applications.
- Shared packages.
- Supabase backend infrastructure.
- Project documentation.
- Kiro development configuration.

The structure must prioritize:

- Clear ownership of responsibilities.
- Minimal duplication.
- Explicit module boundaries.
- Runtime compatibility.
- Maintainability.
- Straightforward navigation.

**Core principle: Organize by responsibility, not by the number of files or folders.**

## 2\. Root Directory Structure

The repository follows this organizational model:

text

```text
problem-hunter/
├── .kiro/
│   ├── steering/
│   ├── specs/
│   └── hooks/
│
├── .github/
│   └── workflows/ci.yml
│
├── apps/
│   └── web/
│
├── packages/
│   └── contracts/
│
├── supabase/
│   ├── functions/
│   ├── migrations/
│   ├── tests/db/
│   └── config.toml
│
├── e2e/
├── scripts/
├── doc/
│   ├── spec-project.md
│   └── deployment.md
│
├── .env.example
├── .gitignore
├── eslint.config.mjs
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── prettier.config.mjs
├── tsconfig.base.json
├── tsconfig.scripts.json
├── vitest.config.mjs (plus vitest.db.config.mjs and vitest.live.config.mjs)
├── LICENSE
└── README.md
```

This is the structure of the implemented repository. Only directories and files required by implemented functionality should be created.

`README.md` is the single contributor and operator guide: setup, local and hosted runs, credentials, Kiro usage, scripts, and reference. There is no separate `CONTRIBUTING.md`.

`e2e/` holds the Playwright journeys and their fake backend. `scripts/` holds repository-level checks (secret scan, migration safety, schema drift, hook guard, changed-file check) and the deploy and deployment-check scripts. `supabase/tests/db/` holds the database tests.

## 3\. Applications

### apps/web

Contains the Next.js application.

Its internal organization should follow feature-oriented modular design.

Expected organizational areas:

- `app/`: Next.js routing, layouts, and route-level composition.
- `components/`: Reusable presentation components.
- `features/`: User-facing product capabilities.
- `hooks/`: Reusable React hooks.
- `lib/`: Frontend-specific integrations and supporting functionality.

There is no `public/` directory: icons and illustrations are inline SVG or CSS, and the one font (DM Sans) is committed under `app/fonts/` and loaded through `next/font/local`.

Feature-specific components and logic should remain within their corresponding feature when they are not genuinely reusable.

Avoid turning `components/` or `lib/` into generic containers for unrelated functionality.

The web application must not contain Research Engine execution or direct provider implementations.

`app/api/ph/[route]/route.ts` is the Credential_Proxy, a thin same-origin Route Handler. It forwards a fixed allow-list of Edge Function routes, attaches the anonymous credential from an `HttpOnly` cookie server-side, and contains no research logic. All data requests from the browser go through it. The browser talks to Supabase directly only for Auth and private Realtime through supabase-js. It never calls an Edge Function directly.

## 4\. Shared Packages

### packages/contracts

Contains shared runtime contracts and schemas when they are genuinely required by multiple applications or execution environments.

Responsibilities may include:

- Zod schemas.
- Shared request and response contracts.
- Shared domain-facing data structures.
- Inferred TypeScript types.

Contracts must remain independent of frontend frameworks, database implementations, and provider-specific SDKs.

Packages must be compatible with their intended execution environments.

Do not share implementation code merely because two environments use TypeScript.

Additional packages must only be introduced when a concrete reuse or dependency boundary justifies them.

Do not create packages for individual agents, providers, utilities, or database operations without a demonstrated need.

## 5\. Supabase Backend

The `supabase/` directory contains backend infrastructure and database resources.

### supabase/functions/

Contains Supabase Edge Functions.

Research Engine execution and agent orchestration must remain within this backend environment.

Public API operations are exposed as Edge Functions under `/functions/v1/`, one directory with an `index.ts` per function. The implemented functions are:

- Research: `research-create`, `research-status`, `research-cancel`, `research-worker` (called only by `pg_cron`).
- Results: `research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, `opportunity-audit`.
- Application: `research-save`, `research-delete`, `research-library`, `generate-specification`, `export-kiro-spec`.
- Server-side administration: `cache-stats`, `cache-invalidate`.
- Operations: `health`.

The spec that owns each route is listed in `spec-roadmap.md`, and the table of methods and authorization is in `README.md`. Every function sets `verify_jwt = false` in `supabase/config.toml` and authenticates the request itself. Cache administration and the worker are server-side only and reject requests without their shared secret. Every endpoint validates permissions, usage limits, and record ownership.

### supabase/functions/research/

Contains the Research Engine as a shared module: `domain/`, `application/` (use cases, ports, agents, cache manager), `infra/` (Supabase repositories, provider adapters, composition roots), and `testing/` (in-memory doubles, fixtures, contract suites). It has no `index.ts` of its own and is not deployed as a function. The route functions import it through `mod.ts`.

The Research Engine and its four specialized agents must be organized into cohesive internal modules.

Agents must not become independent Edge Functions unless a concrete execution or operational requirement justifies that separation.

### supabase/functions/\_shared/

Contains code shared between Edge Functions.

Appropriate responsibilities include:

- Shared provider infrastructure.
- Common validation mechanisms.
- Shared execution utilities.
- Backend-specific contracts.

Do not use this directory as a generic container for unrelated functionality.

### supabase/migrations/

Contains version-controlled PostgreSQL migrations.

Database schema changes must be introduced through migrations rather than undocumented manual modifications.

The repository is the source of truth for the hosted Supabase project. Any change made to the cloud project through the Supabase power or MCP tools (schema, RLS policies, functions, triggers, queues, Realtime publications, Edge Function code) must leave a matching file in `supabase/migrations/` or `supabase/functions/`. Secrets are recorded in `.env.example` by name only. Hooks in `.kiro/hooks/` enforce this and report drift.

### supabase/config.toml

Contains local Supabase project configuration.

## 6\. Kiro Configuration

The `.kiro/` directory must remain at the repository root.

It contains:

- `steering/`: Persistent project guidance.
- `specs/`: Feature specifications and implementation plans.
- `hooks/`: Automated development workflows, including the Supabase drift guard hooks.

These files are part of the public repository and must not be excluded through `.gitignore`.

Kiro configuration should remain organized and avoid unnecessary documentation duplication.

## 7\. Documentation

The `doc/` directory holds `spec-project.md`, the executive document and technical specification that is the main source of truth for the product. The steering files must be kept consistent with it. It also contains additional technical documentation when necessary.

It may include:

- Development guides.
- Operational instructions.
- Architecture decision records.
- Deployment documentation.
- Integration references.

`doc/deployment.md` is the deployment runbook and holds the recorded deployment check. Product vision, architectural guidelines, and implementation specifications should remain in their respective Kiro directories rather than being duplicated in `doc/`.

## 8\. Dependency Boundaries

The repository must maintain explicit dependency boundaries.

- `apps/web` owns frontend dependencies.
- `packages/contracts` owns dependencies required by shared contracts.
- Supabase Edge Functions own backend-specific dependencies.
- Root dependencies should primarily support repository-level development workflows.

Avoid unnecessary dependencies between workspace packages.

Frontend-specific packages must not leak into backend execution environments.

Deno-compatible backend dependencies must be managed according to Supabase Edge Functions requirements.

## 9\. Naming and Organization

Use consistent and descriptive naming conventions.

- Directories: lowercase.
- Files: descriptive and consistent with their implementation context.
- Feature modules: organized by business capability.
- Shared packages: named according to their actual responsibility.

Avoid unnecessary nested directories.

Do not create separate files for trivial abstractions that are only used once and have no meaningful architectural responsibility.

## 10\. Structural Constraints

Mandatory rules:

- Do not create unnecessary directories or placeholder files.
- Do not create packages for every logical module.
- Do not duplicate contracts across frontend and backend.
- Do not mix frontend and backend implementation details.
- Do not place provider credentials or secrets in frontend code.
- Do not move database migrations outside the Supabase migration directory.
- Do not place Kiro configuration outside the repository root.
- Do not introduce additional monorepo tooling without justification.

The structure may evolve when actual implementation requirements demonstrate a need for change.

Significant structural changes must remain consistent with `architecture.md`.

**Final principle: Keep the monorepo simple enough to navigate, but structured enough to evolve professionally.**