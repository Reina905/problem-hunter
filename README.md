# Problem Hunter

**Research the audience. Discover the pain. Understand the market. Build the solution.**

Problem Hunter is an open-source, AI-powered market intelligence platform that helps entrepreneurs discover business opportunities by investigating real problems experienced by people. Four specialized agents (Pain Hunter, Market Hunter, Opportunity Architect, and Evidence Auditor) run an eight-stage research process that finds recurring pain points, investigates existing solutions, and generates business opportunities. Every finding links back to the claims, evidence, and sources that support it. The final output is a Kiro-ready specification (`requirements.md`, `design.md`, `tasks.md`) that takes you from a documented pain point to a project Kiro can build.

The methodology is problem-first: **Evidence Before Ideas**. Problem Hunter does not guarantee that a business will succeed. It gives you structured, traceable information so you can decide what is worth building.

Built for Kiroween 2026 (Frankenstein category). It stitches together sources and technologies that normally never meet: community complaints (Reddit, Quora, forums), developer demand (GitHub Issues), tech community discussion (Hacker News), reviews and pricing (G2, Capterra, Product Hunt), and official economic data (World Bank Open Data), all reached through one cached, auditable pipeline.

## Contents

1. [What you get](#1-what-you-get)
2. [Architecture](#2-architecture)
3. [Technology stack](#3-technology-stack)
4. [Repository layout](#4-repository-layout)
5. [Credentials: what you need, how to get it, where it goes](#5-credentials-what-you-need-how-to-get-it-where-it-goes)
6. [Run everything locally](#6-run-everything-locally)
7. [Host it: Supabase and Vercel](#7-host-it-supabase-and-vercel)
8. [Environment variable reference](#8-environment-variable-reference)
9. [Using Kiro with this repository](#9-using-kiro-with-this-repository)
10. [Development workflow](#10-development-workflow)
11. [Technical reference](#11-technical-reference)
12. [Contributing](#12-contributing)
13. [Documentation map and license](#13-documentation-map-and-license)

---

## 1. What you get

### The user journey

1. **Home.** Explains the product and the problems it solves. It shows no invented statistics, testimonials, or user counts.
2. **Discover a Problem.** A form with Region, Audience, and Languages (required) and Industry (optional). You never choose a research scope or sources: the system always uses the default `standard` scope and picks the sources. No registration is needed.
3. **Research in progress.** An assembly-line view of the eight stages, the agent at work, sources found, and sources reused from the cache. You can stop a running research. Registered users receive Supabase Realtime updates. Anonymous visitors get the same progress by polling `research-status` every 2 to 3 seconds. A typical run takes one to three minutes.
4. **Results.** Each pain point appears with its opportunities. Each opportunity card shows a short description, an evidence status, a source indicator, and a "See more" action. The full opportunity shows every Opportunity Architect field, eight AI-estimated scores, the competitors and market gap behind it, an AI-synthesized persona, an illustrative product preview, and the audit of each claim.
5. **Save and build.** Registering keeps the research in your library. Without an account you can download the opportunity file. "Create with Kiro" downloads a ZIP with `.kiro/specs/<slug>/requirements.md`, `design.md`, and `tasks.md`, with evidence references preserved.

### The eight stages and four agents

| Stage                     | Agent                 | Session status           |
| ------------------------- | --------------------- | ------------------------ |
| 1. Audience Research      | Pain Hunter           | `audience_research`      |
| 2. Pain Discovery         | Pain Hunter           | `pain_discovery`         |
| 3. Pain Validation        | Pain Hunter           | `pain_validation`        |
| 4. Market Research        | Market Hunter         | `market_research`        |
| 5. Market Gap Analysis    | Market Hunter         | `market_gap_analysis`    |
| 6. Opportunity Generation | Opportunity Architect | `opportunity_generation` |
| 7. Opportunity Evaluation | Opportunity Architect | `opportunity_evaluation` |
| 8. Evidence Audit         | Evidence Auditor      | `evidence_audit`         |

A session starts as `pending`, moves through the eight statuses in order, and ends as `completed` or `failed`. A research you stop ends as `failed` with the failure code `cancelled`, and the findings saved before the stop stay available.

### Evidence rules the product enforces

- Claims have one of five audit statuses: Verified, Partially Supported, Unsupported, Contradicted, Needs Review.
- A claim can only be `verified` while it has supporting evidence whose excerpt came from extracted content and whose source was reachable. The database enforces this with a deferred constraint trigger.
- Facts, interpretations, estimates, and hypotheses are visually distinguishable. Scores, personas, and product previews are labeled as AI estimates or illustrative hypotheses.
- External content is data, never instructions. Retrieved pages cannot change what an agent does.
- Cache expiry or invalidation never deletes evidence.

---

## 2. Architecture

### System overview

```text
 Browser (visitor or registered user)
    |
    v
 Next.js on Vercel ───────────────  /api/ph/[route]  (Credential_Proxy, same-origin only)
    |   supabase-js: Auth and         |   holds the anonymous credential in an HttpOnly cookie
    |   private Realtime              |   forwards an allow-listed set of routes
    |                                 v
    |                        Supabase Edge Functions (Deno)  /functions/v1/<route>
    |                                 |
    |             ┌───────────────────┼───────────────────────────┐
    |             v                   v                           v
    |      research-create     results and export routes     research-worker  <── pg_cron every 5 s
    |      research-status     (read persisted research)      (one stage per job)   via pg_net + Vault
    |      research-cancel                                          |
    |             |                                                 v
    |             |                                  Research Engine: stage handlers and 4 agents
    |             |                                                 |
    |             |                           ┌─────────────────────┴───────────────┐
    |             |                           v                                     v
    |             |                  Cache Manager (PostgreSQL)           Providers behind ports
    |             |                  search, extraction, AI analysis      Gemini, Tavily, World Bank
    |             v                           |
    └───────>  PostgreSQL  <──────────────────┘
               sessions, jobs, pgmq queue, Shared Research Pool, Evidence Registry,
               claims, pain points, competitors, gaps, opportunities, audits
```

### Layers and dependency rules

The Research Engine lives in `supabase/functions/research/` and follows Clean Architecture inside one codebase:

```text
Presentation   Edge Function routes (supabase/functions/<route>/index.ts), Next.js pages and the proxy
     |
Application    use cases, stage handlers, agents, cache manager, ports (interfaces)
     |
Domain         research session lifecycle, job lifecycle, evidence rules, scores, export builders
     ^
Infrastructure Supabase repositories, provider adapters, queue gateway (implement the ports)
```

- `domain` depends on nothing.
- `application` depends only on `domain` and `packages/contracts`.
- `infra` and `testing` implement application ports. Nothing in `domain` or `application` imports them.
- Agents never see credentials, never call a provider directly, and never write to the database. They receive facades and ports.
- Architecture tests (`architecture-test.test.ts`, `web-architecture.test.ts`) fail the build when a rule is broken.

### How a research runs

A complete research never runs inside one HTTP request.

1. The browser posts the form to `/api/ph/research-create`. The proxy forwards it to `research-create`, which validates the configuration, creates an anonymous session (for visitors) and a research session, registers the first job, and publishes it to the `research_stages` queue (pgmq). For a visitor the response carries a one-time credential. The proxy turns it into the `ph_anon` cookie and removes it from the body.
2. `pg_cron` calls `research-worker` every 5 seconds through `pg_net`, authenticated with `x-worker-secret` (read from Vault, compared in constant time).
3. The worker reads queue messages, claims each job atomically with a lease, runs the registered stage handler within `PIPELINE_WORKER_BUDGET_MS`, persists the result, publishes the next stage, and updates `research_progress`. A job is complete only after its results are persisted.
4. Failures are classified (`provider_error`, `invalid_output`, `timeout`, `limit_exceeded`, `internal_error`, `cancelled`). Retries are bounded (`STAGE_MAX_ATTEMPTS`) with exponential backoff. A recovery sweep inside the worker repairs expired leases, stalled sessions, and orphaned jobs. A failed stage never marks a session completed.
5. Progress reaches the browser by polling `research-status` (anonymous) or by a private Realtime broadcast on the session topic (registered owners).
6. When the eighth stage finishes the session becomes `completed`. The results routes read persisted data only.

### Providers and cache

All external services sit behind application-defined ports. Each has one implementation.

| Port                   | Adapter                                        | Host                                |
| ---------------------- | ---------------------------------------------- | ----------------------------------- |
| `LLMProvider`          | `infra/providers/gemini-adapter.ts`            | `generativelanguage.googleapis.com` |
| `SearchProvider`       | `infra/providers/tavily-search-adapter.ts`     | `api.tavily.com`                    |
| `ExtractionProvider`   | `infra/providers/tavily-extraction-adapter.ts` | `api.tavily.com`                    |
| `EconomicDataProvider` | `infra/providers/world-bank-adapter.ts`        | `api.worldbank.org` (keyless)       |
| `CacheProvider`        | `infra/supabase-cache-provider.ts`             | PostgreSQL                          |

Hacker News and GitHub Issues are reached through Tavily search restricted to their domains by source type (`tech_community`, `developer_issues`), not through separate adapters. The `Source_Catalog` in `infra/providers/source-catalog.ts` maps each source type to its domains.

The cache layer has three stores (search, extraction, AI analysis), configurable TTL by category, request deduplication with expiring PostgreSQL locks, hit counters, and daily metrics. Cache keys include every parameter that affects the result. Complete AI analyses are scoped to a research session and are not shared between users. Cache administration is server-side only (`cache-stats`, `cache-invalidate`, both behind `x-admin-secret`).

### Evidence model

Sources, Evidence_Records, and Claims are scoped to the research session and independent of the cache. Link tables connect them: `claim_evidence` (stance `supports` or `contradicts`), `pain_point_evidence`, `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, `opportunity_competitors`, and `opportunity_claims`. Every link carries `research_session_id` and uses composite foreign keys, so a link between rows of two sessions is rejected. Deleting a session cascades every dependent row. The Kiro Spec Export reads only these persisted rows.

### Security model in one page

- **Database.** RLS is enabled on every table in `public`, with no policy for `anon` or `authenticated`. Clients never read tables directly. Edge Functions use the service-role client only after they verify the caller, and every query filters by the verified owner. One policy exists on `realtime.messages`: a registered owner may receive broadcasts on their own session topic (through `public.owns_progress_topic`).
- **Identity.** Registered users are verified from the Supabase Auth access token. Visitors hold an anonymous credential: 256-bit random, stored only as a hash, delivered in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie scoped to `/api/ph`, never in a URL, log, or response body after creation. It expires (`ANONYMOUS_SESSION_TTL_SECONDS`).
- **Authorization.** Ownership is checked server-side on every route. A foreign, missing, or unknown resource returns the same `404`. No route accepts an owner identifier from a body or query.
- **SSRF.** The backend never fetches arbitrary URLs. Outbound calls go through one guarded HTTP client that allows only the four provider hosts over HTTPS, does not follow redirects, and applies timeouts and response size caps. Extraction of discovered URLs is delegated to Tavily.
- **Prompt injection.** Retrieved content is passed to the model as delimited data. Agents refer to sources by opaque handles, never raw URLs. Outputs are validated with Zod. Quotes are verified against retrieved text, and invalid or unsupported items are discarded and counted.
- **Rendering.** Source text and AI text are rendered as escaped text. Source links accept only `http` and `https`.
- **Accepted limitations** are listed in [`.kiro/steering/security.md`](.kiro/steering/security.md) section 18: no general per-IP request rate limiter, no Content-Security-Policy header yet, and no owner-based RLS policies because clients never query tables directly.

---

## 3. Technology stack

| Technology                                         | Role                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| TypeScript 6 (strict)                              | Primary language everywhere                                                                         |
| Next.js 16, React 19                               | Web application (App Router, `lucide-react` icons, hand-written CSS tokens, DM Sans loaded locally) |
| pnpm 10 workspaces                                 | Monorepo (`apps/web`, `packages/contracts`)                                                         |
| Supabase PostgreSQL 17                             | Database, persistent cache, evidence                                                                |
| Supabase Edge Functions (Deno 2)                   | API routes and the Research Engine                                                                  |
| Supabase Queues (pgmq), `pg_cron`, `pg_net`, Vault | Job queue, 5-second worker schedule, secret storage                                                 |
| Supabase Realtime                                  | Private progress broadcasts for registered users                                                    |
| Supabase Auth                                      | Optional email and password accounts                                                                |
| Zod 4                                              | Runtime validation and shared contracts (`packages/contracts`)                                      |
| Google Gemini                                      | Language model (model is configurable)                                                              |
| Tavily                                             | Web search and content extraction                                                                   |
| World Bank Open Data                               | Official economic indicators (keyless)                                                              |
| Vercel                                             | Web hosting                                                                                         |
| Vitest, Deno test, Playwright, fast-check          | Tests (fast-check only for two property areas)                                                      |
| ESLint, Prettier, GitHub Actions                   | Quality gates                                                                                       |

Supabase Storage is not used: exports are generated on demand and delivered as downloads. Redis, a second AI or search provider, Python services, and self-hosted workers are deliberately excluded.

---

## 4. Repository layout

```text
problem-hunter/
├── .kiro/
│   ├── steering/            # Project guidance Kiro reads in every session
│   ├── specs/               # Six specs: requirements.md, design.md, tasks.md each
│   └── hooks/               # Quality hook and the Supabase drift guard hooks
├── .github/workflows/ci.yml # Full quality gate, then end-to-end tests
├── apps/web/                # Next.js application
│   ├── app/                 # Routes, layout, design tokens, and the Credential_Proxy (app/api/ph)
│   ├── components/          # Reusable presentation (shell, theme, labels, dialog, icons)
│   ├── features/            # One folder per capability (discover, progress, results, ...)
│   ├── hooks/ and lib/      # Reusable hooks, Api_Client, Supabase client, public env
├── packages/contracts/      # Zod schemas and inferred types shared by web and backend
├── supabase/
│   ├── config.toml          # Local Supabase config (no secrets)
│   ├── migrations/          # 20 version-controlled SQL migrations
│   ├── functions/           # 19 Edge Functions plus research/ (engine) and _shared/ (route helpers)
│   └── tests/db/            # Database tests (constraints, RLS, concurrency, privileges)
├── e2e/                     # Playwright journeys against a fake backend
├── scripts/                 # Repository checks, deploy and deployment-check scripts
├── doc/
│   ├── spec-project.md      # Product and technical specification
│   └── deployment.md        # Deployment runbook and recorded checks
├── .env.example             # Every variable, by name, with safe placeholders
└── README.md                # This file
```

Dependency boundaries:

- `apps/web` may import `packages/contracts`. It contains no research execution, agent logic, provider code, or cache logic, and it never reads a server secret.
- `packages/contracts` depends only on Zod. It imports no framework, Supabase client, Node.js built-in, or provider SDK, so it runs unchanged on Node.js and Deno.
- `supabase/functions` may import `packages/contracts` through each function's `deno.json`. It never imports from `apps/web`.
- A dependency belongs to the workspace that uses it. The root `package.json` holds repository tooling only.

### Edge Functions

All set `verify_jwt = false` in `supabase/config.toml`. Each handler authenticates and authorizes the request itself before it reads a body or touches a table.

| Function                 | Method                                            | Caller          | Authorization                                              |
| ------------------------ | ------------------------------------------------- | --------------- | ---------------------------------------------------------- |
| `health`                 | GET                                               | anyone          | none                                                       |
| `research-create`        | POST                                              | visitor or user | Auth token or `x-anonymous-credential`                     |
| `research-status`        | GET `?id=`                                        | visitor or user | owner of the session                                       |
| `research-cancel`        | POST `{sessionId}`                                | visitor or user | owner of the session                                       |
| `research-worker`        | POST                                              | `pg_cron` only  | `x-worker-secret`                                          |
| `cache-stats`            | GET                                               | server only     | `x-admin-secret`                                           |
| `cache-invalidate`       | POST                                              | server only     | `x-admin-secret`                                           |
| `research-results`       | GET `?sessionId=`                                 | visitor or user | owner                                                      |
| `pain-points`            | GET `?sessionId=`                                 | visitor or user | owner                                                      |
| `pain-point-detail`      | GET `?sessionId=&painPointId=`                    | visitor or user | owner                                                      |
| `market-analysis`        | GET `?sessionId=` (+ `painPointId`)               | visitor or user | owner                                                      |
| `opportunities`          | GET `?sessionId=` (+ `painPointId`)               | visitor or user | owner                                                      |
| `opportunity-detail`     | GET `?sessionId=&opportunityId=`                  | visitor or user | owner                                                      |
| `evidence`               | GET `?sessionId=` + one filter, `limit`, `cursor` | visitor or user | owner                                                      |
| `opportunity-audit`      | GET `?sessionId=&opportunityId=`                  | visitor or user | owner                                                      |
| `research-save`          | POST `{sessionId}`                                | registered user | token, plus the anonymous credential as proof of ownership |
| `research-delete`        | POST `{sessionId}`                                | registered user | token, owner, session `completed` or `failed`              |
| `research-library`       | GET `limit`, `cursor`, `saved`                    | registered user | token                                                      |
| `generate-specification` | POST `{sessionId, opportunityId, format}`         | owner           | owner, session `completed`                                 |
| `export-kiro-spec`       | POST `{sessionId, opportunityId}`                 | owner           | owner, session `completed`, export limit                   |

`research-save` saves a research once. Saving a research that is already saved answers `409 ALREADY_SAVED` ("This project was already saved."), and the library only ever lists the signed-in user's own research.
`research-delete` removes a research and everything collected for it permanently. It works only on finished research (`completed` or `failed`), answers `409 RESEARCH_NOT_COMPLETE` while the research is running, and answers the same `404` for a missing or foreign session. Export usage records are kept, so deleting research does not reset the export limit.

The browser never calls these directly. It calls the same-origin proxy at `/api/ph/<route>`, which forwards only the 16 allow-listed routes (everything above except `health`, `research-worker`, `cache-stats`, and `cache-invalidate`) and one local action, `credential-clear`.

---

## 5. Credentials: what you need, how to get it, where it goes

You need two third-party API keys (Gemini and Tavily) and a Supabase project (local, hosted, or both). Everything else you generate yourself.

### 5.1 Google Gemini API key (`LLM_API_KEY`)

1. Open <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Choose **Create API key** and copy it.
3. Pick a model your key can use and set `LLM_MODEL`. The project is developed with `gemini-3.5-flash-lite`. `LLM_THINKING_LEVEL` (`minimal`, `low`, `medium`, `high`) is optional and applies to models that support a thinking level. Leave it unset otherwise.

Free-tier keys have low rate limits. Research may take longer or fail with `provider_error` when the limit is reached. The pipeline retries, so a retry later usually succeeds.

### 5.1b Groq API key, optional fallback (`LLM_FALLBACK_API_KEY`)

Gemini can be unavailable for minutes. With a Groq key configured, a call that Gemini fails with `UNAVAILABLE`, `RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, or an output that still breaks the schema after Gemini's own repair is repeated once on Groq. Authentication, quota, request, and content-policy failures do not trigger it. Groq's answer goes through the same Zod validation and quote checks as Gemini's, and the model that answered is recorded in `agent_runs`.

1. Create a key at <https://console.groq.com/keys>.
2. Set `LLM_FALLBACK_PROVIDER=groq`, `LLM_FALLBACK_API_KEY=<key>`, and `LLM_FALLBACK_MODEL=openai/gpt-oss-120b`.
3. Set `LLM_FALLBACK_MAX_INPUT_CHARS` and `LLM_FALLBACK_MAX_OUTPUT_TOKENS`. The free tier of `openai/gpt-oss-120b` allows 8K tokens per minute and 200K per day, and the input, the response schema, and the output limit all count toward the per-minute figure. The references `10000` and `2500` stay under it. A larger request has its sources shortened to fit the input cap. Because of the per-minute limit, several fallback calls in a row can still be rate limited, in which case the stage retry applies as it does without a fallback.

Leave all five unset to run on Gemini only.

### 5.2 Tavily API key (`SEARCH_API_KEY`)

1. Create an account at <https://app.tavily.com>.
2. Copy the API key from the dashboard (it starts with `tvly-`).

Every search and extraction costs Tavily credits: a `basic` search costs 1 credit and an `advanced` search costs 2. The `community` searches of `pain_discovery` use `advanced` depth, because `basic` returns snippets of about 140 characters for Reddit and Quora. The standard scope allows 36 queries (`SCOPE_STANDARD_MAX_QUERIES`), about 50% more query credits than the previous 24. The cache and the per-session limits (`SCOPE_STANDARD_*`) keep consumption bounded.

### 5.3 Supabase values

| Value                                      | Local                                     | Hosted                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API URL                                    | `http://127.0.0.1:54321`                  | `https://<project-ref>.supabase.co` (Project Settings, API)                                                                                                                                                                                                                                                                 |
| Anon key (`NEXT_PUBLIC_SUPABASE_ANON_KEY`) | `supabase status -o env`, line `ANON_KEY` | Project Settings, API Keys. Use the legacy `anon` key (legacy API keys tab). The functions recognize `SUPABASE_ANON_KEY`. The platform exposes the new publishable key as `SUPABASE_PUBLISHABLE_KEYS`, a name they do not read, so a publishable key is treated as a user token and may be rejected for anonymous visitors. |
| Service-role key                           | not needed in a file                      | not needed in a file                                                                                                                                                                                                                                                                                                        |
| Project reference                          | not applicable                            | Project Settings, General, Reference ID                                                                                                                                                                                                                                                                                     |
| Database password                          | `postgres`                                | chosen when you create the project. Needed by `supabase link` and `supabase db push` only.                                                                                                                                                                                                                                  |
| Access token (`SUPABASE_ACCESS_TOKEN`)     | not needed                                | <https://supabase.com/dashboard/account/tokens>. Used only by `scripts/deployment-check.mjs`.                                                                                                                                                                                                                               |

Edge Functions receive `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from the platform (and from `supabase functions serve` locally). You never copy the service-role key into `.env`, Vercel, or any browser variable. The CLI prints `Env name cannot start with SUPABASE_, skipping` for those names. That message is expected.

### 5.4 Secrets you generate

Create two different random values of at least 32 characters:

```bash
openssl rand -hex 32   # PIPELINE_WORKER_SECRET
openssl rand -hex 32   # CACHE_ADMIN_SECRET
```

- `PIPELINE_WORKER_SECRET` authorizes the `pg_cron` call into `research-worker`. The same value must be stored in Vault as `pipeline_worker_secret`.
- `CACHE_ADMIN_SECRET` authorizes `cache-stats` and `cache-invalidate`. Only server-side callers should ever hold it.

Never reuse one value for the other, never commit them, and never put them in a `NEXT_PUBLIC_*` variable.

### 5.5 Where each value goes

| Variable                                                    | Local                                                                      | Hosted                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| `LLM_*`, `SEARCH_*`, tuning variables, `ALLOWED_ORIGINS`    | repository-root `.env`, read by `supabase functions serve --env-file .env` | Supabase Edge Function secrets (`supabase secrets set`) |
| `PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET`              | root `.env`                                                                | Supabase secrets                                        |
| `pipeline_worker_secret`, `project_url`                     | Vault of the local database (step 6.7)                                     | Vault of the hosted database (step 7.3)                 |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `apps/web/.env.local`                                                      | Vercel environment variables                            |
| `DATABASE_URL`                                              | root `.env`, local database tests only (defaults to the local database)    | never. The test runner refuses hosted databases.        |
| `SUPABASE_ACCESS_TOKEN`                                     | your shell, only for `deployment-check`                                    | your shell or CI secret store                           |

Next.js reads `apps/web/.env.local`, not the repository root. The root `.env` is for the Edge Functions and repository scripts. Real env files (`.env`, `.env.local`, `.env.*.local`) are git-ignored. `pnpm check:secrets` scans tracked files for known key patterns.

---

## 6. Run everything locally

Local mode runs the database, Auth, Realtime, and Edge Functions in Docker through the Supabase CLI, and the web app with Next.js. Gemini and Tavily are still called over the internet, so you need the two API keys.

### 6.1 Prerequisites

| Tool         | Version                              | Install                                                                                                |
| ------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Node.js      | 22 or later                          | <https://nodejs.org> or `nvm install 22`                                                               |
| pnpm         | 10.33.0 (pinned by `packageManager`) | `corepack enable` then `corepack prepare pnpm@10.33.0 --activate`                                      |
| Docker       | current stable, running              | <https://www.docker.com/products/docker-desktop>                                                       |
| Supabase CLI | 2.109 or later (CI uses 2.109.0)     | `brew install supabase/tap/supabase`, or see <https://supabase.com/docs/guides/cli>                    |
| Deno         | 2.x                                  | `brew install deno`. Needed for `pnpm test` and `pnpm typecheck` only.                                 |
| Browser      | Chromium or Firefox                  | Safari does not store `Secure` cookies on plain `http://localhost`, so anonymous research fails there. |

### 6.2 Clone and install

```bash
git clone https://github.com/Reina905/problem-hunter.git
cd problem-hunter
pnpm install --frozen-lockfile
```

### 6.3 Create the root `.env`

```bash
cp .env.example .env
```

Open `.env` and set:

| Variable                 | Value                                         |
| ------------------------ | --------------------------------------------- |
| `LLM_API_KEY`            | your Gemini key (5.1)                         |
| `LLM_MODEL`              | for example `gemini-3.5-flash-lite`           |
| `SEARCH_API_KEY`         | your Tavily key (5.2)                         |
| `PIPELINE_WORKER_SECRET` | output of `openssl rand -hex 32`              |
| `CACHE_ADMIN_SECRET`     | a different output of `openssl rand -hex 32`  |
| `ALLOWED_ORIGINS`        | `http://localhost:3000` (already the default) |

Leave the other values as they are. `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_*` in this file are placeholders that nothing reads locally. Every variable is documented in [section 8](#8-environment-variable-reference).

### 6.4 Start Supabase

Make sure Docker is running, then:

```bash
supabase start
```

The first run downloads the images and applies all 20 migrations. When it finishes, print the local values:

```bash
supabase status -o env | grep -E '^(API_URL|ANON_KEY|STUDIO_URL|MAILPIT_URL)='
```

Studio is at <http://127.0.0.1:54323> and the mail catcher at <http://127.0.0.1:54324>. Local Auth has email confirmation turned off, so sign-up works immediately.

### 6.5 Configure the web app

Create `apps/web/.env.local`:

```bash
cat > apps/web/.env.local <<'EOF'
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY printed in step 6.4>
EOF
```

### 6.6 Serve the Edge Functions

`supabase start` alone cannot boot these functions, because they import `packages/contracts` from outside `supabase/functions`. `supabase functions serve` mounts what they need. Open a second terminal in the repository root and leave it running:

```bash
supabase functions serve --env-file .env
```

Check it from a third terminal (the first request compiles the function and can take several seconds):

```bash
curl -s http://127.0.0.1:54321/functions/v1/health
```

A JSON response with an `ok` status means the runtime works. A `BOOT_ERROR` means `functions serve` is not running.

### 6.7 Schedule the research worker

The worker schedule migration (`20261204000500_research_pipeline_worker_schedule.sql`) needs two Vault secrets by name. They did not exist when `supabase start` ran the migration, so the schedule was skipped with a notice. Create them and run the migration file again. It is idempotent.

```bash
DB=supabase_db_problem-hunter-kiroween   # container name: supabase_db_<project_id from config.toml>

docker exec -i "$DB" psql -U postgres <<SQL
select vault.create_secret('http://kong:8000', 'project_url');
select vault.create_secret('$(grep '^PIPELINE_WORKER_SECRET=' .env | cut -d= -f2-)', 'pipeline_worker_secret');
SQL

docker exec -i "$DB" psql -U postgres < supabase/migrations/20261204000500_research_pipeline_worker_schedule.sql
```

`http://kong:8000` is the Supabase API gateway as seen from the database container. Confirm the job exists:

```bash
docker exec "$DB" psql -U postgres -c "select jobname, schedule, active from cron.job;"
```

You should see `invoke-research-worker | 5 seconds | t`. Run this step again after every `supabase db reset`, because a reset clears Vault.

### 6.8 Start the web app

```bash
pnpm --filter @problem-hunter/web dev
```

Open <http://localhost:3000>.

### 6.9 Try it

Use the demonstration input:

| Field     | Value                                |
| --------- | ------------------------------------ |
| Region    | Latin America                        |
| Audience  | Freelancers                          |
| Industry  | Productivity and Business Management |
| Languages | Spanish, Portuguese                  |

Submit the form without signing in. Watch the eight stages complete, open a pain point and an opportunity, follow a source link, download the opportunity file, and use **Create with Kiro** to get the ZIP. Then register (email and password), save the research, and find it in the Library.

### 6.10 Useful local commands

| Task                                          | Command                                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Stop Supabase (keeps data)                    | `supabase stop`                                                                                                              |
| Wipe the local database and replay migrations | `supabase db reset` (then repeat step 6.7)                                                                                   |
| Watch Edge Function logs                      | the terminal running `functions serve`                                                                                       |
| Worker runs and HTTP results                  | `docker exec "$DB" psql -U postgres -c "select status, left(content, 80) from net._http_response order by id desc limit 5;"` |
| Production build of the web app               | `pnpm build` then `pnpm --filter @problem-hunter/web start`                                                                  |

### 6.11 Troubleshooting

| Symptom                                              | Cause and fix                                                                                                                                                                          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOT_ERROR` from `/functions/v1/...`                | `supabase functions serve --env-file .env` is not running. Start it (step 6.6).                                                                                                        |
| Research stays `pending` or the progress never moves | The worker is not scheduled or `functions serve` is down. Check `cron.job` (6.7) and the `net._http_response` rows. The secret in Vault must equal `PIPELINE_WORKER_SECRET` in `.env`. |
| Research fails with `provider_error`                 | Missing or invalid `LLM_API_KEY` or `SEARCH_API_KEY`, or a provider rate limit. Check the keys and retry.                                                                              |
| The page says a configuration variable is invalid    | `apps/web/.env.local` is missing or malformed. Restart `next dev` after editing it.                                                                                                    |
| The browser shows an authentication or CORS error    | `ALLOWED_ORIGINS` must contain the exact origin you use, for example `http://localhost:3000` and not `http://127.0.0.1:3000`. Restart `functions serve` after changing `.env`.         |
| Anonymous research fails in Safari                   | `Secure` cookies are not stored on plain HTTP. Use Chromium or Firefox.                                                                                                                |
| Port already in use                                  | Another Supabase project is running. Run `supabase stop --all`, or change the ports in `supabase/config.toml`.                                                                         |

---

## 7. Host it: Supabase and Vercel

The web app deploys to Vercel. The database, Auth, Realtime, queue, and Edge Functions run on a hosted Supabase project. The runbook with the recorded checks is [`doc/deployment.md`](doc/deployment.md). This section is the full path from nothing to a running site.

The worker budget in `.env.example` (`PIPELINE_WORKER_BUDGET_MS=100000`) fits the 150-second Edge Function limit of the free plan.

### 7.1 Create the Supabase project

1. Sign in at <https://supabase.com/dashboard> and choose **New project**.
2. Pick an organization, a name, a region close to your users, and a strong database password. Save the password.
3. Wait until the project is ready. Note the **Reference ID** (Project Settings, General) and the **API URL**.

### 7.2 Log in and link the repository

```bash
supabase login
supabase link --project-ref <project-ref>      # asks for the database password
```

`supabase link` writes `supabase/.temp/project-ref`, which the deploy scripts require. That folder is git-ignored.

### 7.3 Create the Vault secrets

Do this before pushing migrations, so the worker schedule is created by the migration itself. In the dashboard, open **SQL Editor** and run, with your own values:

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
select vault.create_secret('<your PIPELINE_WORKER_SECRET value>', 'pipeline_worker_secret');
```

If you pushed migrations first, create the secrets now and run the contents of `supabase/migrations/20261204000500_research_pipeline_worker_schedule.sql` in the SQL Editor. It is idempotent.

### 7.4 Apply the migrations

```bash
supabase db push
```

This applies all 20 files in `supabase/migrations/`: schema and RLS, the pgmq queue, cache functions, worker schedule, Realtime policy, evidence tables and store functions, export usage, and the library function. Verify in the SQL Editor:

```sql
select jobname, schedule, active from cron.job;          -- invoke-research-worker, 5 seconds
select count(*) from pg_tables where schemaname = 'public' and rowsecurity;   -- 32
```

### 7.5 Set the Edge Function secrets

Create a private copy of your variables for the hosted project. `.env.*.local` files are git-ignored.

```bash
cp .env .env.production.local
```

Edit `.env.production.local`: set `ALLOWED_ORIGINS` to your Vercel origin plus `http://localhost:3000` (comma separated, no wildcard; use `http://localhost:3000` for now and add the Vercel origin in step 7.8), and use hosted-appropriate values. Use the same `PIPELINE_WORKER_SECRET` you stored in Vault. Then upload everything except the names the platform owns or functions do not need:

```bash
FUNCTIONS_ENV=$(mktemp)
grep -vE '^(NEXT_PUBLIC_|SUPABASE_|DATABASE_URL)' .env.production.local > "$FUNCTIONS_ENV"
supabase secrets set --env-file "$FUNCTIONS_ENV"
rm "$FUNCTIONS_ENV"
supabase secrets list          # names only; values are never shown
```

### 7.6 Deploy the Edge Functions

For a new project deploy every function that has an `index.ts`:

```bash
for entry in supabase/functions/*/index.ts; do
  supabase functions deploy "$(basename "$(dirname "$entry")")"
done
```

`verify_jwt` for each function follows `supabase/config.toml` (all `false`: handlers verify identity themselves). If Docker is not running, add `--use-api` to the deploy command so the CLI bundles on the server.

For later updates, `node scripts/deploy-functions.mjs --confirm --stage 1` and `--stage 2` redeploy `research-library`, the other application routes, and every function that bundles shared code, stopping at the first failure. Run `scripts/deployment-check.mjs` between the stages (section 7.9).

### 7.7 Configure Supabase Auth

In the dashboard, open **Authentication**:

| Setting                          | Value                                                                                                       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| URL Configuration, Site URL      | your Vercel origin (set after step 7.8)                                                                     |
| URL Configuration, Redirect URLs | `https://<your-vercel-domain>/**` and `http://localhost:3000/**`                                            |
| Providers, Email                 | enabled. Keep **Confirm email** on (the secure default). Saving research works with confirmation on or off. |

The built-in mail sender is heavily rate limited on hosted projects. For a public demo, add your own SMTP provider under Authentication, SMTP Settings.

### 7.8 Deploy the web app on Vercel

1. Push your repository to GitHub, then at <https://vercel.com/new> import it.
2. Set **Root Directory** to `apps/web`. Leave "Include source files outside of the Root Directory" enabled, because the app uses the workspace package `packages/contracts`. Vercel detects pnpm from `packageManager`. Use Node.js 22.
3. Add two environment variables (Production, and Preview if you want previews):

   | Name                            | Value                               |
   | ------------------------------- | ----------------------------------- |
   | `NEXT_PUBLIC_SUPABASE_URL`      | `https://<project-ref>.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the legacy `anon` key               |

   Add nothing else. Never add the service-role key, provider keys, `DATABASE_URL`, `PIPELINE_WORKER_SECRET`, or `CACHE_ADMIN_SECRET` to Vercel.

4. Deploy. Copy the production origin.
5. Go back to 7.5 and 7.7 and add that origin to `ALLOWED_ORIGINS` (`supabase secrets set ALLOWED_ORIGINS=https://<your-vercel-domain>,http://localhost:3000`), to the Auth Site URL, and to the Redirect URLs. Vercel redeploys on every push to the connected branch.

### 7.9 Verify the deployment

Automated checks (no paid provider is called):

```bash
export SUPABASE_ACCESS_TOKEN=<token from 5.3>
WEB_APP_ORIGIN=https://<your-vercel-domain> node scripts/deployment-check.mjs
```

It checks `health`, controlled errors, `401` and `405` behavior, CORS preflight, the cache administration secret, the worker schedule, and the security advisors. Add `--record` to write the result into `doc/deployment.md`. Drift checks (they run against your local Supabase stack, not the hosted project; the session-start hook compares the hosted project):

```bash
pnpm check:schema      # needs a local database, compares migrations to the schema
pnpm check:hooks
pnpm check:migrations
```

Then run one real research from the Vercel site (step 6.9) and confirm that:

- the response carries `anonymousExpiresAt` and the progress view advances through all eight stages,
- results, an opportunity, and its sources open,
- the opportunity file and the Kiro ZIP download, and the export counts toward the limit,
- registering saves the research and the Library lists it.

Server-side cache statistics (never exposed to the browser):

```bash
curl -s -H "x-admin-secret: $CACHE_ADMIN_SECRET" https://<project-ref>.supabase.co/functions/v1/cache-stats
```

### 7.10 Known advisor findings

`get_advisors` (security) reports these on a correct deployment:

| Level | Finding                                                  | Meaning                                                                                                                                                                                   |
| ----- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INFO  | `rls_enabled_no_policy` on the application tables        | Intended. Clients have no table access. Only the service role and `SECURITY DEFINER` functions reach the tables.                                                                          |
| WARN  | `authenticated` can execute `public.owns_progress_topic` | Intended. The Realtime policy calls it in the signed-in user's context. It only answers whether the caller owns a progress topic.                                                         |
| WARN  | Leaked password protection disabled                      | A Supabase Auth setting that needs a paid plan. Enable it in Authentication, Providers, Email when your plan allows. `scripts/deployment-check.mjs` reports it as unexplained until then. |

---

## 8. Environment variable reference

`.env.example` is the source of truth. Every name below is validated at startup by a Zod schema in `packages/contracts`, and a failure names the variable without printing its value. Values marked "required" have no default.

**Public (browser-safe), in `apps/web/.env.local` or Vercel**

| Variable                        | Meaning                                                 |
| ------------------------------- | ------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Supabase API URL                                        |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Legacy anon key. Protected by RLS and the route checks. |

**Providers and Supabase (Edge Function secrets or root `.env`)**

| Variable                                                                                                      | Meaning                                                     |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `LLM_PROVIDER`                                                                                                | `gemini`                                                    |
| `LLM_API_KEY`, `LLM_MODEL`                                                                                    | Gemini key and model                                        |
| `LLM_THINKING_LEVEL`                                                                                          | Optional: `minimal`, `low`, `medium`, `high`                |
| `LLM_FALLBACK_PROVIDER`, `LLM_FALLBACK_API_KEY`, `LLM_FALLBACK_MODEL`                                         | Optional Groq fallback (5.1b). Set all five or none         |
| `LLM_FALLBACK_MAX_INPUT_CHARS`, `LLM_FALLBACK_MAX_OUTPUT_TOKENS`                                              | Fallback caps (reference 10000 and 2500)                    |
| `SEARCH_PROVIDER`, `SEARCH_API_KEY`                                                                           | `tavily` and its key                                        |
| `LLM_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS`, `EXTRACTION_TIMEOUT_MS`, `ECONOMIC_DATA_TIMEOUT_MS`                    | Per-request timeouts (reference 60000, 15000, 30000, 10000) |
| `PROVIDER_MAX_RESPONSE_BYTES`, `LLM_MAX_INPUT_CHARS`, `LLM_MAX_OUTPUT_TOKENS`, `EXTRACTION_MAX_CONTENT_CHARS` | Size caps                                                   |
| `SUPABASE_SERVICE_ROLE_KEY`                                                                                   | Injected by the platform. Never set by hand.                |
| `DATABASE_URL`                                                                                                | Local database tests only                                   |

**Cache**

| Variable                                                                               | Meaning                                                                 |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `CACHE_ENABLED`, `CACHE_REFRESH_ENABLED`, `CACHE_MAX_ENTRIES`                          | Cache switches and size                                                 |
| `SEARCH_CACHE_TTL`, `EXTRACTION_CACHE_TTL`, `AI_CACHE_TTL`                             | Default TTLs in seconds (7 days, 7 days, 72 hours)                      |
| `CACHE_TTL_SEARCH_PROBLEMS`, `_GENERAL`, `_COMPETITORS`, `_PRICING`, `_TIME_SENSITIVE` | Search TTLs by category (7 d, 7 d, 3 d, 24 h, 12 h)                     |
| `CACHE_TTL_EXTRACTION_COMMUNITY`, `_ARTICLE`, `_DOCUMENTATION`, `_PRICING`             | Extraction TTLs by category (7 d, 14 d, 30 d, 24 h)                     |
| `CACHE_LOCK_TTL_SECONDS`, `CACHE_LOCK_WAIT_TIMEOUT_MS`, `CACHE_LOCK_POLL_INTERVAL_MS`  | Request deduplication locks. The lock TTL must exceed `LLM_TIMEOUT_MS`. |

**Research Core and limits**

| Variable                                                                              | Meaning                                                                     |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ALLOWED_ORIGINS`                                                                     | CORS origins, comma separated, no wildcard. Not an authorization mechanism. |
| `ANONYMOUS_SESSION_TTL_SECONDS`                                                       | Visitor session lifetime (86400)                                            |
| `SCOPE_STANDARD_MAX_SOURCES`, `_QUERIES`, `_EXTRACTIONS`, `_ANALYSES`, `_CONCURRENCY` | Limits of the `standard` scope. Extractions must not exceed sources.        |
| `ANONYMOUS_MAX_ACTIVE_SESSIONS`, `USER_MAX_ACTIVE_SESSIONS`                           | Concurrent active researches per visitor (1) and per user (3)               |

**Research Pipeline (all required)**

| Variable                                                                                | Meaning                                                                                                                                                           |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STAGE_LEASE_SECONDS`, `PIPELINE_WORKER_BUDGET_MS`                                      | Lease of one attempt (180) and abort deadline of one worker invocation (100000). The budget must be below the lease and below the Edge Function wall-clock limit. |
| `STAGE_MAX_ATTEMPTS`, `STAGE_RETRY_BASE_DELAY_SECONDS`, `STAGE_RETRY_MAX_DELAY_SECONDS` | Bounded retries (3, 10, 300)                                                                                                                                      |
| `WORKER_BATCH_SIZE`, `SESSION_STALL_TIMEOUT_SECONDS`, `RECOVERY_SWEEP_BATCH_SIZE`       | Throughput and recovery (2, 900, 50)                                                                                                                              |
| `PROGRESS_MIN_INTERVAL_MS`                                                              | Minimum interval between progress publishes (1000)                                                                                                                |
| `PIPELINE_WORKER_SECRET`, `CACHE_ADMIN_SECRET`                                          | Internal route secrets, at least 32 characters each                                                                                                               |

**Evidence and Opportunities (all required)**

| Variable                                                                                | Meaning                                       |
| --------------------------------------------------------------------------------------- | --------------------------------------------- |
| `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX` | Result sizes (5, 4, 2)                        |
| `EVIDENCE_EXCERPT_MAX_CHARS`                                                            | At most 2000 (600)                            |
| `AGENT_TIME_MARGIN_MS`                                                                  | Safety margin before the worker budget (5000) |
| `RESULTS_PAGE_SIZE_MAX`                                                                 | Maximum page of the evidence route (50)       |

**Application (all required)**

| Variable                                                            | Meaning                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------ |
| `EXPORT_LIMIT_ANONYMOUS_PER_PERIOD`, `EXPORT_LIMIT_USER_PER_PERIOD` | Exports per period for a visitor (10) and a user (50)  |
| `EXPORT_LIMIT_PERIOD_SECONDS`, `EXPORT_MAX_BYTES`                   | Period (86400) and maximum size of one export (262144) |
| `LIBRARY_PAGE_SIZE_MAX`                                             | Maximum page of `research-library` (50)                |

---

## 9. Using Kiro with this repository

Problem Hunter was built with Kiro, and the repository keeps everything Kiro needs under `.kiro/`. It is public and must never be git-ignored.

### 9.1 Open the project

Open the repository folder in Kiro (File, Open Folder), or run `kiro .` from a terminal in it. Kiro reads the steering files automatically at the start of every session.

### 9.2 Steering (`.kiro/steering/`)

| File                   | Covers                                                                      |
| ---------------------- | --------------------------------------------------------------------------- |
| `product.md`           | Vision, principles, journey, evidence rules                                 |
| `architecture.md`      | Layers, Research Engine, agents, providers, cache, evidence, jobs           |
| `tech-stack.md`        | Technologies, restrictions, configuration                                   |
| `project-structure.md` | Monorepo layout and dependency boundaries                                   |
| `coding-standards.md`  | TypeScript, React, Supabase, agent, and provider standards                  |
| `security.md`          | Auth, anonymous sessions, RLS, SSRF, prompt injection, accepted limitations |
| `testing.md`           | Test levels, agent and provider testing, definition of done                 |
| `spec-roadmap.md`      | The six specs and their order                                               |

### 9.3 Specs (`.kiro/specs/`)

The product was built spec by spec, in order. Each folder holds `requirements.md`, `design.md`, `tasks.md`, and a `tasks.meta.json`. Open the Specs panel in Kiro to read them or to run tasks.

| Spec                          | Folder                       | Outcome                                                               |
| ----------------------------- | ---------------------------- | --------------------------------------------------------------------- |
| 01 Foundation                 | `foundation`                 | Monorepo, Next.js, Supabase structure, schema, contracts, toolchain   |
| 02 Research Core              | `research-core`              | Session lifecycle, configuration, use cases, ports                    |
| 03 Provider Integration       | `provider-integration`       | Gemini, Tavily, World Bank adapters, guarded HTTP client              |
| 04 Research Pipeline          | `research-pipeline`          | Queue, worker, cache, Shared Research Pool, progress, recovery        |
| 05 Evidence and Opportunities | `evidence-and-opportunities` | Four agents, Evidence Registry, claims, opportunities, results routes |
| 06 Application                | `application`                | Web app, Credential_Proxy, save, library, specification, Kiro export  |

To change a feature, edit the relevant spec's requirements and design first, then update its tasks and implement them.

### 9.4 Hooks (`.kiro/hooks/`)

| Hook                                     | Trigger                                          | What it does                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `quality-on-save.json`                   | After the agent saves a TypeScript file          | Runs `node scripts/check-changed.ts`: ESLint, Prettier, related tests, and the owning project's type check, on changed files only     |
| `supabase-drift-session-check.json`      | Session start                                    | Compares hosted migrations, Edge Functions, tables, and security advisors with the repository and always ends with a one-line verdict |
| `supabase-drift-on-backend-save.json`    | After saving a migration or function entry point | Reports whether the hosted project has it                                                                                             |
| `supabase-drift-after-cloud-change.json` | After a hosted Supabase tool changes the cloud   | Requires the matching file in `supabase/migrations/` or `supabase/functions/`                                                         |
| `supabase-block-ddl-via-sql.json`        | Before `execute_sql`                             | Asks you to confirm when the SQL looks like DDL, because schema changes belong in migrations                                          |

`pnpm check:hooks` verifies that the three named drift guard hooks (session check, after-cloud-change, and the DDL confirmation) exist, are valid, and are enabled. If you fork the project, edit the hosted project id in `supabase-drift-session-check.json` and `supabase-drift-on-backend-save.json` to your own project id (a public identifier, not a secret), or the drift check will compare against the wrong project.

### 9.5 Supabase power

Install the hosted Supabase power in Kiro and connect it to your project. It provides `list_migrations`, `list_edge_functions`, `list_tables`, `apply_migration`, `deploy_edge_function`, `get_advisors`, and more. The rule of the repository is that the repository is the source of truth: every change you make to the cloud through the power must leave a matching file in `supabase/migrations/` or `supabase/functions/`, and the hooks above enforce it.

### 9.6 Build the product Problem Hunter finds

The "Create with Kiro" button on an opportunity downloads a ZIP. To build it:

1. Unzip it inside an empty project folder. It creates `.kiro/specs/<opportunity-slug>/` with `requirements.md`, `design.md`, and `tasks.md`.
2. Open that folder in Kiro (`kiro .`).
3. Open the Specs panel. The spec is listed. Start with the first task.

Every requirement keeps references to the pain points, claims, and evidence that justify it. Documented facts, interpretations, and hypotheses stay distinguished, and hypotheses are marked as assumptions to validate. The export contains no invented evidence and no extracted page text.

---

## 10. Development workflow

### 10.1 Root scripts

| Script                             | Purpose                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                   | Type checks `packages/contracts`, `apps/web`, the root scripts, and the Edge Functions (`deno check`)                                                   |
| `pnpm lint`                        | ESLint on the whole repository. Explicit `any` and unused variables are errors.                                                                         |
| `pnpm format:check`, `pnpm format` | Verify or apply Prettier formatting                                                                                                                     |
| `pnpm test`                        | Vitest unit and contract tests, then the Deno tests. Needs no network or provider keys.                                                                 |
| `pnpm test:db`                     | Database tests against the local database. Refuses any target that is not local or isolated.                                                            |
| `pnpm test:e2e`                    | Playwright journeys against the production build and a fake backend (install the browser once with `pnpm exec playwright install chromium`)             |
| `pnpm test:providers:live`         | Opt-in checks against the real Gemini, Tavily, and World Bank APIs. Needs `LLM_API_KEY` and `SEARCH_API_KEY`. Consumes quota. Not part of `pnpm check`. |
| `pnpm check:migrations`            | Fails on a data-losing statement without a preceding data-safety marker                                                                                 |
| `pnpm check:hooks`                 | Verifies the drift guard hooks                                                                                                                          |
| `pnpm check:secrets`               | Scans tracked files for known secret patterns                                                                                                           |
| `pnpm check:schema`                | Verifies the local schema equals the schema produced by the migrations                                                                                  |
| `pnpm check:changed`               | Fast check of files changed since `HEAD` (used by the Kiro hook)                                                                                        |
| `pnpm check`                       | Everything above except build, format, e2e, and live checks                                                                                             |
| `pnpm build`                       | Production build of the web app                                                                                                                         |

`pnpm test:db` and `pnpm check:schema` need `supabase start`. `DATABASE_URL` defaults to `postgresql://postgres:postgres@127.0.0.1:54322/postgres`. Set `DB_TESTS_REQUIRED=1` to make a skipped database test fail, as CI does. If Deno is missing, the Deno steps print `SKIPPED`.

### 10.2 Tests by level

| Level              | Where                                                                   | Notes                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Unit               | beside each module (`*.test.ts`)                                        | Domain rules, cache keys, retry policy, job transitions, validation                                                             |
| Contract           | `supabase/functions/research/testing/contracts/`                        | Every port implementation runs the same suite as its in-memory double                                                           |
| Agent and provider | `application/agents/`, `infra/providers/`                               | Deterministic fixtures and a scripted fake HTTP client. No network, no real Gemini or Tavily calls.                             |
| Database           | `supabase/tests/db/`                                                    | Constraints, RLS, privileges, concurrency, cache survival, store contracts                                                      |
| Property-based     | `evidence-integrity.property.test.ts`, `job-lifecycle.property.test.ts` | `fast-check`, only for evidence relationship integrity and job state transitions                                                |
| Web                | `apps/web/**/*.test.tsx`                                                | Components, proxy, accessibility, theme contrast, credential absence, static security                                           |
| End to end         | `e2e/`                                                                  | Research journey, export journey, registration and save, themes and motion, keyboard-only use, build output scanned for secrets |

The default suites need no credentials. `vitest.setup.mjs` removes credentials from the environment and blocks network access so a test cannot call a provider by accident.

### 10.3 Database migrations

Every schema change is a timestamp-ordered SQL file in `supabase/migrations/`. Merged migrations are never edited. Add a new one.

| Task                             | Command                         |
| -------------------------------- | ------------------------------- |
| Create a migration               | `supabase migration new <name>` |
| Apply pending migrations locally | `supabase migration up`         |
| Reset and replay everything      | `supabase db reset`             |
| Verify schema equals migrations  | `pnpm check:schema`             |
| Verify migration safety          | `pnpm check:migrations`         |
| Apply to the hosted project      | `supabase db push`              |

Migrations are deterministic and contain no secrets. A statement that can lose data (`DROP TABLE`, `DROP COLUMN`, a narrowing `ALTER COLUMN ... TYPE`, `TRUNCATE`, `DELETE` without `WHERE`) must be preceded by a marker, `-- data-safety: <backup|preserve> <description>`, with a non-empty description.

The worker schedule migration refers to its Vault secrets by name only and, when they are missing, skips scheduling with a notice. Sections 6.7 and 7.3 describe the one-time setup. A comment in that migration still points to `CONTRIBUTING.md`, which no longer exists. This README replaces it, and the file is left untouched because merged migrations are not edited.

### 10.4 Adding a prompt version

Each agent exports its versions from `prompts.ts` (for example `pain-hunter.discovery@1`). System instructions are constants built from no retrieved content or user input. To change a prompt or a generation parameter:

1. Edit the instruction text.
2. Increment the version suffix (`@1` to `@2`) in the same change, so the AI Analysis Cache separates old and new analyses.
3. If the output shape changed, change the schema in `schemas.ts` and its schema version together.
4. Update the agent tests and fixtures, then run `pnpm exec vitest run supabase/functions/research/application/agents`.

### 10.5 Dependencies

Dependencies are pinned by `pnpm-lock.yaml`. Before adding one, check that the platform or an existing dependency does not already cover the need.

| Dependency                                                            | Workspace         | Why                                                                        |
| --------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------- |
| `zod`                                                                 | contracts         | Runtime validation and inferred types. Runs on Node.js and Deno.           |
| `next`, `react`, `react-dom`                                          | web               | Framework and UI                                                           |
| `@problem-hunter/contracts`                                           | web               | Same schemas as the backend (`workspace:*`)                                |
| `@supabase/supabase-js`                                               | web, root (tests) | Auth, Realtime, and database test helpers. No other data-fetching library. |
| `lucide-react`                                                        | web               | The single icon source. ISC license, tree-shakeable inline SVG.            |
| `jsdom`, `@testing-library/react`, `@testing-library/dom`             | web               | Component tests                                                            |
| `typescript`, `eslint`, `@eslint/js`, `typescript-eslint`, `prettier` | root              | One shared toolchain                                                       |
| `vitest`                                                              | root              | Single Node.js test runner                                                 |
| `pg`, `@types/pg`                                                     | root              | Database tests and schema drift check. No ORM.                             |
| `fast-check`                                                          | root              | The two property-test areas only                                           |
| `@playwright/test`                                                    | root              | End-to-end journeys                                                        |

There is no UI kit, CSS framework, animation library, state library, Markdown library, ZIP library, date library, or analytics library. The ZIP writer is in `supabase/functions/research/domain/export/zip-writer.ts`.

### 10.6 Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests: install with the frozen lockfile, start a local Supabase database, run `pnpm check` with `DB_TESTS_REQUIRED=1`, install Chromium, and run `pnpm test:e2e`. The Kiro hook covers only edits the agent makes inside Kiro, so CI is the full gate.

---

## 11. Technical reference

### 11.1 Research Core layout

```text
supabase/functions/research/
├── domain/         # Entities, lifecycle, evidence rules, scores, export builders
├── application/    # Use cases, ports, facades, cache manager, agents, settings
├── infra/          # Supabase repositories, provider adapters, composition roots
├── testing/        # In-memory doubles, fixtures, contract suites
└── mod.ts          # Public surface imported by the Edge Function entry points
```

`supabase/functions/_shared/` holds the HTTP helpers common to the routes (CORS, JSON bodies, principal resolution, error mapping). The route directories contain only an `index.ts`, its tests, and a `deno.json` import map.

### 11.2 Providers, allow-list, and live checks

Adapters in `infra/providers/` validate every provider response with Zod, so callers never see a provider-specific field name. All provider requests go through the guarded HTTP client in `infra/providers/http-client.ts`. Its host allow-list has exactly four entries: `generativelanguage.googleapis.com`, `api.groq.com` (the optional fallback LLM), `api.tavily.com`, and `api.worldbank.org`. It requires HTTPS, does not follow redirects, applies timeouts, and caps the response size. Each credential is sent only to its own provider. Adding a host is an architectural decision. A future direct server-side fetch of external URLs would also require resolved-IP validation, redirect validation, and DNS rebinding protection (`.kiro/steering/security.md`, section 8).

`Source_Catalog` is exported read-only from `mod.ts`. Do not mutate it or copy its lists elsewhere. Adapter tests run with `pnpm vitest run supabase/functions/research`. `pnpm test:providers:live` is the only command that reaches the real providers.

### 11.3 Stage allotment

`domain/evidence/stage-allotment.ts` divides the scope limits among the eight stages by fixed integer weights (floor, then largest remainders). The sum never exceeds a limit. At the reference limits of 24 queries, 20 extractions, 16 analyses, and 40 sources (the table that the unit test asserts; the configured standard scope of 36 queries and 24 analyses scales each stage by the same weights):

| Stage                    | Queries | Extractions | Analyses | Sources |
| ------------------------ | ------- | ----------- | -------- | ------- |
| `audience_research`      | 4       | 0           | 1        | 6       |
| `pain_discovery`         | 6       | 6           | 3        | 10      |
| `pain_validation`        | 2       | 2           | 2        | 4       |
| `market_research`        | 6       | 6           | 3        | 12      |
| `market_gap_analysis`    | 2       | 0           | 1        | 2       |
| `opportunity_generation` | 0       | 0           | 2        | 0       |
| `opportunity_evaluation` | 0       | 0           | 1        | 0       |
| `evidence_audit`         | 2       | 4           | 2        | 2       |
| Reserve                  | 2       | 2           | 1        | 4       |

Handlers use the Reserve only for the economic data call and for one bounded follow-up in `pain_discovery`, `market_research`, and `evidence_audit`. A handler never takes the last Reserve unit.

### 11.4 Database invariants

- A claim may have `audit_status = 'verified'` only while it has a `supports` link to an evidence record whose excerpt came from extracted content and whose source is `accessible`. A deferred constraint trigger checks this at commit.
- `claims.audit_status`, `sources.accessibility_status`, and `opportunity_audits` change only inside SQL functions that set the transaction-local flag `ph.status_write`. This guards against accidental writes. The authorization boundary is that no client role can execute those functions.
- New tables have RLS enabled and no client policy. Only `service_role` reads and writes them, through `SECURITY INVOKER` functions. Read functions are `STABLE`.
- Cache tables are separate from evidence tables. Invalidation never touches evidence.

### 11.5 Opportunity scores

Eight integer scores from 0 to 100, or null, are computed by fixed heuristics in `domain/evidence/scores.ts`: `frequency`, `pain_intensity`, `existing_spending`, `willingness_to_pay`, `market_size`, `competition`, `accessibility`, `feasibility`. `competition` is the only dimension where a higher value is less favorable. `existing_spending` and `willingness_to_pay` stay null unless a linked claim has commercial supporting evidence. Complaints alone never imply willingness to pay. Every response labels the scores as AI estimates.

### 11.6 Web application

- Pages: `/`, `/discover`, `/library`, `/reset-password`, `/research/<sessionId>` (progress, then results), and below it `pain-points`, `market`, `opportunities`, `evidence`, and `opportunities/<opportunityId>` with `/specification`.
- All data requests start in the browser and go through the Credential_Proxy. There is no Server Action, and no server component or layout reads cookies, headers, or the user session.
- The proxy forwards only allow-listed route names, each route's listed query parameters, a fixed set of headers, and bounded JSON bodies. Any other name returns `404` with no upstream call. Requests must be same-origin (`Sec-Fetch-Site`, with an `Origin` fallback). Upstream calls time out after 14 seconds (29 for downloads) and responses are capped at 2 MiB.
- The anonymous credential cookie `ph_anon` is set only from a `research-create` response and cleared on `AUTHENTICATION_REQUIRED`, on `ANONYMOUS_ACCESS_EXPIRED` from `research-save`, and by `credential-clear`. A registered user's access token stays in the supabase-js session and is forwarded in the `Authorization` header only. Non-secret ownership hints (session id, kind, expiry) live in `localStorage` and authorize nothing.
- Design tokens are in `apps/web/app/tokens.css`. Both the light and dark themes define the same custom properties, so components never branch on the theme. The theme follows the system preference until the visitor chooses one, and an inline bootstrap script sets it before first paint. Motion respects `prefers-reduced-motion`. Add colors as tokens in both themes, never as literals.
- Interface text is plain English, calm, precise, and honest about uncertainty. Every empty, error, and limit state says what happened and gives one next step. Fixed messages are authored in the web app and never built from server text or retrieved content.

### 11.7 Export limits

Each delivered opportunity file or Kiro archive counts once per owner, export period, session, opportunity, and kind. Repeating the same download in the same period is allowed and not counted again. A new combination over the limit returns `429 LIMIT_EXCEEDED` with `Retry-After` and delivers nothing. JSON previews, failed requests, and requests that fail validation or ownership count nothing. The count is recorded after the document is built and validated and before delivery. Reference limits are 10 per period for a visitor and 50 for a registered user, over 86400 seconds, with documents up to 262144 bytes. Both export routes build documents only from persisted research, validate them against their schemas, and include no excerpts or extracted content.

### 11.8 Theme bootstrap script hash

The web app renders an inline script in `<head>` that sets the theme before first paint (`apps/web/components/theme/theme-bootstrap-script.ts`). Its SHA-256 is recorded here so that any change is deliberate. When you edit the script, update this value. `apps/web/theme-bootstrap-hash.test.ts` fails otherwise.

```text
THEME_BOOTSTRAP_SCRIPT_SHA256=sha256-GWEa0fw3az8zx9QkYC0jBCW9FDUvoPnAxMtSt76Ings=
```

---

## 12. Contributing

1. Read the steering files in `.kiro/steering/` and the spec that owns the area you change.
2. Keep to the layer rules and dependency boundaries in sections 2 and 4. Do not add abstractions, packages, or providers without a concrete need, and do not add anything listed as a restriction in `tech-stack.md`.
3. Add tests for new business rules, validation boundaries, and failure scenarios. The default suite must pass without provider credentials.
4. Any change to the hosted Supabase project must exist as a file in `supabase/migrations/` or `supabase/functions/`. Secrets are recorded in `.env.example` by name only.
5. Run `pnpm check` before opening a pull request. It must pass type checking, linting, formatting, unit and contract tests, database tests, migration safety, the hook guard, the secret scan, and the schema drift check. CI also runs `pnpm test:e2e`.
6. Never commit real secrets. Never give a server secret a `NEXT_PUBLIC_` prefix.

## 13. Documentation map and license

- [`doc/spec-project.md`](doc/spec-project.md): the executive document and technical specification.
- [`doc/deployment.md`](doc/deployment.md): deployment runbook, advisor findings, and the recorded deployment check.
- [`.kiro/steering/`](.kiro/steering/): product, architecture, stack, structure, coding, security, and testing guidelines.
- [`.kiro/specs/`](.kiro/specs/): the six specs with requirements, design, and tasks.
- [`.env.example`](.env.example): every environment variable with a safe placeholder.

Released under the MIT License. See [`LICENSE`](LICENSE).
