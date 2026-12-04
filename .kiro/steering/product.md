# Problem Hunter — Product Vision

## 1\. Product Overview

**Problem Hunter** is an open-source, AI-powered market intelligence platform that helps entrepreneurs discover business opportunities by investigating real problems experienced by people.

The platform researches specific audiences, identifies recurring problems and unmet needs, investigates existing solutions, and generates business opportunities supported by traceable evidence.

Unlike conventional AI idea generators, Problem Hunter follows a problem-first research methodology.

**Core slogan:**

Research the audience. Discover the pain. Understand the market. Build the solution.

**Core principle: Evidence Before Ideas.**

Problem Hunter does not guarantee business success. It provides structured market intelligence to help people make better-informed decisions before investing time and resources in building a product.

## 2\. Product Mission

Transform scattered information from the Internet into structured, traceable, and actionable market intelligence.

Problem Hunter helps entrepreneurs understand:

- Who experiences a particular problem.
- What problems they experience and their consequences.
- How frequently problems appear in available evidence.
- How people currently address those problems.
- Which existing products and alternatives address them.
- Where underserved needs may exist.
- Which potential business opportunities deserve further investigation.

## 3\. Product Principles

### 3.1 Problems Before Solutions

Discover and understand problems before proposing products or business ideas.

### 3.2 Evidence Before Ideas

Research findings must be supported by identifiable sources and relevant evidence.

AI-generated assumptions must never be presented as documented facts.

### 3.3 One Pain Point, Multiple Opportunities

A single problem may support multiple solutions, business models, customer segments, and monetization strategies.

### 3.4 Market Awareness

Investigate existing products, competitors, pricing, alternatives, and documented market limitations before identifying opportunities.

### 3.5 Source Traceability

Maintain traceable relationships between research findings, claims, evidence, and original sources.

### 3.6 Honest Validation

Distinguish documented facts, interpretations, estimates, and hypotheses.

Communicate uncertainty and avoid presenting AI-generated assessments as objective measurements.

### 3.7 Provider Independence

Keep research methodology and business logic independent of external AI and search providers.

### 3.8 Cost Efficiency

Reuse compatible research information and avoid unnecessary external API requests without compromising evidence quality.

### 3.9 Actionable Outcomes

Transform research findings into structured problems, competitive intelligence, business opportunities, and actionable product specifications.

### 3.10 The Frankenstein Concept (Kiroween 2026)

Problem Hunter stitches together sources and technologies that normally never meet into one evidence-backed result:

- Human complaints (Reddit, Quora, forums via Tavily), developer demand (GitHub Issues), tech community discussion (Hacker News), reviews and pricing (G2, Capterra, Product Hunt via Tavily), and economic context (World Bank Open Data).
- Each opportunity shows the sources, evidence, and claims it was assembled from.
- The Evidence Auditor decides which claims are Verified or Contradicted, with states in between.
- The final output is a Kiro-ready specification, taking the user from a documented pain point to a project Kiro can build.

## 4\. Research Methodology

Problem Hunter follows eight research stages:

1. Audience Research.
2. Pain Discovery.
3. Pain Validation.
4. Market Research.
5. Market Gap Analysis.
6. Opportunity Generation.
7. Opportunity Evaluation.
8. Evidence Audit.

Each stage must contribute to a traceable research process.

Not every discovered problem represents a viable business opportunity.

Effective existing solutions, established competitors, limited market accessibility, or insufficient evidence of willingness to pay may reduce commercial attractiveness.

## 5\. Specialized Research Agents

Problem Hunter uses four specialized AI agents.

### Pain Hunter

Discovers recurring problems, frustrations, unmet needs, consequences, and existing improvised solutions.

### Market Hunter

Investigates existing products, direct and indirect competitors, pricing, business models, customer feedback, and documented limitations.

### Opportunity Architect

Transforms researched problems and market gaps into differentiated business opportunities.

### Evidence Auditor

Evaluates research reliability, checks supporting evidence, identifies contradictions, and distinguishes supported claims from assumptions.

All agents must follow the Evidence Before Ideas principle.

Agents must not invent information to complete their outputs. Insufficient evidence must be communicated explicitly.

## 6\. Evidence and Research Integrity

Problem Hunter must preserve the distinction between:

- Direct evidence.
- Commercial evidence.
- Contextual evidence.
- Interpretations.
- Hypotheses.

The platform must follow these rules:

- Never invent testimonials, reviews, statistics, or sources.
- Never present inaccessible sources as verified.
- Never interpret the number of online posts as the number of potential customers.
- Never infer willingness to pay solely from complaints.
- Identify duplicated or potentially dependent sources.
- Preserve original source references.
- Communicate uncertainty transparently.
- Allow users to inspect the evidence supporting research conclusions.

Automated verification does not guarantee that a claim is true. Human review must remain possible.

### Information Sources

Search engines discover sources, official APIs provide data when available, and extraction retrieves content whose access is permitted. Source categories:

- Communities: Reddit, Hacker News, Indie Hackers, Quora, and specialized forums.
- Reviews and products: G2, Capterra, Product Hunt, Trustpilot, App Store, and Google Play.
- Technical communities: GitHub Issues, Stack Overflow, and Lobsters.
- Economic and statistical sources: World Bank Open Data, ECLAC, IDB, national statistics institutes, and public industry reports.

The system must not attempt to bypass authentication, technical restrictions, or platform terms of service.

## 7\. Target Users

The primary audience includes:

- Entrepreneurs.
- Indie hackers.
- Startup founders.
- Product builders.
- Researchers.
- Business strategists.
- Developers exploring new business opportunities.

## 8\. User Experience Principles

### Research First. Then Register.

Visitors should be able to conduct research without mandatory registration.

Authentication should be progressively introduced when users want to permanently save research or access personal features.

### Visitors and Registered Users

Visitors can run research, run all four agents, explore results and evidence, generate and export product specifications, and export Kiro specs, subject to usage limits and session expiration.

Registered users can additionally save research permanently, access their history and personal library, and manage their research sessions.

### Transparency

Users should understand where research findings come from and how conclusions were generated.

### Explorability

Users should be able to navigate from business opportunities to the problems, claims, and evidence supporting them.

### Actionability

Research results should help users move from understanding a problem toward defining a potential product.

### Core User Journey

The application follows four steps. Visual quality is a product requirement: the interface must feel polished, memorable, and easy to follow.

1. **Home.** Explains the product and the problems it solves in an attractive, visual way. It must not show invented statistics, testimonials, or user counts.
2. **Discover a Problem.** A form with Region, Audience, and Languages (required) and Industry (optional). The user never chooses a research scope or information sources: the system always uses the default scope and selects the sources. Submitting it starts the research without registration.
3. **Research in progress.** An engaging progress experience while the agents work. It shows the current stage, the agent working, sources found, and sources reused from the cache. Registered users receive Supabase Realtime updates. Anonymous visitors have no Realtime channel and receive the same progress by polling `research-status` every 2 to 3 seconds. The owner can stop a running research. The findings saved before the stop stay available, and the session ends as failed with the reason `cancelled`.
4. **Results.** Each discovered pain point appears with its opportunity or opportunities (one pain point may have several). Each opportunity card shows a short description and a "See more" action that opens the full opportunity.

### Opportunity Presentation

Opportunity card (summary):

- Pain point it addresses.
- Opportunity name and short description.
- Evidence status (Verified, Partially Supported, Unsupported, Contradicted, Needs Review).
- Source indicator linking to the supporting evidence.
- "See more" action.

Opportunity details (full):

- All Opportunity Architect fields: name and description, problem addressed, target customers, proposed solution, value proposition, main features, existing competition, differentiation, business model, monetization strategy, pricing hypotheses, Go-to-Market strategy, initial release scope, preliminary feasibility, risks and assumptions, success metrics, and supporting evidence.
- Multidimensional scores, each shown individually and labeled as AI estimates when they are.
- The competitors and market gap behind the opportunity.

Rules:

- The source of every pain point, claim, and opportunity must always be visible and reachable from where it is displayed. Users can navigate from an opportunity to its problems, claims, evidence, and original sources.
- Facts, interpretations, estimates, and hypotheses must be visually distinguishable.
- Target customers may be presented as a character (persona) to make them easy to picture. A persona is an AI-synthesized profile based on the research evidence. It must be labeled as such, must not use fabricated quotes, and must not be presented as a real person or testimonial.
- A small product preview may illustrate the proposed solution. It is a mockup rendered from the opportunity's own features, not an AI-generated image. It must be labeled as an illustrative concept and a hypothesis, never as evidence.

### Save and Build Actions

Each opportunity offers two actions:

- **Save.** Visitors choose between registering (to keep the research permanently in their library) or downloading the opportunity file without an account. Registering associates the existing research session with the account after ownership verification.
- **Create with Kiro.** Downloads the Kiro Spec Export for that opportunity as a ZIP containing `requirements.md`, `design.md`, and `tasks.md` with evidence references preserved. Opening it directly in Kiro is out of scope, because Kiro documents no link that opens a spec directly. The opportunity page shows the steps instead: unzip inside a project folder, open that folder in Kiro (`kiro .`), and open the Specs panel.

## 9\. Product Outcomes

A completed research session should provide:

- Audience research.
- Structured pain points.
- Supporting evidence.
- Competitive intelligence.
- Identified market gaps.
- Differentiated business opportunities.
- Multidimensional opportunity evaluations.
- Evidence audit results.
- Product specifications.
- Kiro-ready specifications (`requirements.md`, `design.md`, `tasks.md`) exportable per opportunity, with evidence references preserved.
- Exportable research results.

Results must clearly distinguish verified information from estimates and AI-generated hypotheses.

## 10\. Product Boundaries

Problem Hunter is a market intelligence and opportunity discovery platform.

It is not:

- A guarantee of business success.
- An automatic business validation service.
- A substitute for customer interviews.
- A substitute for financial or legal due diligence.
- A platform that invents market demand.
- An unrestricted web scraping system.

Information collection must respect applicable access restrictions, privacy requirements, and provider policies.

## 11\. Product Vision

Build an open-source market intelligence platform that makes evidence-based opportunity discovery more accessible.

Its differentiator is not simply the use of artificial intelligence or multiple specialized agents.

It is the methodology that connects real problems, independent evidence, existing solutions, underserved needs, and potential business opportunities.

**Four AI Agents. Smart Research. Reusable Evidence. One Mission: Discover Real Problems Before Building Solutions.**