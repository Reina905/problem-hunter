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
├── apps/
│   └── web/
│
├── packages/
│   └── contracts/
│
├── supabase/
│   ├── functions/
│   ├── migrations/
│   └── config.toml
│
├── doc/
│
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── tsconfig.base.json
├── LICENSE
└── README.md
```

This represents the intended organizational structure, not a requirement to create every directory immediately.

Only directories and files required by implemented functionality should be created.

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
- `public/`: Static assets.

Feature-specific components and logic should remain within their corresponding feature when they are not genuinely reusable.

Avoid turning `components/` or `lib/` into generic containers for unrelated functionality.

The web application must not contain Research Engine execution or direct provider implementations.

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

Public API operations are exposed as Edge Functions under `/functions/v1/`. The spec-project document lists these conceptual routes: `research-create`, `research-status`, `research-results`, `research-save`, `research-library`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, `opportunity-audit`, `generate-specification`, `export-kiro-spec`, `cache-stats`, and `cache-invalidate`. Names may change during implementation, and related routes may share one function. The spec that owns each route is listed in `spec-roadmap.md`. Cache administration endpoints are server-side only. Every endpoint must validate permissions, usage limits, and record ownership.

### supabase/functions/research/

Contains the research entry point and orchestration capabilities.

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

Product vision, architectural guidelines, and implementation specifications should remain in their respective Kiro directories rather than being duplicated in `doc/`.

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