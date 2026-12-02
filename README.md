# Problem Hunter

**AI-powered market intelligence platform.**

Problem Hunter is an open-source platform that helps entrepreneurs discover business opportunities by investigating real problems experienced by people. It researches specific audiences, identifies recurring pain points, investigates existing solutions, and generates opportunities supported by traceable evidence.

Unlike conventional AI idea generators, Problem Hunter follows a **problem-first research methodology** — evidence before ideas, problems before solutions.

> Research the audience. Discover the pain. Understand the market. Build the solution.

## How It Works

Problem Hunter uses four specialized AI agents that run a structured eight-stage research pipeline:

| Agent                     | Responsibility                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------ |
| **Pain Hunter**           | Discovers recurring problems, frustrations, and unmet needs                          |
| **Market Hunter**         | Investigates competitors, pricing, and documented market limitations                 |
| **Opportunity Architect** | Transforms researched problems into differentiated business opportunities            |
| **Evidence Auditor**      | Verifies claims, identifies contradictions, and distinguishes facts from assumptions |

Every finding is linked to its supporting evidence so you can trace conclusions back to their sources.

## Tech Stack

| Technology    | Responsibility                                                       |
| ------------- | -------------------------------------------------------------------- |
| TypeScript    | Primary programming language                                         |
| Next.js       | Web application framework (App Router)                               |
| React         | User interface                                                       |
| pnpm          | Package manager and monorepo workspaces                              |
| Supabase      | Managed backend platform (database, auth, queues, realtime, storage) |
| PostgreSQL    | Primary relational database and persistent cache storage             |
| Deno          | Runtime environment for Supabase Edge Functions                      |
| Zod           | Runtime validation and shared contracts                              |
| Google Gemini | AI-powered research and analysis                                     |
| Tavily        | Web search and content extraction                                    |
| Vercel        | Web application deployment                                           |

## Prerequisites

| Tool                                                 | Minimum Version |
| ---------------------------------------------------- | --------------- |
| [Node.js](https://nodejs.org/)                       | 20              |
| [pnpm](https://pnpm.io/)                             | 9               |
| [Supabase CLI](https://supabase.com/docs/guides/cli) | latest stable   |

## Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/your-org/problem-hunter.git
cd problem-hunter

# 2. Install dependencies
pnpm install

# 3. Configure environment variables
cp .env.example .env.local
# Open .env.local and fill in your Supabase project URL, anon key,
# and any private credentials (Gemini, Tavily, service role key).

# 4. Start local Supabase services (requires Docker)
supabase start

# 5. Start the Next.js development server
pnpm --filter @problem-hunter/web dev

# 6. Verify your setup by running the test suite
pnpm -r test:run
```

The Next.js app runs at [http://localhost:3000](http://localhost:3000) by default.

## Repository Structure

```
problem-hunter/
├── apps/
│   └── web/                    # Next.js frontend application
│       ├── app/                # App Router: layouts, pages, routes
│       ├── components/         # Reusable presentation components
│       ├── features/           # User-facing product capabilities
│       ├── hooks/              # Reusable React hooks
│       └── lib/                # Frontend integrations and utilities
│
├── packages/
│   └── contracts/              # Shared Zod schemas and TypeScript contracts
│                               # (used by both frontend and backend)
│
├── supabase/
│   ├── functions/              # Supabase Edge Functions (Deno runtime)
│   │   ├── _shared/            # Code shared between Edge Functions
│   │   └── health/             # Health check endpoint
│   ├── migrations/             # Version-controlled PostgreSQL migrations
│   └── config.toml             # Local Supabase project configuration
│
├── .kiro/                      # Kiro AI development configuration
│   ├── steering/               # Persistent project guidelines
│   ├── specs/                  # Feature specifications and task plans
│   └── hooks/                  # Automated development workflows
│
├── docs/                       # Additional technical documentation
├── .env.example                # Environment variable documentation
└── pnpm-workspace.yaml         # pnpm workspace configuration
```

## Available Scripts

Run these from the repository root:

| Script       | Command          | Description                                       |
| ------------ | ---------------- | ------------------------------------------------- |
| Test (watch) | `pnpm test`      | Run tests in watch mode across all packages       |
| Test (once)  | `pnpm test:run`  | Run all tests once and exit                       |
| Type check   | `pnpm typecheck` | Verify TypeScript compilation across all packages |
| Lint         | `pnpm lint`      | Run ESLint across all packages                    |
| Format       | `pnpm format`    | Apply Prettier formatting across all packages     |

To run scripts for a single package:

```bash
pnpm --filter @problem-hunter/contracts test:run
```

## Environment Variables

Copy `.env.example` to `.env.local` and fill in your values. Never commit `.env.local`.

| Variable                        | Visibility                     | Description                                             |
| ------------------------------- | ------------------------------ | ------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Public (browser-safe)          | Supabase project URL                                    |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public (browser-safe)          | Supabase anonymous key                                  |
| `SUPABASE_SERVICE_ROLE_KEY`     | **Private** (server-side only) | Supabase service role key — never expose to the browser |
| `GEMINI_API_KEY`                | **Private** (server-side only) | Google Gemini API key for AI agents                     |
| `TAVILY_API_KEY`                | **Private** (server-side only) | Tavily API key for web search                           |

Variables without the `NEXT_PUBLIC_` prefix are only accessible to server-side execution environments (Supabase Edge Functions). Never assign private credentials to `NEXT_PUBLIC_` variables.

## Further Reading

- [`.kiro/steering/`](.kiro/steering/) — Architecture, coding standards, security, and testing guidelines
- [`.kiro/specs/`](.kiro/specs/) — Feature specifications and implementation plans
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — How to contribute: branching, commits, testing, and definition of done
- [Supabase documentation](https://supabase.com/docs)
- [Next.js documentation](https://nextjs.org/docs)

## License

[MIT](LICENSE)
