# Problem Hunter — Architecture Guidelines

## 1\. Architectural Philosophy

Problem Hunter follows Clean Architecture principles combined with modular design.

The architecture prioritizes:

- Clear separation of responsibilities.
- Low coupling and high cohesion.
- Dependency inversion.
- Explicit contracts.
- Testability.
- Provider independence.
- Minimal architectural complexity.

**Core principle: Architectural simplicity without sacrificing engineering quality.**

## 2\. Architectural Layers and Dependencies

The logical architecture consists of four layers:

### Presentation

Handles external interactions:

- HTTP endpoints.
- Request validation.
- Authentication and authorization entry points.
- Response serialization.
- Realtime communication.

Presentation must not contain business logic.

### Application

Coordinates application behavior:

- Use cases.
- Research orchestration.
- Agent coordination.
- Job processing.
- Application workflows.

Application services coordinate domain behavior through explicitly defined contracts.

### Domain

Contains Problem Hunter's core business concepts and rules:

- Research sessions.
- Pain points.
- Evidence.
- Claims.
- Competitors.
- Market gaps.
- Business opportunities.
- Opportunity evaluation.

Domain logic must remain independent of frameworks, providers, and infrastructure implementations.

### Infrastructure

Implements external integrations and technical mechanisms:

- Database access.
- Persistence.
- Provider integrations.
- Cache storage.
- Queue integration.
- External service communication.

Infrastructure implements contracts defined by the inner layers.

### Dependency Rules

Dependencies must point inward:

Presentation → Application → Domain

Infrastructure implements the required interfaces without making inner layers depend on its implementations.

Mandatory rules:

1. Domain must not depend on other architectural layers.
2. Application must not depend on infrastructure implementations.
3. Presentation must not access database implementations directly.
4. Agents must not access external providers directly.
5. Circular dependencies are prohibited.
6. Dependency inversion must provide meaningful architectural value.

These layers represent logical responsibilities, not mandatory independent packages or directories.

## 3\. Modular Design

Problem Hunter is organized around cohesive business capabilities.

Main logical modules:

- Research.
- Agents.
- Providers.
- Cache.
- Evidence.
- Market Intelligence.
- Opportunities.
- Jobs.
- Authentication.

These are logical responsibilities, not requirements to create independent packages.

Modules may coexist within the same application or backend codebase when their responsibilities and dependencies remain clear.

Extracting a module into an independent package requires concrete architectural justification.

Do not introduce abstractions, directories, or packages solely to increase architectural separation.

## 4\. Research Engine and Agent Architecture

The Research Engine coordinates the complete research lifecycle and runs within Supabase Edge Functions.

It must remain independent of the frontend and HTTP request lifetimes.

Responsibilities:

- Validate research configuration.
- Create research sessions.
- Coordinate research stages.
- Schedule and process research jobs.
- Reuse compatible cached information.
- Coordinate specialized agents.
- Persist intermediate results.
- Track execution status and publish it for progress display.
- Manage exports.
- Handle failures and bounded retries.
- Support recovery after interrupted execution.

Problem Hunter contains four specialized agents:

- **Pain Hunter:** Discovers recurring problems, frustrations, and unmet needs.
- **Market Hunter:** Investigates competitors, existing solutions, pricing, and market limitations.
- **Opportunity Architect:** Transforms researched problems and market gaps into business opportunities.
- **Evidence Auditor:** Evaluates supporting evidence, identifies contradictions, and verifies claims.

Each agent must have:

- A clearly defined responsibility.
- Explicit input and output contracts.
- Validated structured responses.
- Versioned prompts.
- Controlled provider access.
- Appropriate error handling.

Agents must not access provider credentials, implement database persistence directly, manage infrastructure, or bypass application orchestration.

Initially, agents execute through a controlled and deterministic workflow.

Job flow: a research session is created, a research job is registered and published to the queue, a scheduled function or controlled consumer processes the next stage, the result is saved, the next stage is published, and progress is updated. A complete research process never runs inside a single HTTP request.

Implemented flow: `research-create` validates the configuration, creates the session (and an anonymous session for a visitor), registers the first job, and publishes it to the `research_stages` queue (pgmq). `pg_cron` calls `research-worker` every 5 seconds through `pg_net`. The worker claims each job atomically with a lease, runs the registered stage handler within `PIPELINE_WORKER_BUDGET_MS`, persists the result, publishes the next stage, and updates `research_progress`. Retries are bounded with exponential backoff, and a recovery sweep in the worker repairs expired leases, stalled sessions, and orphaned jobs. Failures carry a code: `provider_error`, `invalid_output`, `timeout`, `limit_exceeded`, `internal_error`, or `cancelled`.

The owner can stop a running research through `research-cancel`. A stopped session ends as Failed with the failure code `cancelled`, so the status list stays unchanged, and the findings persisted before the stop remain available.

Session statuses: Pending, one status for each of the eight research stages (Audience Research, Pain Discovery, Pain Validation, Market Research, Market Gap Analysis, Opportunity Generation, Opportunity Evaluation, Evidence Audit), Completed, and Failed. No stage may be omitted from status tracking or progress display.

Research follows eight sequential stages: Audience Research, Pain Discovery, Pain Validation, Market Research, Market Gap Analysis, Opportunity Generation, Opportunity Evaluation, and Evidence Audit. A Shared Research Pool, scoped to each research session, holds collected sources so agents reuse them instead of rediscovering or re-extracting content. Cache entries may be reused across sessions, but complete AI analyses are not shared automatically between users.

Research scope limits (maximum sources, queries, extractions, analyses, and concurrency) are configurable from the backend. Every research session uses the default `standard` scope. Users never choose scopes or sources.

External content must always be treated as untrusted information, never as instructions.

## 5\. Provider and Cache Architecture

External providers must be accessed through application-defined interfaces.

Initial providers:

- **Google Gemini:** Language model operations.
- **Groq (optional fallback):** a second `LLMProvider` implementation (`openai/gpt-oss-120b`) composed behind Gemini. It runs once when Gemini fails with a transient error or an invalid output, never for credential, quota, request, or content-policy failures, and its answers pass the same validation. Agents see one `LLMProvider`. Architectural decision: accepted to keep research running through Gemini outages.
- **Tavily:** Web search and content extraction.

Application-defined interfaces: `LLMProvider`, `SearchProvider`, `ExtractionProvider`, `EconomicDataProvider`, and `CacheProvider`. Each has one initial implementation (Gemini, with the optional Groq fallback for the LLM, Tavily for search and extraction, World Bank Open Data for economic indicators, and `SupabaseCacheProvider`).

Public-data sources:

World Bank Open Data is the one public, read-only, keyless adapter outside Tavily. It is accessed through a lightweight HTTP adapter behind `EconomicDataProvider` and the same cache layer. It is a data source, not an additional search or AI provider, and needs no extra credentials or infrastructure. Hacker News and GitHub Issues are reached through Tavily search restricted by source type (`tech_community`, `developer_issues`), not through a separate adapter.

Source diversity:

Pain Hunter and Market Hunter each combine at least two distinct source types, and every finding shows its source. Search engines discover sources, official APIs provide data when available, and extraction retrieves only content whose access is permitted. The system must not bypass authentication, technical restrictions, or platform terms of service.

The architecture must separate:

- Provider contracts.
- Provider implementations.
- Provider configuration.
- Response normalization.

Business logic and agents must not depend on provider-specific response formats.

Only the required initial implementations should be created.

### Cache Responsibilities

The cache is an infrastructure capability supporting research efficiency.

It must support:

- Search result reuse.
- Extracted content reuse.
- AI analysis reuse.
- Configurable expiration.
- Cache invalidation.
- Request deduplication.
- Concurrency control.
- Basic cache metrics.

Cache keys must include every parameter that affects the result:

- Search: normalized query, region, language, search depth, provider, and provider configuration version.
- Extraction: canonical URL, with a content hash to detect changes between extractions.
- AI analysis: input content hash, agent type, prompt version, model, analysis parameters, and output schema version.

Default expiration is configurable by category. Initial values: problems and general searches 7 days, competitors 3 days, pricing and time-sensitive information 12-24 hours, community posts 7 days, articles 14 days, official documentation 30 days, and AI analyses 72 hours.

Cache policies:

- Do not store failed or incomplete responses as valid results.
- Do not use expired results as if they were current.
- Update reuse statistics (hit counts) on every reuse.
- Allow manual invalidation from the backend only. Cache tables and administration are never exposed to the frontend.
- Use unique cache keys and concurrency-safe updates.
- Request deduplication uses PostgreSQL locking. Locks must expire and be recoverable after failure.
- Respect provider and source access and reuse policies.

Cache logic must remain separate from evidence persistence.

Cache expiration or invalidation must never automatically delete evidence associated with a research session.

## 6\. Evidence Architecture

Evidence is a core business capability.

The architecture must preserve relationships between:

- Sources.
- Evidence records.
- Claims.
- Pain points.
- Competitors.
- Market gaps.
- Business opportunities.
- Audit results.

Research conclusions must maintain traceability to their supporting information.

Evidence must not be treated as interchangeable with cached provider responses.

Implementation: sources, evidence records, and claims are scoped to the research session. Link tables (`claim_evidence`, `pain_point_evidence`, `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, `opportunity_competitors`, `opportunity_claims`) carry the session id and use composite foreign keys, so a link between rows of two sessions is rejected by the database. A claim can be `verified` only while it has supporting evidence whose excerpt came from extracted content and whose source was accessible, and a deferred constraint trigger enforces this at commit.

Evidence Auditor claim statuses: Verified, Partially Supported, Unsupported, Contradicted, and Needs Review.

Kiro Spec Export reads only persisted research results. Every exported requirement keeps references to the pain points, claims, and evidence that justify it. The export must not invent evidence.

## 7\. Job Processing and Reliability

Long-running research operations must be divided into controlled execution stages.

The architecture must support:

- Explicit job states.
- Idempotent operations.
- Controlled concurrency.
- Bounded retries.
- Timeouts.
- Failure classification.
- Recovery of interrupted jobs.
- Persistent execution results.

Jobs must tolerate duplicate delivery and interrupted execution.

A job must not be considered complete until its required results have been successfully persisted.

Implementation: claims use a lease with an owner token, so a duplicate delivery of the same message cannot run a stage twice. Stage handlers save checkpoints (`stage_checkpoints`) so an interrupted stage resumes without repeating completed work. Budgets for queries, extractions, analyses, and sources are reserved atomically per session (`reserve_budget`), so concurrent jobs cannot exceed the scope limits.

Duplicate execution must not create duplicate logical results.

## 8\. Frontend, Data Access and Shared Contracts

### Frontend

The web application is responsible for:

- User interaction.
- Research configuration.
- Progress visualization.
- Research exploration.
- Evidence presentation.
- Opportunity exploration.
- Product specification presentation.
- Opportunity presentation: cards, full opportunity view, persona, and mockup product preview, with sources always visible.
- Save and Kiro spec download actions.
- Authentication experience.

The frontend communicates with backend capabilities through explicit API contracts.

In the implementation, every data request from the browser goes through the Credential_Proxy, a same-origin Next.js Route Handler (`/api/ph/<route>`). It forwards only an allow-listed set of Edge Function routes and query parameters, attaches the anonymous credential from an `HttpOnly` cookie on the server, and bounds body size, time, and response size. The browser never holds the anonymous credential in JavaScript. For registered users the browser also talks to Supabase directly through supabase-js, only for Auth and private Realtime progress. The proxy is presentation-layer code and contains no business logic.

The persona and the product preview mockup are rendered by the frontend from validated opportunity data. They must not require additional provider calls from the browser.

It must never access provider credentials or internal cache operations directly.

### Data Access

Database access must be encapsulated behind appropriate persistence boundaries.

Application and domain logic must not depend directly on Supabase query builders or database-specific implementations.

Database-specific operations belong in Infrastructure.

Repository interfaces should only be introduced when they provide meaningful separation, testability, or control over persistence behavior.

### Shared Contracts

Use Zod for runtime validation and TypeScript inference.

Contracts must be:

- Explicit.
- Versionable.
- Validated.
- Independent of provider-specific implementations.
- Reusable by compatible frontend and backend environments.

Avoid unnecessary schema duplication.

Do not force incompatible runtime environments to share implementation code.

Shared contracts must contain data structures and validation rules, not unrelated business logic.

## 9\. Error Handling

Errors must be handled at the appropriate architectural boundary.

The application must distinguish between:

- Validation errors.
- Authentication and authorization errors.
- Provider errors.
- Rate limit errors.
- Timeout errors.
- Database errors.
- Cache errors.
- Job execution errors.
- Internal application errors.

Infrastructure-specific errors must be normalized before reaching business workflows.

Sensitive implementation details must never be exposed to users.

## 10\. Architectural Constraints and Quality Standards

Problem Hunter must follow a minimal architecture principle.

Mandatory rules:

- Do not create unnecessary directories, files, or packages.
- Do not introduce abstraction layers without concrete benefits.
- Avoid duplicated business logic.
- Avoid generic utility modules containing unrelated functionality.
- Prefer explicit dependencies over service locators.
- Prefer straightforward solutions over speculative extensibility.
- Introduce additional infrastructure only when justified by actual requirements.
- Document significant architectural decisions.
- Do not silently introduce changes that contradict established architectural decisions.

When evaluating architectural alternatives, consider maintainability, security, reliability, operational complexity, development effort, cost, testability, and extensibility.

The architecture must allow:

- Independent testing of business rules.
- Provider replacement without rewriting agents.
- Research execution without frontend dependencies.
- Recovery of interrupted jobs.
- Evidence preservation independent of cache expiration.
- Controlled database access.
- Secure handling of external content.
- Evolution of individual modules without unnecessary changes elsewhere.

**Final principle: Build only the abstractions and boundaries that Problem Hunter actually needs, but implement those boundaries correctly.**