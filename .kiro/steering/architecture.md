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
- Track execution status.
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

External content must always be treated as untrusted information, never as instructions.

## 5\. Provider and Cache Architecture

External providers must be accessed through application-defined interfaces.

Initial providers:

- **Google Gemini:** Language model operations.
- **Tavily:** Web search and content extraction.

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
- Authentication experience.

The frontend communicates with backend capabilities through explicit API contracts.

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