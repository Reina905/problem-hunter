# Problem Hunter — Technology Stack

## 1\. Technology Philosophy

Problem Hunter uses a modern TypeScript-based technology stack focused on:

- Maintainability.
- Reliability.
- Security.
- Development efficiency.
- Managed infrastructure.
- Low operational complexity.
- Open-source reproducibility.

Prefer established technologies and managed services over unnecessary custom infrastructure.

Do not introduce additional technologies without a concrete technical justification.

## 2\. Core Technology Stack

| Technology | Responsibility |
| --- | --- |
| TypeScript 6 | Primary programming language, strict mode. |
| Next.js 16 | Web application framework (App Router). |
| React 19 | User interface. |
| lucide-react | The single icon source. No other UI, CSS, or animation library is used. |
| pnpm 10 | Package manager and monorepo workspaces. |
| Supabase | Managed backend platform. |
| PostgreSQL | Primary relational database and persistent cache storage. |
| Supabase Edge Functions | Backend entry points and controlled execution units. |
| Deno | Runtime environment for Supabase Edge Functions. |
| Supabase Queues (pgmq), `pg_cron`, `pg_net`, Vault | Asynchronous job management, the 5-second worker schedule, and secret storage for the schedule. |
| Supabase Realtime | Research progress updates. |
| Supabase Auth | Optional user authentication. |
| Supabase Storage | Not used in this release. Exports are generated on demand and delivered as downloads. |
| Zod 4 | Runtime validation and shared contracts. |
| Tavily | Web search and content extraction. |
| Public data APIs | World Bank Open Data, read through a lightweight HTTP adapter. Hacker News and GitHub Issues are reached through Tavily search restricted by source type, not through a separate adapter. |
| Google Gemini | AI-powered research and analysis. |
| Vercel | Web application deployment. |
| Vitest, Deno test, Playwright, fast-check | Unit, contract, database, end-to-end, and property tests. |
| ESLint, Prettier, GitHub Actions | Linting, formatting, and the CI quality gate. |

## 3\. Frontend

### Next.js

Next.js is responsible for the web application.

It will provide:

- Application routing.
- Server-side rendering when appropriate.
- Frontend rendering.
- Backend communication.
- User experience.
- Authentication interfaces.

Next.js must not duplicate the Research Engine or its orchestration responsibilities.

The only server code in the web app is the Credential_Proxy (`app/api/ph/[route]/route.ts`), a thin same-origin forwarder to the Edge Functions. It holds the anonymous credential in an `HttpOnly` cookie and contains no research logic. The browser uses supabase-js only for Auth and private Realtime. The web app reads exactly two environment variables, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and the data requests go through the proxy.

Research execution and external provider integrations belong to the Supabase backend.

### React

React will be used to implement reusable interface components and interactive experiences.

UI components must remain focused on presentation and user interaction.

The product requires a polished, visually distinctive interface (home page, progress experience, and opportunity presentation). The implementation uses hand-written CSS with design tokens (`app/tokens.css`, a light and a dark theme), inline SVG and CSS illustrations, `lucide-react` icons, and DM Sans committed locally and loaded through `next/font/local`. It adds no UI kit, CSS framework, animation library, or smooth-scroll library. Any later UI, animation, or styling library must be justified under the dependency rules in section 13.

### TypeScript

TypeScript is the primary language across the project.

Prefer strict typing and explicit contracts.

Avoid unnecessary use of `any`.

## 4\. Monorepo and Package Management

### pnpm

pnpm will manage dependencies and workspace packages.

The repository will use pnpm workspaces, configured through `pnpm-workspace.yaml`.

Workspace dependencies must be explicitly declared.

Shared packages should only be introduced when they represent genuinely reusable functionality or stable contracts.

Avoid unnecessary monorepo tooling.

Do not introduce Nx, Bazel, or other build orchestration systems without a demonstrated requirement.

Turborepo may be considered later if build orchestration and caching become necessary.

## 5\. Backend Infrastructure

### Supabase

Supabase provides the managed backend infrastructure.

It will be used for:

- PostgreSQL database.
- Authentication.
- Edge Functions.
- Queues.
- Realtime.
- Storage.

Avoid introducing additional backend platforms unless a concrete limitation requires them.

### PostgreSQL

PostgreSQL is the primary persistent storage system.

It will store:

- Users and anonymous sessions.
- Research sessions.
- Jobs.
- Sources.
- Evidence.
- Claims.
- Pain points.
- Competitors.
- Market gaps.
- Opportunities and opportunity scores.
- Audit results.
- Agent executions.
- Cache entries.

PostgreSQL will also provide persistent caching.

Do not introduce Redis for the initial architecture.

Database migrations must be version-controlled. Changes applied to the hosted project through the Supabase power must also exist as migration files in the repository.

### Supabase Edge Functions

Edge Functions will implement controlled backend operations using the Deno runtime.

They must:

- Validate incoming requests.
- Enforce authorization.
- Coordinate application use cases.
- Interact with external providers through defined adapters.
- Persist execution results.
- Process bounded units of work.

Avoid long-running or unlimited executions.

Dependencies used by Edge Functions must be compatible with Deno and the Supabase deployment environment.

### Supabase Queues

Supabase Queues (pgmq, queue `research_stages`) manage asynchronous research jobs. `pg_cron` calls the `research-worker` Edge Function every 5 seconds through `pg_net`, and the worker processes a bounded batch of stage messages per invocation. The schedule migration reads its two secrets (`project_url`, `pipeline_worker_secret`) from Vault by name.

Jobs must support:

- Controlled processing.
- Retry policies.
- Idempotency.
- Failure handling.
- Recovery.

### Supabase Realtime

Realtime communicates research status changes to registered owners through a private broadcast channel scoped to their own session, driving the research progress experience. Anonymous visitors hold no Supabase Auth identity, so they poll `research-status` every 2 to 3 seconds instead.

Avoid sending unnecessary or excessively frequent updates.

### Supabase Auth

Authentication will be optional for initial research.

Users must be able to start research without mandatory registration.

Authentication will be required for permanent personal research storage and account-specific features.

### Supabase Storage

Storage is not used in this release. Generated documents and exported files are produced on demand and delivered as downloads, so no object is stored.

Kiro Spec Export files are generated on demand and delivered as a downloadable ZIP, built by a small in-repository ZIP writer, without requiring permanent storage.

Do not store files in Storage when a simple database record or temporary download is sufficient.

## 6\. External AI and Research Providers

### Google Gemini

Gemini is the initial language model provider.

It will support:

- Problem identification.
- Market analysis.
- Opportunity generation.
- Evidence auditing.

Model selection must be configurable.

Prompts and output contracts must be versioned.

AI responses must undergo runtime validation before being accepted.

Provider credentials must remain server-side.

### Public Data APIs

World Bank Open Data is a public, read-only endpoint that needs no API key.

It is accessed through a lightweight HTTP adapter alongside Tavily, behind the provider abstraction and cache layer. It does not count as an additional search or AI provider and must not require extra credentials or infrastructure.

Respect the API's rate limits and terms, and cache and bound requests.

Hacker News and GitHub Issues are reached through Tavily, restricted to their domains by source type. They follow Tavily's rate limits and credit cost, not a separate low-rate-limit API.

### Tavily

Tavily is the initial search and extraction provider.

It will support:

- Web search.
- Source discovery.
- Content extraction.
- Research enrichment.

All requests must pass through the provider abstraction and cache layer.

Search and extraction must respect applicable provider policies and website access restrictions.

Provider credentials must remain server-side.

## 7\. Validation and Contracts

### Zod

Zod will validate:

- User inputs.
- Research configuration.
- API requests.
- AI outputs.
- Provider responses.
- Kiro Spec Export output.
- Shared data contracts.

TypeScript types should be inferred from schemas whenever practical.

Avoid maintaining duplicated runtime schemas and manually duplicated TypeScript types.

Shared contracts must remain compatible with their intended runtime environments.

Do not assume that dependencies compatible with Next.js are automatically compatible with Deno Edge Functions.

## 8\. Deployment

### Vercel

Vercel hosts the Next.js application. The Vercel project uses `apps/web` as its Root Directory, keeps "Include source files outside of the Root Directory" enabled so the workspace package `packages/contracts` resolves, and receives only the two `NEXT_PUBLIC_*` variables.

### Supabase

Supabase hosts the managed backend services. Migrations are applied with `supabase db push`, functions with `supabase functions deploy`, and secrets with `supabase secrets set`. `doc/deployment.md` is the runbook.

Frontend and backend deployments must be independently manageable.

Environment-specific configurations must be documented.

## 9\. Development and Quality Tools

The project will use appropriate tools for:

- Linting.
- Formatting.
- Type checking.
- Unit testing.
- Integration testing.
- Database testing.
- Security verification.

The selected tools are ESLint with typescript-eslint, Prettier, TypeScript, Vitest (Node tests), `deno test` and `deno check` (Edge Functions), Playwright (end-to-end), and fast-check (only the two property-test areas in `testing.md`). GitHub Actions runs the full gate.

Prefer a small and consistent toolchain over multiple tools with overlapping responsibilities.

Development tools must be compatible with their respective execution environments.

## 10\. Technology Restrictions

The initial architecture must not introduce:

- Redis.
- Independent Python services.
- Self-hosted SearXNG.
- Crawl4AI.
- Firecrawl.
- Jina Reader.
- VPS infrastructure.
- Permanent self-managed workers.
- Unnecessary microservices.
- Multiple AI providers. The one approved exception is Groq (`openai/gpt-oss-120b`) as an optional fallback behind `LLMProvider`: it runs only after Gemini fails with a transient error or an invalid output, and it is off unless `LLM_FALLBACK_API_KEY` is set.
- Multiple search providers (the World Bank Open Data adapter is the only permitted keyless public-data addition).

These restrictions may only change through an explicit architectural decision supported by a concrete requirement.

## 11\. Version and Dependency Management

- Use stable and compatible technology versions.
- Pin dependencies through the package manager lockfile.
- Avoid unnecessary dependency updates.
- Review new dependencies before introducing them.
- Prefer existing platform capabilities when they satisfy requirements.
- Document significant dependency choices.
- Verify compatibility between Next.js, React, TypeScript, Supabase tooling, and Deno environments.

Do not assume that every dependency available in the Next.js runtime is compatible with Supabase Edge Functions.

## 12\. Configuration and Secrets

Environment-specific configuration must remain outside source code.

Maintain an `.env.example` containing documented variable names and safe placeholders.

Provider and cache configuration is centralized and environment-driven, and every variable is validated at startup by a Zod schema in `packages/contracts`. A failure names the variable and never prints its value. The final names are in `.env.example`, grouped as: providers (`LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, optional `LLM_THINKING_LEVEL`, optional `LLM_FALLBACK_*` for the Groq fallback, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, timeouts and size caps), cache (`CACHE_ENABLED`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, the `CACHE_TTL_*` categories, and the `CACHE_LOCK_*` settings), research (`ALLOWED_ORIGINS`, `ANONYMOUS_SESSION_TTL_SECONDS`, `SCOPE_STANDARD_*`, active session caps), pipeline (`STAGE_*`, `PIPELINE_WORKER_BUDGET_MS`, `WORKER_BATCH_SIZE`, recovery and progress settings, `PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET`), evidence (`PAIN_POINTS_MAX` and related limits), and application (`EXPORT_LIMIT_*`, `EXPORT_MAX_BYTES`, `LIBRARY_PAGE_SIZE_MAX`). Provider keys and secrets are server-side only. `README.md` explains how to obtain each value and where to put it.

Local Edge Functions read the repository-root `.env` through `supabase functions serve --env-file .env`. Hosted Edge Functions read Supabase secrets. The web app reads `apps/web/.env.local` locally and Vercel environment variables when deployed. The platform injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` into Edge Functions, so they are never set by hand.

Never commit:

- API keys.
- Service role keys.
- Database passwords.
- Authentication secrets.
- Private provider credentials.

Secrets must be managed through appropriate local and deployment environment configuration.

External provider credentials must only be accessible to authorized backend execution environments.

## 13\. Technology Selection Principle

The technology stack must remain intentionally small.

Before introducing a new dependency, library, platform, or infrastructure service, evaluate:

1. Does an existing technology already solve the problem?
2. Is the new dependency necessary?
3. Does it introduce operational complexity?
4. Does it improve reliability or maintainability?
5. Does it create additional security concerns?
6. Is its long-term maintenance justified?

**Final principle: Use the smallest technology stack that reliably supports the complete Problem Hunter architecture.**