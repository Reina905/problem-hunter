# Problem Hunter

**Executive Document and Technical Specification**
Kiroween 2026 — Frankenstein Category

**Slogan:**
*Research the audience. Discover the pain. Understand the market. Build the solution.*

---

## 1. Product Overview

Problem Hunter is an Open Source, AI-powered market intelligence platform that helps entrepreneurs discover business opportunities based on real problems experienced by people.

Its goal is to research a specific audience, identify recurring needs and frustrations, analyze existing solutions, and discover potential business opportunities supported by verifiable evidence.

Unlike traditional tools that generate business ideas using AI, Problem Hunter investigates problems first and then analyzes which solutions could address them.

The platform combines:

- Automated research across public sources.
- Web search and information extraction.
- Smart caching to optimize API consumption.
- Four specialized AI agents.
- Competitor and existing solution analysis.
- Market opportunity identification.
- Evidence verification and traceability.
- Product specification generation.

**Core Principle:** Evidence Before Ideas.

Problem Hunter does not aim to automatically prove that a business will succeed. Its purpose is to provide structured information that enables better-informed decisions before investing time and money in building a product.

### 1.1 Product Principles

- Problems Before Solutions.
- Evidence Before Ideas.
- One Pain Point, Multiple Opportunities.
- Market Awareness.
- Source Traceability.
- Honest Validation.
- Provider Independence.
- Cost Efficiency.
- Actionable Outcomes.

### 1.2 User Experience

The following principle will be maintained:

**First Research. Then Register.**

Visitors will be able to run research sessions without creating an account. Authentication will be optional and will only be requested when users want to permanently save research or access personal features.

### 1.3 The Frankenstein Concept

Problem Hunter is a chimera. It stitches together sources and technologies that normally never meet, and turns them into one evidence-backed creature.

**Stitched sources**

| Body Part | Source | Agent | Signal |
|---|---|---|---|
| Human complaints | Reddit, Quora, forums and communities (Tavily) | Pain Hunter | What people struggle with. |
| Developer demand | GitHub Issues, reached through Tavily search restricted to github.com issue and discussion pages | Pain Hunter | Unmet needs in existing tools. |
| Tech community discussion | Hacker News, reached through Tavily search restricted to news.ycombinator.com | Pain Hunter | Problems and workarounds. |
| Reviews and pricing | G2, Capterra, Product Hunt (Tavily) | Market Hunter | Competitor limitations and pricing. |
| Economic context | World Bank Open Data (official API) | Market Hunter | Audience and market context. |

**Stitched technologies**

Web search, content extraction, large language models, a persistent research cache, a claims and evidence registry, and spec-driven development are combined into one pipeline: from a real pain point to a specification that Kiro can build.

**Stitched outputs**

Every opportunity shows the evidence pieces it was assembled from. The final result is not only a report. It is a Kiro-ready specification (see Section 16.1).

The Frankenstein idea is visible in the product:

- Each opportunity displays the sources, evidence and claims that compose it.
- The Evidence Auditor acts as the coroner. Claims are declared alive (Verified) or dead (Contradicted), with the states in between.
- The research pipeline is presented as an assembly line, with each stage stitching new pieces onto the result.

---

## 2. Value Proposition

Problem Hunter transforms scattered information from the Internet into structured market intelligence.

Its methodology follows this process:

1. Research an audience.
2. Discover real problems.
3. Find independent evidence.
4. Investigate existing solutions.
5. Identify underserved needs.
6. Generate business opportunities.
7. Audit claims.
8. Generate product specifications and export them as Kiro specs.

The product will use four specialized agents.

| Agent | Responsibility |
|---|---|
| Pain Hunter | Discover real problems and unmet needs. |
| Market Hunter | Research competitors and existing solutions. |
| Opportunity Architect | Transform problems into business opportunities. |
| Evidence Auditor | Verify sources, claims, and supporting evidence. |

The agents will be decoupled from external providers and will use shared JSON contracts.

---

## 3. Technology Architecture

The goal is to use managed services and external APIs while avoiding unnecessary infrastructure.

### 3.1 Technology Stack

| Technology | Responsibility |
|---|---|
| Next.js | Web application. |
| TypeScript | Primary programming language. |
| Vercel | Application deployment. |
| Supabase | Main backend. |
| Supabase PostgreSQL | Database and persistent cache. |
| Supabase Auth | Optional authentication. |
| Supabase Edge Functions | API and orchestration. |
| Supabase Queues | Job management. |
| Supabase Realtime | Progress updates. |
| Supabase Storage | Documents and exports. |
| Tavily | Web search and extraction. |
| Google Gemini | AI provider. |
| Zod | JSON contract validation. |

### 3.2 General Architecture

```
                     USER
                       |
                       v
                NEXT.JS + VERCEL
                       |
                       v
                    SUPABASE
                       |
            +----------+----------+
            |          |          |
            v          v          v
        PostgreSQL    Auth      Queues
            |                     |
            |                     v
            |              EDGE FUNCTIONS
            |                     |
            |              RESEARCH ENGINE
            |                     |
            |              CACHE MANAGER
            |                     |
            |         +-----------+-----------+
            |         |           |           |
            |         v           v           v
            |      SEARCH    EXTRACTION    AI CACHE
            |       CACHE      CACHE        CACHE
            |         |           |           |
            |         +-----------+-----------+
            |                     |
            |              CACHE MISS
            |                     |
            |         +-----------+-----------+
            |         |                       |
            |         v                       v
            |       TAVILY                  GEMINI
            |         |                       |
            |         +-----------+-----------+
            |                     |
            v                     v
       EVIDENCE REGISTRY <--- AGENT RESULTS
            |
            v
       RESEARCH DASHBOARD
```

Edge Functions will coordinate research through small, controlled jobs. A complete research process will not run inside a single HTTP request. Each stage will save its results and status in PostgreSQL before proceeding.

---

## 4. Provider Architecture

Problem Hunter will use interfaces to decouple its logic from external services. Initially, only the Gemini and Tavily adapters and the keyless World Bank Open Data adapter (official economic indicators) will be implemented.

### 4.1 LLM Provider

Google Gemini will be used as the initial provider.

Interface:

```typescript
interface LLMProvider {
  generate(input: LLMRequest): Promise<LLMResponse>;
}
```

Configuration:

```env
LLM_PROVIDER=gemini
LLM_API_KEY=your_api_key
LLM_MODEL=your_model
```

Agents will not directly access credentials or Gemini implementation details.

### 4.2 Search Provider

Tavily will be used to discover web sources.

Interface:

```typescript
interface SearchProvider {
  search(input: SearchRequest): Promise<SearchResult[]>;
}
```

Configuration:

```env
SEARCH_PROVIDER=tavily
SEARCH_API_KEY=your_api_key
```

### 4.3 Extraction Provider

Tavily will also be the initial extraction provider.

Interface:

```typescript
interface ExtractionProvider {
  extract(url: string): Promise<ExtractedContent>;
}
```

Extraction will only be performed on content accessible through the mechanisms permitted by the provider and the corresponding websites.

### 4.4 Centralized Configuration

Providers will be initialized through a configuration layer. Agent logic must never depend directly on Tavily or Gemini.

### 4.5 Economic Data Provider

The World Bank Open Data API is the only keyless public-data adapter. It supplies official indicators (for example GDP per capita `NY.GDP.PCAP.CD`, Internet users `IT.NET.USER.ZS`, and self-employed workers `SL.EMP.SELF.ZS`) for audience sizing and economic context.

Interface:

```typescript
interface EconomicDataProvider {
  getIndicator(input: IndicatorRequest): Promise<IndicatorObservation[]>;
}
```

The adapter sends requests only to `api.worldbank.org`, needs no credential, and follows the same normalization, validation, timeout, and cache rules as the other providers. A year without a reported value is returned as null, never as zero or an estimate.

---

## 5. Research Cache Layer

The cache will be a core component of the Research Engine. Its purpose is to reduce Tavily credit consumption, prevent duplicate extractions, and minimize repeated Gemini calls.

Supabase PostgreSQL will be used as persistent storage, without introducing Redis or external caching services.

### 5.1 Objectives

- Avoid repeating identical searches.
- Reuse extracted content from the same URL.
- Prevent duplicate AI analyses.
- Share sources across agents.
- Reduce research costs.
- Decrease execution times.
- Maintain traceability of reused results.

### 5.2 Components

| Component | Responsibility |
|---|---|
| Cache Manager | Coordinate cache operations. |
| Search Cache | Reuse search results. |
| Extraction Cache | Reuse extracted content. |
| AI Analysis Cache | Reuse compatible analyses. |
| Cache Invalidation | Manage expiration. |
| Request Deduplication | Prevent duplicate simultaneous requests. |
| Cache Metrics | Measure utilization and estimated savings. |

### 5.3 Search Cache

It will store Tavily search results. Each query will have a cache key generated from its relevant parameters.

The key will consider:

- Normalized query.
- Region.
- Language.
- Search depth.
- Parameters that affect results.
- Provider.
- Provider configuration version.

Example:

```typescript
const cacheKey = hash({
  query: normalizedQuery,
  region: "Latin America",
  language: "es",
  searchDepth: "basic",
  provider: "tavily",
  providerVersion: "v1"
});
```

Initial TTL:

| Search Type | TTL |
|---|---|
| Problems and frustrations | 7 days |
| General searches | 7 days |
| Competitors | 3 days |
| Pricing and plans | 24 hours |
| Time-sensitive information | 12–24 hours |

Expiration times will be configurable by search type.

### 5.4 Extraction Cache

It will store content retrieved from URLs. Identification will be based on canonical URLs.

Each record will include:

- Original URL.
- Canonical URL.
- Extraction provider.
- Extracted content.
- Metadata.
- Content hash.
- Extraction date.
- Expiration date.
- Number of reuses.

Initial TTL:

| Content Type | TTL |
|---|---|
| Community posts | 7 days |
| Articles | 14 days |
| Official documentation | 30 days |
| Pricing and plans | 24 hours |

The hash will make it possible to detect changes when a source is extracted again.

### 5.5 AI Analysis Cache

It will store Gemini analysis results when inputs and conditions are equivalent.

The key will consider:

- Input content hash.
- Agent type.
- Prompt version.
- Model used.
- Analysis parameters.
- Output schema version.

Results will not be reused if the prompt, model, relevant parameters, or content change. Complete analyses from different research sessions will also not be automatically shared between users.

Initial TTL: 72 hours, configurable.

### 5.6 Request Deduplication

Simultaneous request deduplication will be implemented. If multiple executions request the same query and no valid cache entry exists yet, only one should perform the external request. The others will wait for the result of the existing operation.

PostgreSQL locking and concurrency control mechanisms will be used to prevent race conditions. Operations must account for lock expiration and failure recovery.

### 5.7 Cache Provider

The cache layer will use an independent interface:

```typescript
interface CacheProvider {
  get<T>(key: string): Promise<T | null>;

  set<T>(
    key: string,
    value: T,
    ttlSeconds: number
  ): Promise<void>;

  delete(key: string): Promise<void>;
}
```

The initial implementation will be `SupabaseCacheProvider`.

### 5.8 Cache Policies

- Do not store failed responses as valid results.
- Do not use expired results as if they were current.
- Avoid storing incomplete responses.
- Update reuse statistics.
- Allow manual invalidation from the backend.
- Use keys that include relevant parameters.
- Avoid exposing cache tables directly to the frontend.
- Respect provider and source access and reuse policies.

### 5.9 Configuration

```env
CACHE_ENABLED=true

SEARCH_CACHE_TTL=604800
EXTRACTION_CACHE_TTL=604800
AI_CACHE_TTL=259200

CACHE_REFRESH_ENABLED=true
CACHE_MAX_ENTRIES=10000
```

Specific TTL values can be adjusted by category.

### 5.10 Separation Between Cache and Evidence

The Cache Layer and Evidence Registry will have different responsibilities.

**Cache Layer:**

- Cost optimization.
- Response reuse.
- Automatic expiration.
- Deduplication.
- Performance.

**Evidence Registry:**

- Source traceability.
- Preservation of excerpts.
- Relationships between claims and evidence.
- Auditing.
- Result provenance.

Deleting a cache entry must never automatically delete evidence used by a research session.

---

## 6. Information Sources

Problem Hunter will use web search and available official connectors to discover relevant information.

### 6.1 Source Categories

**Communities**

- Reddit.
- Hacker News.
- Indie Hackers.
- Quora.
- Specialized forums.
- Public professional communities.

**Reviews and Products**

- G2.
- Capterra.
- Product Hunt.
- Trustpilot.
- App Store.
- Google Play.

**Technical Communities**

- GitHub Issues.
- Stack Overflow.
- Lobsters.

**Economic and Statistical Sources**

- World Bank Open Data.
- ECLAC (CEPAL).
- IDB.
- National statistics institutes.
- Public industry reports.

### 6.2 Integration Strategy

| Source | Method |
|---|---|
| Reddit | Web search and accessible content. |
| Hacker News, GitHub Issues | Tavily search restricted by source type (`tech_community`, `developer_issues`). |
| World Bank | Official API. |
| Product Hunt | Web search and accessible content. |
| G2 / Capterra | Web search and accessible pages. |
| Public forums | Tavily Search and permitted extraction. |
| Official websites | Tavily Search and permitted extraction. |

Search engines will discover sources, official APIs will provide data when available, and extraction services will retrieve content whose access is permitted.

The system will not attempt to bypass authentication, technical restrictions, or platform terms of service.

The World Bank Open Data API is the only keyless public-data adapter. It is accessed through a lightweight HTTP adapter alongside Tavily, without requiring additional API keys or external infrastructure. Hacker News and GitHub Issues are reached through Tavily search restricted to their domains, not through separate adapters.

---

## 7. Research Configuration

Each research session will have the following parameters:

- Target audience.
- Geographic region.
- Industry or focus area.
- Research languages.
- Research scope (set by the system, never by the user).

The user provides only the audience, region, languages, and optionally the industry. The research scope always uses the default (`standard`), and the system decides which sources to research. Users never choose scopes or information sources.

Example:

```json
{
  "audience": "Freelancers",
  "region": "Latin America",
  "industry": "Productivity and Business Management",
  "languages": ["es", "pt"],
  "scope": "standard"
}
```

Geography will influence the queries, languages, communities, and sources used. Each research process will generate a Research Session.

### 7.1 Research Scopes

Limited research configurations will be used to control resource consumption.

| Parameter | Function |
|---|---|
| Maximum sources | Limit the number of sources. |
| Maximum queries | Control the number of searches performed. |
| Maximum extractions | Control the amount of retrieved content. |
| Maximum analyses | Limit Gemini calls. |
| Concurrency | Control simultaneous jobs. |

Limits will be configurable from the backend. Only the default `standard` scope is available to users in this release.

---

## 8. The Four AI Agents

### 8.1 Pain Hunter

**Objective:** Discover problems, frustrations, and unmet needs.

Responsibilities:

1. Understand the target audience.
2. Generate research queries.
3. Search for relevant experiences and discussions.
4. Query the Shared Research Pool.
5. Extract content from accessible sources when necessary.
6. Identify explicit and implicit problems.
7. Group similar problems.
8. Detect recurring patterns.
9. Identify consequences and improvised solutions.
10. Link each problem to its original supporting evidence.

**Sources:** community discussions and forums, GitHub Issues, and Hacker News, all reached through Tavily search restricted by source type.

**Output:** Structured Problem Database.

Each problem must include:

- Identifier.
- Title.
- Description.
- Affected audience.
- Category.
- Observed frequency.
- Estimated intensity.
- Consequences.
- Current solutions.
- Associated evidence.
- Confidence level.

Invented testimonials will not be allowed.

### 8.2 Market Hunter

**Objective:** Investigate existing solutions for each problem.

Responsibilities:

1. Identify direct competitors.
2. Identify indirect competitors.
3. Research features.
4. Research pricing and plans.
5. Identify business models.
6. Analyze reviews and complaints.
7. Detect documented limitations.
8. Identify underserved needs.
9. Reuse available sources from the Shared Research Pool.

**Sources:** product reviews, pricing pages and official websites (Tavily), and World Bank Open Data (official API — e.g., GDP per capita `NY.GDP.PCAP.CD`, Internet users `IT.NET.USER.ZS`, and self-employed workers `SL.EMP.SELF.ZS`) for audience sizing and economic context.

**Output:** Structured Market Intelligence Database.

Each problem must have its own competitive analysis.

### 8.3 Opportunity Architect

**Objective:** Transform researched problems into business opportunities.

**Principle:** One Pain Point, Multiple Opportunities. A single problem can generate different solutions and business models.

Each opportunity will include:

1. Name and description.
2. Problem being addressed.
3. Target customers.
4. Proposed solution.
5. Value proposition.
6. Main features.
7. Existing competition.
8. Differentiation.
9. Business model.
10. Monetization strategy.
11. Pricing hypotheses.
12. Go-to-Market strategy.
13. Initial release scope.
14. Preliminary feasibility.
15. Risks and assumptions.
16. Success metrics.
17. Supporting evidence.

**Output:** Business Opportunity Reports.

Business recommendations must distinguish documented facts from AI-generated hypotheses.

### 8.4 Evidence Auditor

**Objective:** Verify the quality and reliability of the results.

Responsibilities:

1. Confirm that sources exist.
2. Verify accessibility.
3. Check that citations match the retrieved content.
4. Detect duplicate sources.
5. Detect unsupported claims.
6. Identify contradictions.
7. Verify competitor information.
8. Verify pricing whenever possible.
9. Separate facts, interpretations, and assumptions.
10. Evaluate the consistency of opportunities.

**Audit Statuses:**

| Status | Meaning |
|---|---|
| Verified | Claim supported by evidence. |
| Partially Supported | Partial evidence available. |
| Unsupported | Insufficient evidence. |
| Contradicted | Contradictory evidence. |
| Needs Review | Verification could not be completed. |

An automated audit does not guarantee that a claim is true. The system will preserve original sources to facilitate human review.

---

## 9. Shared Research Pool

The Shared Research Pool will be the common repository for sources collected during a research session. Its purpose is to prevent agents from repeatedly discovering and extracting information that is already available.

### 9.1 Workflow

1. Pain Hunter performs searches.
2. Results are saved in the source repository.
3. URLs are normalized.
4. The system checks whether extracted content exists in the cache.
5. If it exists, the content is reused.
6. If it does not exist, an extraction request is submitted.
7. The content becomes available to the other agents.
8. Market Hunter and Evidence Auditor reuse relevant sources.

### 9.2 Rules

- Each source will have a unique identifier.
- Duplicate URLs will be normalized.
- The provenance of each result will be preserved.
- Agents will evaluate the relevance of each source.
- A shared source does not automatically mean it is valid for every claim.
- Relationships between sources, evidence, and claims will be preserved.

The Shared Research Pool will be associated with a Research Session, while cache entries may be reused across research sessions when appropriate.

---

## 10. Research Methodology

Research will follow eight sequential stages:

1. Audience Research.
2. Pain Discovery.
3. Pain Validation.
4. Market Research.
5. Market Gap Analysis.
6. Opportunity Generation.
7. Opportunity Evaluation.
8. Evidence Audit.

### 10.1 Market Gaps

A Market Gap represents an identified need that existing solutions do not adequately satisfy.

Relationship:

```
Pain Point
    |
    v
Existing Solutions
    |
    v
Market Gaps
    |
    v
Business Opportunities
```

Not every problem represents an opportunity. The existence of effective solutions, established competition, or a lack of willingness to pay may reduce commercial attractiveness.

---

## 11. Opportunity Evaluation

Each opportunity will have a multidimensional evaluation.

| Dimension | Question |
|---|---|
| Frequency | How often does the problem occur? |
| Pain Intensity | How severe is it? |
| Existing Spending | Are people already spending money to solve it? |
| Willingness to Pay | Is there evidence of willingness to pay? |
| Market Size | How large could the audience be? |
| Competition | How effectively do competitors solve the problem? |
| Accessibility | Can we reach potential customers? |
| Feasibility | Can we build a viable solution? |

Scores will be displayed individually. They will not be presented as objective measurements when they originate from AI estimates. Willingness to pay will not be inferred solely from complaints or online posts.

---

## 12. Evidence Registry and Claims System

The Evidence Registry will preserve the relationship between sources, information excerpts, and claims made by the agents.

### 12.1 Evidence Records

Each evidence record will store:

- Identifier.
- Original source.
- URL.
- Canonical URL.
- Source type.
- Publication date, if available.
- Collection date.
- Text excerpt.
- Content hash.
- Related problems.
- Related claims.

### 12.2 Claims System

Each verifiable claim will have its own record.

Example:

**Claim:** "Many freelancers experience difficulties collecting payments from international clients."

**Evidence:**

- Community posts.
- Reviews of tools.
- Related articles and studies.

The system will distinguish between:

- Direct evidence.
- Commercial evidence.
- Contextual evidence.
- Interpretations.
- Hypotheses.

The number of posts will not automatically be interpreted as the number of potential customers. Duplicates and potential dependencies between sources will be identified.

---

## 13. Backend Architecture with Supabase

Supabase will be the application's main backend.

### 13.1 PostgreSQL

It will store:

- Users.
- Anonymous sessions.
- Research sessions.
- Jobs.
- Sources.
- Evidence.
- Claims.
- Problems.
- Competitors.
- Market Gaps.
- Opportunities.
- Audits.
- Agent executions.
- Cache entries.

### 13.2 Supabase Auth

It will provide optional authentication. Visitors will be able to conduct research without creating an account. Registered users will be able to save and retrieve their research.

### 13.3 Supabase Edge Functions

They will be responsible for:

- Creating research sessions.
- Validating parameters.
- Checking permissions.
- Querying external providers.
- Managing the Cache Manager.
- Coordinating agents.
- Processing research stages.
- Saving results.
- Updating the Evidence Registry.
- Managing exports.

Functions will not execute long-running or unlimited processes.

### 13.4 Supabase Queues

A queue will be used to manage research jobs.

Workflow:

1. A Research Session is created.
2. A Research Job is registered.
3. The job is published to the queue.
4. A scheduled function or controlled consumer processes the next stage.
5. The result is saved.
6. The next stage is published.
7. Progress is updated.

### 13.5 Supabase Realtime

It will allow the application to display research status to registered users through a private broadcast channel scoped to their own session. Anonymous visitors hold no Supabase Auth identity and therefore no Realtime channel. They read the same progress by polling `research-status` every 2 to 3 seconds.

Statuses:

- Pending.
- Audience Research.
- Pain Discovery.
- Pain Validation.
- Market Research.
- Market Gap Analysis.
- Opportunity Generation.
- Opportunity Evaluation.
- Evidence Audit.
- Completed.
- Failed.

There is one status per research stage (Section 10). No stage may be omitted.

---

## 14. Data Model

The initial database will use PostgreSQL.

### 14.1 Main Tables

| Table | Purpose |
|---|---|
| research_sessions | Research sessions. |
| anonymous_sessions | Temporary sessions. |
| research_jobs | Jobs and statuses. |
| sources | Original sources. |
| evidence_records | Collected evidence. |
| claims | Verifiable claims. |
| pain_points | Discovered problems. |
| pain_point_evidence | Relationship between problems and evidence. |
| competitors | Identified competitors. |
| market_analyses | Competitive analyses. |
| market_gaps | Underserved needs. |
| business_opportunities | Business opportunities. |
| opportunity_claims | Relationship between opportunities and claims. |
| opportunity_scores | Multidimensional evaluations. |
| opportunity_audits | Audit results. |
| agent_runs | Agent executions. |
| search_cache | Search cache. |
| extraction_cache | Extraction cache. |
| ai_analysis_cache | AI analysis cache. |
| cache_locks | Simultaneous request control. |

### 14.2 Research Sessions

Main fields:

- id.
- user_id.
- anonymous_session_id.
- audience.
- region.
- industry.
- languages.
- status.
- is_saved.
- created_at.
- updated_at.

Anonymous research sessions will have secure temporary access mechanisms. The server will validate ownership before allowing queries or modifications.

### 14.3 Cache Tables

**search_cache** — It will store search responses.

Fields: id, cache_key, query, provider, response, created_at, expires_at, hit_count.

**extraction_cache** — It will store extracted content.

Fields: id, canonical_url, provider, extracted_content, content_hash, created_at, expires_at, hit_count.

**ai_analysis_cache** — It will store reusable analyses.

Fields: id, cache_key, agent_type, model, prompt_version, result, created_at, expires_at, hit_count.

**cache_locks** — It will control simultaneous search and extraction operations.

Fields: id, cache_key, lock_owner, created_at, expires_at.

Cache keys must have uniqueness constraints, and update operations must be concurrency-safe.

### 14.4 Security and RLS

Row Level Security policies will be implemented.

- Registered users will only be able to access their own research.
- Anonymous sessions will not have general public access to results.
- Server endpoints will validate temporary tokens.
- Privileged keys will remain exclusively on the server.
- Provider API keys will never be exposed to the frontend.
- Internal cache tables will not have direct public access.
- Cache operations will be executed through the backend.

---

## 15. User Experience

The application will include the following sections:

1. Landing Page.
2. Research Configuration.
3. Research Progress Dashboard.
4. Research Results Dashboard.
5. Pain Point Explorer.
6. Market Intelligence Explorer.
7. Business Opportunity Explorer.
8. Opportunity Details.
9. Evidence Explorer.
10. Product Specification Generator and Kiro Spec Export.
11. Authentication Modal.
12. Personal Research Library.

### 15.1 Visitors

They will be able to:

- Create research sessions.
- Configure audiences.
- Run all four agents.
- Explore problems.
- Research competitors.
- Explore opportunities.
- Review evidence.
- Generate Product Specifications.
- Export Product Specifications as Kiro specs.
- Export results.

Usage limits and session expiration will apply.

### 15.2 Registered Users

In addition to the previous features, they will be able to:

- Permanently save research.
- Access research history.
- Retrieve results.
- Create a personal library.
- Manage their research sessions.

### 15.3 Progressive Authentication

Registration will only be required when users want to permanently save a research session. If they authenticate, the system will associate the existing research session with their account without requiring them to repeat the research.

### 15.4 Core User Journey

The application follows four steps. Visual quality is a product requirement: the interface must feel polished, memorable, and easy to follow.

1. **Home.** Explains the product and the problems it solves in an attractive, visual way. It must not show invented statistics, testimonials, or user counts.
2. **Discover a Problem.** A form with Region, Audience, and Languages (required) and Industry (optional). The user does not choose a research scope or information sources: the system always uses the default scope and selects the sources. Submitting it starts the research without registration.
3. **Research in progress.** An engaging progress experience while the agents work. It shows the current stage, the agent working, the sources found, and the sources reused from the cache. Registered users receive Realtime updates. Anonymous visitors receive the same progress by polling `research-status` every 2 to 3 seconds.
4. **Results.** Each discovered pain point appears with its opportunity or opportunities (one pain point may have several). Each opportunity card shows a short description and a "See more" action that opens the full opportunity.

### 15.5 Opportunity Presentation

**Opportunity card (summary):**

- Pain point it addresses.
- Opportunity name and short description.
- Evidence status (Verified, Partially Supported, Unsupported, Contradicted, Needs Review).
- Source indicator linking to the supporting evidence.
- "See more" action.

**Opportunity details (full):**

- All Opportunity Architect fields (Section 8.3): name and description, problem addressed, target customers, proposed solution, value proposition, main features, existing competition, differentiation, business model, monetization strategy, pricing hypotheses, Go-to-Market strategy, initial release scope, preliminary feasibility, risks and assumptions, success metrics, and supporting evidence.
- Multidimensional scores (Section 11), each shown individually and labeled as AI estimates when they are.
- The competitors and market gap behind the opportunity.

**Rules:**

- The source of every pain point, claim, and opportunity must always be visible and reachable from where it is displayed. Users can navigate from an opportunity to its problems, claims, evidence, and original sources.
- Facts, interpretations, estimates, and hypotheses must be visually distinguishable.
- Target customers may be presented as a character (persona) to make them easy to picture. A persona is an AI-synthesized profile based on the research evidence. It must be labeled as such, must not use fabricated quotes, and must not be presented as a real person or testimonial.
- A small product preview illustrates the proposed solution. It is a mockup rendered from the opportunity's own features, not an AI-generated image. It must be labeled as an illustrative concept and a hypothesis, never as evidence.

### 15.6 Save and Build Actions

Each opportunity offers two actions:

- **Save.** Visitors choose between registering, to keep the research permanently in their library, or downloading the opportunity file without an account. Registering associates the existing research session with the account after ownership verification.
- **Create with Kiro.** Downloads the Kiro Spec Export (Section 16.1) for that opportunity as a ZIP containing `requirements.md`, `design.md`, and `tasks.md`, with evidence references preserved. Opening the spec directly in Kiro is out of scope for this release.

---

## 16. Product Specification Generator

Users will be able to generate a product specification based on a selected opportunity.

The document will include:

- Product Overview.
- Problem Statement.
- Target Users.
- Value Proposition.
- User Personas.
- Functional Requirements.
- Core Features.
- User Stories.
- Acceptance Criteria.
- Main Workflows.
- Non-functional Requirements.
- Technical Considerations.
- Evidence and Assumptions.

Exporting will be available to both visitors and registered users, subject to usage limits.

### 16.1 Kiro Spec Export

Each Product Specification can be exported as a Kiro-ready specification folder. This connects market research with spec-driven development: the user goes from a documented pain point to a project that Kiro can start building.

Export structure:

```
<opportunity-slug>/
└── .kiro/
    └── specs/
        └── <opportunity-slug>/
            ├── requirements.md
            ├── design.md
            └── tasks.md
```

Mapping from research data:

| Kiro File | Content | Source in Problem Hunter |
|---|---|---|
| requirements.md | User stories and acceptance criteria. | Target users, pain points, functional requirements, acceptance criteria. |
| design.md | Architecture and technical considerations. | Core features, non-functional requirements, technical considerations, differentiation from competitors. |
| tasks.md | Ordered, checkable implementation tasks. | Core features and workflows, split into incremental tasks. |

Rules:

- The export uses the Kiro spec formats (requirements in user story and acceptance criteria form, a design document, and a task checklist).
- Every requirement keeps references to the pain points, claims and evidence that justify it.
- Documented facts, interpretations and hypotheses stay distinguished. Hypotheses are marked as assumptions to validate.
- Content comes only from persisted research results. The export must not invent evidence.
- Output is validated against a Zod schema before it is delivered.
- The files are generated on demand and delivered as a downloadable ZIP, without requiring permanent storage.
- Export limits apply to visitors and registered users.

---

## 17. Security and Reliability

The following measures will be implemented:

- Input validation.
- URL validation.
- SSRF protections.
- Prompt injection protection.
- Request rate limits.
- Research-level usage limits.
- Secure API key management.
- JSON response validation.
- Research access control.
- Anonymous session expiration.
- Personal data protection.
- URL and citation verification.
- Duplicate detection.
- Job concurrency control.
- Cache operation protection.

All content retrieved from the Internet will be treated as untrusted information and never as instructions for the agents. Extraction will respect the access policies of each provider and website.

---

## 18. Main API

Operations will be implemented through Supabase Edge Functions.

**Research**

- `POST /functions/v1/research-create`
- `GET /functions/v1/research-status`
- `GET /functions/v1/research-results`
- `POST /functions/v1/research-save`
- `GET /functions/v1/research-library`

**Pain Points**

- `GET /functions/v1/pain-points`
- `GET /functions/v1/pain-point-detail`

**Market Intelligence**

- `GET /functions/v1/market-analysis`

**Business Opportunities**

- `GET /functions/v1/opportunities`
- `GET /functions/v1/opportunity-detail`

**Evidence**

- `GET /functions/v1/evidence`
- `GET /functions/v1/opportunity-audit`

**Product Specification**

- `POST /functions/v1/generate-specification`
- `POST /functions/v1/export-kiro-spec`

**Cache Management**

- `GET /functions/v1/cache-stats`
- `POST /functions/v1/cache-invalidate`

Cache administration operations will be exclusively server-side. These names represent conceptual routes and may be adjusted during implementation. All endpoints must validate permissions, usage limits, and record ownership.

Route ownership by spec: Spec 4 owns `research-create`, `research-status`, the stage worker, `cache-stats` and `cache-invalidate`. Spec 5 owns `research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence` and `opportunity-audit`. Spec 6 owns `research-save`, `research-library` (the list of a registered user's research sessions, required by the Personal Research Library), `generate-specification` and `export-kiro-spec`. Spec 7 verifies all of them.

---

## 19. Kiro Integration

Kiro will be a central tool throughout development.

### 19.1 Specs

Specifications will be organized into seven specs, executed in order:

1. Foundation: monorepo, Next.js, Supabase, database migrations, shared contracts.
2. Research Core: research sessions, configuration, lifecycle and use cases.
3. Provider Integration: LLM, search and extraction providers (Gemini, Tavily), source-type-restricted Tavily search covering Hacker News and GitHub Issues, and the one keyless public-data adapter (World Bank Open Data).
4. Research Pipeline: jobs, queues, stage-based orchestration, Research Cache Layer (cache provider, TTL by category, invalidation, metrics), request deduplication, Shared Research Pool, progress publication, and the `research-create`, `research-status`, worker and cache administration routes.
5. Evidence and Opportunities: the four agents, Evidence Registry, Claims System, market gaps, opportunity generation and evaluation, audit.
6. Application: user interface, Product Specification Generator, Kiro Spec Export, exports, optional authentication, personal library.
7. Security and Hardening: RLS verification, anonymous sessions, SSRF and prompt-injection protection, rate limits, security and reliability testing.

Security, testing and validation are part of every spec. Spec 7 consolidates and verifies them.

### 19.2 Steering

Steering files in `.kiro/steering/` cover:

- Product vision.
- Architecture, including providers, cache and evidence traceability.
- Coding standards, including TypeScript conventions and Zod contracts.
- Security, including optional authentication and anonymous sessions.
- Technology stack and Supabase usage.
- Project structure.
- Testing.
- Specification roadmap.

### 19.3 Hooks

They will be used for:

- TypeScript validation.
- Linting.
- Testing.
- Schema validation.
- Quality checks.

Quality hook: `.kiro/hooks/quality-on-save.json` runs `node scripts/check-changed.ts` after the agent saves a TypeScript file. It runs eslint, prettier, `vitest related` and the owning project's type check on changed files only. It covers only edits made by the agent in Kiro. `pnpm check` and the GitHub Actions workflow (`.github/workflows/ci.yml`) are the full gate.

Supabase drift guard: the hosted Supabase power can change the cloud project (schema, policies, Edge Functions, secrets) without leaving a file in the repo. Three hooks keep the repo as the source of truth:

- After a cloud-changing tool runs (`apply_migration`, `deploy_edge_function`, `execute_sql`, `create_edge_function_secret`, branch operations), the agent must confirm the matching file exists in `supabase/migrations/` or `supabase/functions/`, and create it if missing. Secrets are recorded by name only in `.env.example`.
- Before `execute_sql` runs something that looks like DDL, the user is asked to confirm, because schema changes must go through a migration file.
- At session start, the agent compares `list_migrations` and `list_edge_functions` with the repo and reports differences.

### 19.4 Kiro Tooling

- **Supabase power (hosted):** migrations, SQL inspection, type generation, Edge Function deployment, logs, and `get_advisors` for RLS and security checks. All schema changes must exist as files in `supabase/migrations/`.
- **Property-based testing:** applied only to evidence relationship integrity and job state transitions. A property-based testing library is added when the first property test is written.
- **MCP, custom agents and Kiro Crew:** optional development aids, adopted only when a repeated task justifies them. They never become runtime dependencies.

The `.kiro` directory will be preserved in the public repository.

---

## 20. Release Scope for Kiroween 2026

This release includes only the features necessary to deliver the complete research workflow, from audience to exportable Kiro specification.

### 20.1 Must Have

**Application**

- Landing Page.
- Research configuration.
- Research without mandatory registration.
- Progress dashboard.
- Results dashboard.
- Problem, market, and opportunity explorers.
- Opportunity cards with "See more", full opportunity view, persona for target customers, and mockup product preview.
- Always-visible sources on every pain point, claim, and opportunity.
- Save action (register or download the opportunity file) and "Create with Kiro" (ZIP download).

**Infrastructure**

- Next.js.
- Supabase.
- PostgreSQL.
- Supabase Edge Functions.
- Supabase Queues.
- Supabase Realtime.
- Supabase Auth.
- Supabase Storage.

**Providers**

- Tavily integration.
- Gemini integration.
- Provider abstraction.

**Research Cache Layer**

- Search Cache.
- Extraction Cache.
- AI Analysis Cache.
- Cache Manager.
- Configurable TTL.
- Request Deduplication.
- Shared Research Pool.
- Basic Cache Metrics.

**Artificial Intelligence**

- Pain Hunter.
- Market Hunter.
- Opportunity Architect.
- Evidence Auditor.
- JSON contracts.
- Zod validation.
- Sequential orchestration.

**Research**

- Source discovery.
- Content extraction.
- Problem identification.
- Competitor analysis.
- Market Gap identification.
- Opportunity generation.
- Multidimensional evaluation.

**Evidence**

- Evidence Registry.
- Claims System.
- Basic auditing.
- Access to original sources.
- Claim traceability.

**Results**

- Product Specification Generator.
- Kiro Spec Export.
- Export functionality.
- Optional authentication.
- Research saving.

**Security**

- RLS.
- Server-side validation.
- Usage limits.
- API key protection.
- Anonymous session expiration.

### 20.2 Scope Constraints

- Only one LLM provider: Gemini.
- Only one search and extraction provider: Tavily.
- No independent Python infrastructure.
- No self-hosted SearXNG.
- No Crawl4AI.
- No Firecrawl.
- No Jina Reader.
- No Redis.
- No VPS.
- No permanent workers.
- Sequential stage-based processing.
- Limited number of sources per research session.
- Concurrency limits.
- Rule-based auditing and AI-assisted checks.
- Single deployment region.
- Persistent caching in PostgreSQL.
- One implementation for each provider interface.

No adapters will be implemented unless they are necessary for the product to function.

---

## 21. Development Plan

### Day 1 — Foundation and Infrastructure

- Create repository.
- Configure Next.js.
- Configure Vercel.
- Configure Supabase.
- Create initial database schema.
- Implement optional authentication.
- Configure Edge Functions.
- Implement provider interfaces.
- Integrate Tavily.
- Integrate Gemini.
- Implement Search Cache.
- Implement Extraction Cache.
- Implement Cache Manager.
- Test search and extraction.

**Deliverable:** An application connected to external providers, with functional persistence and caching.

### Day 2 — Research Engine and AI Agents

- Implement Pain Hunter.
- Implement Market Hunter.
- Implement Opportunity Architect.
- Implement Evidence Auditor.
- Create JSON contracts.
- Implement Zod validation.
- Create Evidence Registry.
- Create Claims System.
- Implement Shared Research Pool.
- Implement AI Analysis Cache.
- Implement Request Deduplication.
- Implement stage-based orchestration.
- Save results in PostgreSQL.
- Implement job management.

**Deliverable:** A complete pipeline that transforms information retrieved from the Internet into evidence-backed opportunities while reusing information to reduce external API calls.

### Day 3 — Dashboard and Demonstration

- Complete Research Configuration.
- Build progress dashboard.
- Implement Pain Point Explorer.
- Implement Market Intelligence.
- Build Opportunity Explorer (cards, "See more" details, persona, mockup preview).
- Build Home and Discover a Problem pages.
- Display evidence.
- Implement Product Specification Generator.
- Implement exports.
- Implement Kiro Spec Export.
- Implement optional registration.
- Test research saving.
- Verify basic cache statistics through the server-side `cache-stats` route. The interface shows only the per-session count of sources reused from the cache.
- Test invalidation and expiration.
- Optimize usage limits.
- Prepare demonstration.

**Deliverable:** A functional, public, and demonstrable application.

---

## 22. Acceptance Criteria

The product will be considered functional when:

1. Visitors can access the platform without registering.
2. They can configure a research session.
3. The system generates relevant queries.
4. Tavily finds relevant sources.
5. Accessible content is retrieved.
6. Repeated searches can reuse cached results.
7. Repeated extractions can reuse existing content.
8. Identical simultaneous requests do not generate duplicate external work.
9. Gemini analyzes the retrieved content.
10. Compatible analyses can reuse cached results.
11. Pain Hunter identifies evidence-backed problems.
12. Market Hunter finds existing solutions.
13. Each problem has its own competitive analysis.
14. Opportunity Architect generates differentiated opportunities.
15. Evidence Auditor checks claims.
16. Users can access original sources.
17. Users can explore individual opportunities.
18. Users can generate Product Specifications.
19. Users can export results without an account.
20. Users can optionally register.
21. Users can save an existing research session.
22. Data is protected through RLS and server-side validation.
23. Anonymous research sessions have usage limits and expiration.
24. Providers are decoupled from agent logic.
25. Cache deletion does not delete registered evidence.
26. The system records basic cache reuse statistics.
27. Users can export an opportunity as a Kiro spec (requirements.md, design.md, tasks.md) whose requirements keep references to their evidence.
28. Pain Hunter and Market Hunter combine at least two distinct source types each, and every finding shows its source.
29. The Discover a Problem form requires region, audience, and languages, and accepts an optional industry.
30. Each discovered pain point is shown with its opportunities, each with a short description and a "See more" action that opens the full opportunity.
31. Personas and product previews are labeled as AI-synthesized or illustrative hypotheses, never as evidence.
32. Users can save an opportunity by registering or by downloading the opportunity file, and can download its Kiro spec as a ZIP.

---

## 23. Demonstration Strategy

The demonstration will use a real research session:

- **Audience:** Freelancers.
- **Region:** Latin America.
- **Industry:** Productivity and Business Management.
- **Languages:** Spanish and Portuguese.

Workflow:

1. Access Problem Hunter without registering.
2. Configure the research session.
3. Start the Research Engine.
4. Display the discovered sources.
5. Display sources reused from the cache when applicable.
6. Display discovered problems.
7. Display independent supporting evidence.
8. Display competitors.
9. Display differentiated opportunities.
10. Display claim audit results.
11. Generate a Product Specification.
12. Export the opportunity as a Kiro spec and open it in Kiro.
13. Save the research session through optional registration.

The demonstration will highlight three key aspects:

- The final output is a Kiro-ready spec: from a documented pain point to a buildable project.
- Opportunities are not ideas invented by AI. They are proposals built from collected, cross-checked, and documented information.
- The Research Cache Layer enables information reuse and reduces unnecessary calls to external services.

---

## 24. Open Source Vision

Problem Hunter will be designed so that any developer can install, modify, and adapt it to their own infrastructure.

The implementation will use documented provider interfaces and centralized configurations.

The repository will provide:

- Source code.
- Documented environment variables.
- SQL schema.
- Supabase configuration.
- Provider interfaces.
- Initial Tavily and Gemini implementations.
- Cache architecture.
- JSON contracts.
- Kiro specifications.

The priority will be to make the architecture understandable, reproducible, and maintainable.

---

## 25. Conclusion

Problem Hunter is an Open Source market intelligence platform that investigates real problems, analyzes existing solutions, and discovers business opportunities through evidence-based research.

Its architecture combines:

- Next.js and Vercel for the user experience.
- Supabase for backend, persistence, and authentication.
- PostgreSQL for storage and caching.
- Tavily for search and extraction.
- Gemini for artificial intelligence.
- Four specialized agents.
- Research Cache Layer for cost optimization.
- Shared Research Pool for source reuse.
- Evidence Registry for traceability.
- Kiro Spec Export to turn research into a buildable project.
- Claims System for claim verification.

Its main differentiator is not the use of multiple AI agents or the integration of numerous services. It is the research methodology that connects problems, evidence, competitors, underserved needs, and opportunities.

The Research Cache Layer complements this methodology by making research more efficient and preventing repeated searches, extractions, and analyses.

The platform does not aim to guarantee that a business will succeed. It aims to help entrepreneurs discover what is worth investigating before building.

**Four AI Agents. Smart Research. Reusable Evidence. One Mission: Discover Real Problems Before Building Solutions.**

*Research the audience. Discover the pain. Understand the market. Build the solution.*
