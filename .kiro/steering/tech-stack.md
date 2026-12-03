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
| TypeScript | Primary programming language. |
| Next.js | Web application framework. |
| React | User interface. |
| pnpm | Package manager and monorepo workspaces. |
| Supabase | Managed backend platform. |
| PostgreSQL | Primary relational database and persistent cache storage. |
| Supabase Edge Functions | Backend entry points and controlled execution units. |
| Deno | Runtime environment for Supabase Edge Functions. |
| Supabase Queues | Asynchronous job management. |
| Supabase Realtime | Research progress updates. |
| Supabase Auth | Optional user authentication. |
| Supabase Storage | Documents and exported files. |
| Zod | Runtime validation and shared contracts. |
| Tavily | Web search and content extraction. |
| Public data APIs | World Bank Open Data, read through a lightweight HTTP adapter. Hacker News and GitHub Issues are reached through Tavily search restricted by source type, not through a separate adapter. |
| Google Gemini | AI-powered research and analysis. |
| Vercel | Web application deployment. |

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

Research execution and external provider integrations belong to the Supabase backend.

### React

React will be used to implement reusable interface components and interactive experiences.

UI components must remain focused on presentation and user interaction.

The product requires a polished, visually distinctive interface (home page, progress experience, and opportunity presentation). Any UI, animation, or styling library must be justified under the dependency rules in section 13 and chosen during the Application spec.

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

Supabase Queues will manage asynchronous research jobs.

Jobs must support:

- Controlled processing.
- Retry policies.
- Idempotency.
- Failure handling.
- Recovery.

### Supabase Realtime

Realtime will communicate relevant research status changes to the frontend, driving the research progress experience.

Avoid sending unnecessary or excessively frequent updates.

### Supabase Auth

Authentication will be optional for initial research.

Users must be able to start research without mandatory registration.

Authentication will be required for permanent personal research storage and account-specific features.

### Supabase Storage

Storage will be used for generated documents and exported files when persistent file storage is necessary.

Kiro Spec Export files are generated on demand and delivered as a downloadable ZIP without requiring permanent storage.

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

Vercel will host the Next.js application.

### Supabase

Supabase will host the managed backend services.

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

Specific tools and versions will be selected during Foundation implementation.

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
- Multiple AI providers.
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

Provider and cache configuration is centralized and environment-driven. Expected variables include `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, `CACHE_ENABLED`, `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`, `CACHE_REFRESH_ENABLED`, and `CACHE_MAX_ENTRIES`. Exact names are finalized during implementation. Provider keys are server-side only.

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