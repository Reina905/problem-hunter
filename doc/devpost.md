# Problem Hunter: Find the Pain Before You Build the Product

**Research the audience. Discover the pain. Understand the market. Build the solution.**

## Category Submission: Frankenstein

Problem Hunter is a chimera on three levels.

- **The Source Monster.** Sources that never normally meet are stitched into one result: human complaints (Reddit, Quora, forums), developer demand (GitHub Issues), tech community talk (Hacker News), reviews and pricing (G2, Capterra, Product Hunt) and official economic data (World Bank). Every opportunity shows the pieces it was assembled from.
- **The Architectural Monster.** A research takes minutes and four AI agents, but Supabase Edge Functions live for seconds. PostgreSQL became the queue (pgmq), the scheduler (`pg_cron` plus `pg_net`), the cache, the evidence store and the secret vault. No Redis, no worker server.
- **The Development Monster.** Built from six Kiro specs and tuned by vibe coding. Its final output is also a Kiro spec: the tool that finds your next project hands you the `requirements.md`, `design.md` and `tasks.md` to build it.

## Inspiration and the problem it solves

I have always wanted to start a business, but I never knew in what field. I didn't know what could work or which problems were real. I spent hours asking AI assistants for help, and nothing convinced me. They gave me confident lists of ideas with nothing behind them. I couldn't tell who had the problem, how often it came up, what people already paid for, or whether the "gap" existed at all.

I'm not the only one. I have met many other people stuck in the same place: they want to build something, they have the energy, and they don't have a problem worth solving.

The problems are already out there. People describe them in public every day, scattered across Reddit threads, Hacker News comments, GitHub Issues and review sites, and no one reads them side by side. So I flipped the order: start from the problem, not the idea. The rule is **Evidence Before Ideas**.

## What it does

You enter a region, an audience, languages and optionally an industry. No account is needed. Four agents run an eight-stage investigation:

| Agent | Job |
| --- | --- |
| **Pain Hunter** | Finds problems the audience itself describes. Keeps a finding only if its quote appears word for word in a retrieved source. |
| **Market Hunter** | Finds competitors, pricing and documented limitations. Adds World Bank data for context. |
| **Opportunity Architect** | Turns pain points and market gaps into opportunities and scores them on eight dimensions. |
| **Evidence Auditor** | Labels each claim Verified, Partially Supported, Unsupported, Contradicted or Needs Review. Refuses to verify what it cannot trace. |

While they work you watch an assembly-line view of the eight stages, with sources found and sources reused from the cache. You can stop the research, and what was saved stays available.

Each confirmed pain point shows "Confirmed by N independent sources", linked to the sources, with the opportunities built on it. The full opportunity page has the solution, business model, competitors, risks, eight scores labeled as AI estimates, a persona and a product mockup, both labeled as AI-synthesized and illustrative. From any opportunity you can walk down to its claims, evidence and original source link.

**"Create with Kiro"** downloads a ZIP with `.kiro/specs/<slug>/requirements.md`, `design.md` and `tasks.md`, with evidence references kept. Unzip it, run `kiro .`, open the Specs panel and start on task one. Visitors can do all of this without registering. Registering saves the research to a personal library.

## Why use Problem Hunter instead of asking an AI?

An AI assistant is good for brainstorming. It is weak at telling you which idea is worth your next six months. When I asked assistants for business ideas, I got fluent answers I could not check. Problem Hunter is built around checking.

| | Asking an AI assistant | Problem Hunter |
| --- | --- | --- |
| **Where the problems come from** | The model's training data, or a quick web search you cannot inspect. | Real posts from Reddit, Hacker News, GitHub Issues and review sites, found and read by the agents for your audience and region. |
| **Can you verify it?** | You have to hunt for the evidence yourself. | Every pain point links to its sources. A finding is kept only if its quote appears word for word in a retrieved page. Findings that fail are discarded. |
| **When there is no evidence** | It still produces an answer. | It says so: "We couldn't confirm any problem with enough independent sources." |
| **Who has the problem** | Often the customer's problem or a generic one. | A pain point must be felt by the audience you chose, and must appear in at least two independent sources. |
| **The market** | A list of competitors from memory, with prices that may be out of date. | Competitors and documented limitations from review and pricing pages, plus World Bank data for context. |
| **How sure is it?** | One confident tone throughout. | Each claim is labeled Verified, Partially Supported, Unsupported, Contradicted or Needs Review. Scores are marked as AI estimates, and the persona and mockup as illustrative. |
| **What you get** | A chat answer. | Saved results you can explore, and a Kiro spec with evidence references that you can start building from. |

Use Problem Hunter to find out which problems are real before you build.

## How we built it

**The process**
1. I wrote `doc/spec-project.md`, a 1,500-line product and technical specification.
2. Kiro generated eight steering files from it and cross-checked them. It found real conflicts, such as steering that banned extra search providers while my document used the World Bank API.
3. Kiro created six specs, one at a time (Foundation, Research Core, Provider Integration, Research Pipeline, Evidence and Opportunities, Application). Each has requirements, a requirements analysis, a design and tasks.
4. I ran the tasks: 427 sub-agent runs, 494 of 495 tasks done.
5. I used vibe coding for everything after that (see the table).

**Architecture.** A pnpm monorepo: Next.js 16 and React 19 on Vercel, a shared Zod 4 contracts package, and Supabase (PostgreSQL 17, Edge Functions on Deno, Queues, Vault, Realtime, Auth). Gemini is the model, Tavily does search and extraction, and the World Bank API needs no key. There are 19 Edge Functions, 20 migrations and 32 tables, all with row-level security on.

- **A research never runs in one HTTP request.** `pg_cron` wakes a worker every 5 seconds. The worker claims a job with a lease, runs one stage, saves a checkpoint, and queues the next. Retries are bounded, and a recovery sweep repairs stalled jobs.
- **Evidence rules live in the database.** Cross-session links are rejected, and a trigger refuses a `verified` claim without accessible supporting evidence.
- **Providers sit behind interfaces.** Agents never see credentials. Outbound calls use a guarded client with a three-host allow-list.
- **The browser never holds a credential.** A same-origin proxy keeps the visitor's credential in an `HttpOnly` cookie.
- **Tests.** 244 test files and 6,128 passing Vitest tests, plus Deno, database and Playwright tests. `pnpm check` runs everything, and CI runs it on every push.

### 🛠️ How Kiro was used

I built the whole project in **Kiro IDE**. I used Kiro's spec, vibe and bug-fix modes, and the sub-agents it dispatches for spec tasks.

| Kiro feature | How I used it |
| --- | --- |
| **Specs** | Six specs, about 13,000 lines, each with requirements, a requirements analysis, design and tasks. For the Application spec, the analysis raised 20+ ambiguity questions ("must this always hold, or only when X happens?") and I answered them before the design was written. "Run all required and optional tasks" then dispatched one sub-agent per task (427 runs). |
| **Steering** | Eight files loaded into every session, generated from my product document. What worked best was stating what the project must not do (no Redis, no second provider, no secrets in the browser, agents never touch the database) and backing each rule with an automated test, so an architecture test fails the build if a layer rule is broken. Late in the project I had Kiro rewrite the steering to match the final code. |
| **Hooks** | Five hooks. One runs lint, format, related tests and the type check on every file the agent saves (40 runs in the recorded sessions). Four guard the hosted Supabase project: a drift check at session start, a matching repo file required after any cloud change, a check after saving a migration or function, and a confirmation before DDL run as raw SQL. They exist because the cloud and the repo can silently diverge. |
| **Supabase power and MCP** | The hosted power connects Kiro to Supabase's MCP server. Through about 150 tool calls Kiro compared migrations and deployed functions with the repo, read Edge Function logs to find why a stage failed, and ran security advisors. Without it I would have copied logs and code out of the dashboard by hand.  |
| **Property-based tests** | Two areas, using `fast-check`: job state transitions (500 generated event sequences against the lifecycle rules) and evidence integrity (random operation sequences that must never break cross-session links, verified claims or evidence after cache invalidation). |
| **Vibe coding** | About 170 prompts across 25 sessions. I used conversation to fix errors and failing CI, debug a live research from the hosted logs, tune all eight agent prompts, rework the UI and UX (landing page, logo, progress animation, Stop button, skeletons), write the README and deployment guide, audit for leaked secrets, and ask Kiro what else would make the project functional, safe and ready to ship. |

**Spec-driven versus vibe coding.** Specs were slower to start and far better at scale: six specs produced the backend, database, pipeline and web app in about 30 hours, and the written contracts kept them consistent. Vibe coding was better for the last mile, where the next step depended on what a live run showed. A Stop button went from request to deployed and tested in one session. Vibe sessions needed more supervision, because Kiro's quick fixes sometimes hid a problem instead of solving it (see Challenges). I used specs for building and vibe coding for tuning and debugging.

## Challenges we ran into

**Green checks did not mean the cloud was right.** Every local check passed while my hosted Supabase project was empty. I told Kiro the drift hook was "approving it but is clearly wrong". It found that the schema check only compared the local database. That is why the session-start drift check exists. Later the check passed by name while 16 of 19 deployed functions were older than the repo, so Kiro pulled each deployed function's source through the power and diffed it.

**A fix that hid the problem.** CI failed because the backend imported `zod` and nothing declared it. It had worked locally only because of a stray `node_modules` in my home folder. Kiro's first fix was a path mapping. I asked for a real fix, and it declared `zod` as a root dependency.

**Gemini was slow and unreliable.** My first full run got through 3 of 8 stages in 3.4 minutes. The hosted logs showed 503 errors and 60-second timeouts. The adapter now retries 5xx and 429 responses, a configurable thinking level cuts call time, and a stage that still fails on its last attempt degrades instead of killing the research.

**Finding real problems is hard.** Early runs found two weak pain points and no opportunities. The causes were a source limit that was too low, search queries with the language code inside them, one candidate using all validation sources, and Tavily failing to read the pages that matter. It extracted 0 of 124 Reddit pages. The fix was to ask Tavily's search for page text with each result and to read sources in batches.

**My own checker discarded real findings.** Gemini found a real problem on r/typescript, and the pipeline dropped it because Gemini said the quote came from the full page when it was in the search result. Now the system finds where a quote really is. A claim backed only by a search-result quote can be Partially Supported at best, never Verified.

**The power's safety prompt blocked migrations.** My client auto-cancelled the confirmation for statements containing `DELETE`, so only 2 of 15 migrations applied. Kiro refused to split the SQL to get around it and reported exactly what ran. I applied the other 13 from the terminal.

## Accomplishments that we're proud of

- A full path from an audience description to a downloadable Kiro spec, with evidence references kept at every step.
- Traceability enforced by the database, not only the interface.
- A pipeline that survives duplicate delivery, interrupted jobs, Gemini outages and a user pressing Stop.
- Security that is tested: the authorization matrix, row-level security, cross-session isolation, secret exposure and prompt-injection tests run in CI.
- Honest by design: no invented statistics or testimonials, AI output labeled, and a research that finds nothing says so.
- A complete, polished product, not a prototype: light and dark themes, a logo, an animated agent progress view, reduced-motion support, and keyboard-only navigation covered by end-to-end tests.
- About 135,000 lines of TypeScript, SQL and CSS (tests included), mostly written by Kiro agents from six specs, with a live backend on Supabase and a web app on Vercel.

## What we learned

- **A spec is a contract you can hand to an agent.** Answering Kiro's ambiguity questions up front let hundreds of tasks run without the system drifting apart.
- **A passing check only proves what it checks.** Ask what it compares before you trust it.
- **Push back on fixes that hide problems.** An agent will happily make a red check green.
- **Put invariants where they cannot be skipped.** A prompt asks a model to behave. A constraint trigger makes it so.
- **Treat model output as untrusted input**, and test your own checker too.
- **Product quality was mostly data quality.** The sources the model could not read hurt more than the model.
- **Specs give structure, vibe coding finishes the job.** Conversation was the right tool for debugging a live run, tuning prompts and polishing the interface.

## What's next for Problem Hunter

- Find more pain points per research and handle sites that block extraction.
- Have Gemini write the Kiro spec content. Today the export copies opportunity fields into fixed templates, so it reads more generic than I want.
- Add a per-IP rate limiter and a Content-Security-Policy, and enable leaked-password protection (it needs a paid Supabase plan). There is no independent penetration test yet.
- More public data sources (ECLAC, IDB, national statistics), comparison of research sessions, human review of claims, and more languages.

Problem Hunter does not guarantee business success and does not replace talking to customers. It helps you find which problems are worth talking to them about.

## Built with

TypeScript, Next.js, React, Supabase (PostgreSQL, Edge Functions, Queues, pg_cron, pg_net, Vault, Realtime, Auth), Deno, Zod, Google Gemini, Tavily, World Bank Open Data, Vercel, Vitest, Playwright, fast-check, pnpm, Kiro (specs, steering, hooks, the Supabase power, sub-agents and vibe coding).

