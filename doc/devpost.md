# Problem Hunter: Find the Pain Before You Build the Product

**Research the audience. Discover the pain. Understand the market. Build the solution.**

## 🧪 Category Submission: Frankenstein

Problem Hunter is a chimera. It stitches together sources and technologies that normally never meet, and turns them into one evidence-backed creature. The pieces really are incompatible: an angry Reddit thread, a GitHub issue, a Hacker News comment, a G2 review and a World Bank statistic share no format, tone or reliability, and nobody reads them side by side. The pipeline does, and the result has to prove it is alive.

**Stitched sources**

| Body part | Source | Signal |
| --- | --- | --- |
| Human complaints | Reddit, Quora, forums and communities | What people struggle with. |
| Developer demand | GitHub Issues | Unmet needs in existing tools. |
| Tech community discussion | Hacker News | Problems and workarounds. |
| Reviews and pricing | G2, Capterra, Product Hunt | Competitor limitations and pricing. |
| Economic context | World Bank Open Data (official API) | Audience and market context. |

**Stitched technologies.** Web search, content extraction, large language models, a persistent research cache, a claims and evidence registry, and spec-driven development form one pipeline, from a real pain point to a specification Kiro can build. The infrastructure is stitched too. A research takes minutes and Edge Functions live for seconds, so PostgreSQL became the queue (pgmq), the scheduler (`pg_cron` plus `pg_net`), the cache, the evidence store and the secret vault. No Redis, no worker server.

**Stitched outputs.** The final result is not only a report. It is a Kiro-ready specification, and the project itself was built from six Kiro specs.

**You can see it in the product:**
- Each opportunity displays the sources, evidence and claims it was assembled from.
- The Evidence Auditor acts as the coroner. Claims are declared alive (Verified) or dead (Contradicted), with the states in between.
- The pipeline is an assembly line, with each of the eight stages stitching new pieces onto the result.

## Inspiration and the problem it solves

I have always wanted to start a business, but I never knew in what field. I didn't know what could work or which problems were real. I spent hours asking AI assistants for help, and nothing convinced me. They gave me confident lists of ideas with nothing behind them. I couldn't tell who had the problem, how often it came up, what people already paid for, or whether the "gap" existed at all.

I'm not the only one. I have met many other people stuck in the same place: they want to build something, they have the energy, and they don't have a problem worth solving.

The problems are already out there. People describe them in public every day, scattered across Reddit threads, Hacker News comments, GitHub Issues and review sites, and no one reads them side by side. So I flipped the order: start from the problem, not the idea.

## What it does

Problem Hunter is an open-source, AI-powered market intelligence platform that helps entrepreneurs discover business opportunities based on real problems experienced by people. It researches a specific audience, identifies recurring needs and frustrations, analyzes existing solutions, and finds opportunities supported by verifiable evidence. It does not try to prove that a business will succeed. It gives you structured information to decide better before you invest time and money.

**The journey.** You enter a region, an audience, languages and optionally an industry. No account is needed. Four agents run an eight-stage investigation while you watch the stages, the sources found and the sources reused from the cache. You can stop it at any time, and what was saved stays available.

| Agent | Stages | Job |
| --- | --- | --- |
| **Pain Hunter** | Audience Research, Pain Discovery, Pain Validation | Finds problems the audience itself describes. A finding is kept only if its quote appears word for word in a retrieved source. |
| **Market Hunter** | Market Research, Market Gap Analysis | Finds competitors, pricing and documented limitations, plus World Bank context. |
| **Opportunity Architect** | Opportunity Generation, Opportunity Evaluation | Turns pain points and market gaps into opportunities and scores them on eight dimensions. |
| **Evidence Auditor** | Evidence Audit | Labels each claim Verified, Partially Supported, Unsupported, Contradicted or Needs Review. Refuses to verify what it cannot trace. |

**The results.** Each confirmed pain point shows "Confirmed by N independent sources", linked to the sources, with the opportunities built on it. An opportunity page has the solution, business model, competitors, risks, eight scores labeled as AI estimates, a persona and a product mockup, both labeled as AI-synthesized and illustrative. From any opportunity you can walk down to its claims, evidence and original source.

**Create with Kiro.** Download a ZIP with `.kiro/specs/<slug>/requirements.md`, `design.md` and `tasks.md`, with evidence references kept. Unzip it, run `kiro .`, open the Specs panel and start on task one. Visitors can do all of this without registering. Registering saves the research to a personal library.

### Product principles

Evidence Before Ideas is the core rule, and eight more follow from it.

- **Problems before solutions.** Understand the problem before proposing a product.
- **Evidence before ideas.** Findings need identifiable sources. AI assumptions are never presented as facts.
- **One pain point, multiple opportunities.** One problem can support several solutions, business models and customer segments.
- **Market awareness.** Competitors, pricing and limitations are researched before opportunities are proposed.
- **Source traceability.** Findings, claims, evidence and original sources stay linked.
- **Honest validation.** Facts, interpretations, estimates and hypotheses are kept apart, and uncertainty is shown.
- **Provider independence.** The methodology does not depend on a specific AI or search provider.
- **Cost efficiency.** Compatible research is reused from the cache instead of repeating API calls.
- **Actionable outcomes.** Findings become structured problems, competitive intelligence, opportunities and a product specification.

### Value proposition: why not just ask an AI agent?

A general AI agent is good for brainstorming. It cannot tell you which idea is worth your next six months, because it answers from what it learned or from a search you cannot inspect. What sets Problem Hunter apart is not that it uses AI, or even several agents. It is the methodology that connects real problems, independent evidence, existing solutions and underserved needs.

| | A general AI agent | Problem Hunter |
| --- | --- | --- |
| **Starting point** | The solution: "give me business ideas". | The problem: a specific audience and region. A pain point must be felt by that audience. |
| **Evidence** | Training data or a search you cannot inspect. You hunt for sources yourself. | Real posts and reviews, each linked to its source, and a problem needs two independent sources. |
| **When there is no evidence** | It still produces an answer. | It says so: "We couldn't confirm any problem with enough independent sources." |
| **The market** | Competitors from memory, with prices that may be out of date. | Competitors and limitations from review and pricing pages. |
| **How sure is it?** | One confident tone throughout. | Every claim has an audit status. Estimates, the persona and the mockup are labeled. |
| **The result** | A chat answer. | Saved, explorable results that end in a Kiro spec. |

## How we built it

**The process**
1. I wrote `doc/spec-project.md`, a 1,500-line product and technical specification.
2. Kiro generated eight steering files from it and cross-checked them. It found real conflicts, such as steering that banned extra search providers while my document used the World Bank API.
3. Kiro created six specs, one at a time: Foundation, Research Core, Provider Integration, Research Pipeline, Evidence and Opportunities, Application.
4. I ran the tasks: 494 of 495 done.
5. I used vibe coding for everything after that.

**Architecture.** A pnpm monorepo: Next.js 16 and React 19 on Vercel, a shared Zod 4 contracts package, and Supabase (PostgreSQL 17, Edge Functions on Deno, Queues, Vault, Realtime, Auth). Gemini is the model, Tavily does search and extraction, and the World Bank API needs no key. There are 19 Edge Functions, 20 migrations and 32 tables, all with row-level security on.

- **A research never runs in one HTTP request.** `pg_cron` wakes a worker every 5 seconds. The worker claims a job with a lease, runs one stage, saves a checkpoint, and queues the next. Retries are bounded, and a recovery sweep repairs stalled jobs.
- **Evidence rules live in the database.** Cross-session links are rejected, and a trigger refuses a `verified` claim without accessible supporting evidence.
- **Providers sit behind interfaces.** Agents never see credentials. Outbound calls use a guarded client with a three-host allow-list.
- **The browser never holds a credential.** A same-origin proxy keeps the visitor's credential in an `HttpOnly` cookie.
- **Tests.** 244 test files and 6,128 passing Vitest tests, plus Deno, database and Playwright tests. `pnpm check` runs everything, and CI runs it on every push.

### 🛠️ How Kiro was used

I built the whole project in **Kiro IDE**, using its spec, vibe and bug-fix modes and the sub-agents it dispatches for spec tasks.

| Kiro feature | How I used it |
| --- | --- |
| **Specs** | Six specs, about 13,000 lines, each with requirements, a requirements analysis, design and tasks. For the Application spec, the analysis raised 20+ ambiguity questions ("must this always hold, or only when X happens?") and I answered them before the design was written. "Run all required and optional tasks" then dispatched one sub-agent per task (427 runs). |
| **Steering** | Eight files loaded into every session. What worked best was stating what the project must not do (no Redis, no second provider, no secrets in the browser, agents never touch the database) and backing each rule with an automated test, so an architecture test fails the build if a layer rule is broken. Late in the project I had Kiro rewrite the steering to match the final code. |
| **Hooks** | Five hooks. One runs lint, format, related tests and the type check on every file the agent saves (40 runs in the recorded sessions). Four guard the hosted Supabase project: a drift check at session start, a matching repo file required after any cloud change, a check after saving a migration or function, and a confirmation before DDL run as raw SQL. They exist because the cloud and the repo can silently diverge. |
| **Supabase power and MCP** | The hosted power connects Kiro to Supabase's MCP server. Through about 150 tool calls Kiro compared migrations and deployed functions with the repo, read Edge Function logs to find why a stage failed, and ran security advisors. Without it I would have copied logs and code out of the dashboard by hand. |
| **Property-based tests** | Two areas, using `fast-check`: job state transitions (500 generated event sequences against the lifecycle rules) and evidence integrity (random operation sequences that must never break cross-session links, verified claims or evidence after cache invalidation). |
| **Vibe coding** | About 170 prompts across 25 sessions: fixing errors and failing CI, debugging a live research from the hosted logs, tuning all eight agent prompts, reworking the UI and UX (landing page, logo, progress animation, Stop button, skeletons), writing the README and deployment guide, auditing for leaked secrets, and asking Kiro what else would make the project functional, safe and ready to ship. |

**Spec-driven versus vibe coding.** Specs were slower to start and far better at scale: six specs produced the backend, database, pipeline and web app in about 30 hours, and the written contracts kept them consistent. Vibe coding was better for the last mile, where the next step depended on what a live run showed. A Stop button went from request to deployed and tested in one session. Vibe sessions needed more supervision, because Kiro's quick fixes sometimes hid a problem instead of solving it. I used specs for building and vibe coding for tuning and debugging.

## Challenges we ran into

**Green checks did not mean the cloud was right.** Every local check passed while my hosted Supabase project was empty. I told Kiro the drift hook was "approving it but is clearly wrong". It found that the schema check only compared the local database, which is why the session-start drift check exists. Later the check passed by name while 16 of 19 deployed functions were older than the repo, so Kiro pulled each deployed function's source through the power and diffed it.

**A fix that hid the problem.** CI failed because the backend imported `zod` and nothing declared it. It had worked locally only because of a stray `node_modules` in my home folder. Kiro's first fix was a path mapping. I asked for a real fix, and it declared `zod` as a root dependency.

**Gemini was slow and unreliable.** My first full run got through 3 of 8 stages in 3.4 minutes. The hosted logs showed 503 errors and 60-second timeouts. The adapter now retries 5xx and 429 responses, a configurable thinking level cuts call time, and a stage that still fails on its last attempt degrades instead of killing the research.

**Finding real problems is hard.** Early runs found two weak pain points and no opportunities. The causes were a source limit that was too low, search queries with the language code inside them, one candidate using all validation sources, and Tavily failing to read the pages that matter: it extracted 0 of 124 Reddit pages. The fix was to ask Tavily's search for page text with each result and to read sources in batches.

**My own checker discarded real findings.** Gemini found a real problem on r/typescript, and the pipeline dropped it because Gemini said the quote came from the full page when it was in the search result. Now the system finds where a quote really is. A claim backed only by a search-result quote can be Partially Supported at best, never Verified.

**The power's safety prompt blocked migrations.** My client auto-cancelled the confirmation for statements containing `DELETE`, so only 2 of 15 migrations applied. Kiro refused to split the SQL to get around it and reported exactly what ran. I applied the other 13 from the terminal.

## Accomplishments that we're proud of

- A working product, live end to end: from an audience description to audited claims and a downloadable Kiro spec.
- Evidence rules enforced by the database, not only the interface.
- A pipeline that survives duplicate delivery, interrupted jobs, Gemini outages and a user pressing Stop.
- Security that is tested in CI: authorization, row-level security, cross-session isolation, secret exposure and prompt injection.
- A polished interface, not a prototype: light and dark themes, a logo, an animated agent progress view, reduced-motion support, and keyboard-only navigation covered by end-to-end tests.
- About 135,000 lines of TypeScript, SQL and CSS (tests included), mostly written by Kiro agents from six specs.

## What we learned

- **A spec is a contract you can hand to an agent.** Answering Kiro's ambiguity questions up front let hundreds of tasks run without the system drifting apart.
- **A passing check only proves what it checks, and an agent will happily make a red one green.** Ask what a check compares, and ask for the cause to be fixed.
- **Put invariants where they cannot be skipped.** A prompt asks a model to behave. A constraint trigger makes it so.
- **Treat model output as untrusted input**, and test your own checker too.
- **Product quality was mostly data quality.** The sources the model could not read hurt more than the model.

## What's next for Problem Hunter

- Find more pain points per research and handle sites that block extraction.
- Acquire higher-capacity infrastructure to avoid any limitations regarding LLM models, web scraping and search tools, and a wider range of backend deployment options, such as AWS.
- Add a per-IP rate limiter and a Content-Security-Policy, and enable leaked-password protection (it needs a paid Supabase plan). There is no independent penetration test yet.
- More public data sources (ECLAC, IDB, national statistics), comparison of research sessions, human review of claims, and more languages.

## Built with

TypeScript, Next.js, React, Supabase (PostgreSQL, Edge Functions, Queues, pg_cron, pg_net, Vault, Realtime, Auth), Deno, Zod, Google Gemini, Tavily, World Bank Open Data, Vercel, Vitest, Playwright, fast-check, pnpm, Kiro (specs, steering, hooks, the Supabase power, sub-agents and vibe coding).
