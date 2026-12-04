# Problem Hunter — Specification Roadmap

The project will be developed through seven focused specifications. Each Spec represents a major product capability with clearly defined responsibilities and boundaries.

## 01\. Foundation

**Purpose:** Establish the project's technical foundation and development environment.

**Covers:**

- Monorepo initialization using pnpm workspaces.
- Next.js application setup.
- Supabase project structure and configuration.
- PostgreSQL database initialization and migrations.
- Shared contracts package.
- TypeScript configuration and development tools.
- Environment variables and secrets management.
- Repository documentation and contributor guidelines.

**Expected outcome:** A functional, well-organized monorepo ready for feature development.

## 02\. Research Core

**Purpose:** Build the framework-independent business foundation responsible for managing research sessions and coordinating research operations.

**Covers:**

- Research domain entities and business rules.
- Research session lifecycle and state management.
- Research configuration and validation.
- Application use cases.
- Research Engine boundaries.
- Application interfaces and contracts.
- Independent domain and application testing.

**Expected outcome:** A reliable Research Core capable of managing research sessions independently of external providers and infrastructure implementations.

## 03\. Provider Integration

**Purpose:** Establish provider-independent interfaces and integrate external AI and research services.

**Covers:**

- LLM Provider interface.
- Gemini adapter.
- Search Provider interface.
- Tavily adapter.
- Extraction Provider interface and Tavily extraction.
- Source-type-restricted Tavily search covering communities, Hacker News, GitHub Issues, and review sites.
- The World Bank Open Data adapter, the only keyless public-data adapter.
- Provider response normalization.
- Centralized provider configuration.
- Error handling, timeouts, and rate limits.

**Expected outcome:** A provider integration layer that allows the application and agents to use Gemini, Tavily, and the World Bank adapter without depending on their implementation details.

## 04\. Research Pipeline

**Purpose:** Build the execution infrastructure responsible for processing research workflows reliably and efficiently.

**Covers:**

- Research job management.
- Supabase Queues integration.
- Sequential stage-based processing.
- Research orchestration.
- Cache Provider interface and `SupabaseCacheProvider`, Cache Manager, TTL by category, invalidation, and basic cache metrics.
- Search Cache.
- Extraction Cache.
- AI Analysis Cache.
- Request deduplication.
- Concurrency control.
- Retry policies and failure recovery.
- Shared Research Pool infrastructure.
- Research progress publication through Supabase Realtime, including how anonymous visitors receive it.
- Edge Function routes `research-create`, `research-status`, the stage worker, and the server-side cache routes `cache-stats` and `cache-invalidate`.

**Expected outcome:** A reliable Research Pipeline capable of executing research workflows through controlled, recoverable jobs while minimizing unnecessary external API consumption.

## 05\. Evidence and Opportunities

**Purpose:** Implement the intelligence layer that transforms collected information into evidence-backed problems, market insights, and business opportunities.

**Covers:**

- Pain Hunter.
- Market Hunter.
- Opportunity Architect.
- Evidence Auditor.
- Evidence Registry.
- Claims System.
- Source traceability.
- Problem identification and classification.
- Competitor analysis.
- Market Gap identification.
- Opportunity generation and evaluation.
- Evidence auditing and confidence assessment.
- Edge Function routes `research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, and `opportunity-audit`.

**Expected outcome:** A complete intelligence system connecting real problems, supporting evidence, existing solutions, market gaps, and potential business opportunities.

## 06\. Application

**Purpose:** Build the user-facing experience that makes Problem Hunter's research capabilities accessible and actionable.

**Covers:**

- Design system and theming: a light and a dark theme, design tokens, typography, motion, and a navigation bar, inspired by kerny.io, with reduced-motion support and accessible contrast in both themes.
- Landing Page (home): visual explanation of the product and the problems it solves.
- Research Configuration ("Discover a Problem": region, audience, languages, optional industry; the default scope and the sources are chosen by the system, never by the user).
- Research Progress Dashboard (visual agent progress experience covering all eight research stages). Registered users receive Supabase Realtime updates; anonymous visitors poll `research-status` every 2 to 3 seconds.
- Research Results Dashboard.
- Pain Point Explorer.
- Market Intelligence Explorer.
- Business Opportunity Explorer.
- Evidence Explorer.
- Opportunity Details: opportunity cards with "See more", full opportunity view, persona for target customers, labeled illustrative product preview rendered as a mockup, and always-visible sources.
- Product Specification Generator.
- Save and build actions: save (register or download the opportunity file) and "Create with Kiro" (ZIP download).
- Kiro Spec Export: export an opportunity as `.kiro/specs/<slug>/` (requirements.md, design.md, tasks.md) with evidence references preserved.
- Export functionality (visitors and registered users). This spec owns the export usage limits; Spec 07 verifies them.
- Edge Function routes `research-save`, `research-library`, `generate-specification`, and `export-kiro-spec`.
- Optional authentication experience.
- Personal Research Library (reads the `research-library` route).

**Expected outcome:** A polished, intuitive application through which visitors and registered users can conduct research, explore results, inspect evidence, and generate product specifications.

## 07\. Security and Hardening

**Purpose:** Consolidate security, reliability, and operational safeguards across the entire platform.

**Covers:**

- Row Level Security (RLS).
- Authentication and authorization.
- Anonymous session protection.
- Secure session ownership.
- SSRF protection.
- Prompt injection protection.
- Input validation and sanitization.
- API rate limiting and usage quotas.
- Provider credential protection.
- Job execution security.
- Concurrency and idempotency verification.
- Security testing.
- Reliability testing.
- Error handling and recovery verification.

**Expected outcome:** A thoroughly tested and hardened platform with appropriate protections for users, research data, external integrations, and background processing.

## Execution Order

| Order | Specification | Main Focus |
| --- | --- | --- |
| 01 | Foundation | Technical infrastructure |
| 02 | Research Core | Business logic |
| 03 | Provider Integration | External services |
| 04 | Research Pipeline | Workflow execution |
| 05 | Evidence and Opportunities | Research intelligence |
| 06 | Application | User experience |
| 07 | Security and Hardening | Security and reliability |

## Important Architectural Principle

Security, testing, validation, and reliability are not postponed until Spec 07. They must be incorporated into every specification from the beginning.

Spec 07 provides the final cross-platform hardening and verification.

The goal is to keep each Spec focused, independently understandable, and small enough for Kiro to implement without introducing unnecessary complexity.