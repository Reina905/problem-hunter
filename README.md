# Problem Hunter

**Research the audience. Discover the pain. Understand the market. Build the solution.**

Problem Hunter is an open-source, AI-powered market intelligence platform that helps entrepreneurs discover business opportunities by investigating real problems experienced by people. Four specialized agents (Pain Hunter, Market Hunter, Opportunity Architect, and Evidence Auditor) run an eight-stage research process that identifies recurring pain points, investigates existing solutions, and generates business opportunities. Every finding links back to the claims, evidence, and sources that support it. The methodology is problem-first: evidence before ideas.

The full product and technical specification is in [`doc/spec-project.md`](doc/spec-project.md).

## Prerequisites

| Tool                                                 | Version                               |
| ---------------------------------------------------- | ------------------------------------- |
| [Node.js](https://nodejs.org/)                       | 22 or later                           |
| [pnpm](https://pnpm.io/)                             | 10.33.0 or later (pinned by the repo) |
| [Deno](https://deno.com/)                            | 2.x (Supabase Edge Functions runtime) |
| [Docker](https://www.docker.com/)                    | Current stable (runs local Supabase)  |
| [Supabase CLI](https://supabase.com/docs/guides/cli) | Current stable                        |

## Getting started

```bash
git clone <repository-url> problem-hunter
cd problem-hunter
pnpm install
cp .env.example .env.local
supabase start
pnpm --filter @problem-hunter/web dev
```

The web application runs at <http://localhost:3000>. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full setup, scripts, repository layout, migration workflow, and contribution rules.

## Documentation

- [`CONTRIBUTING.md`](CONTRIBUTING.md): setup, commands, structure, and contribution rules.
- [`doc/spec-project.md`](doc/spec-project.md): product and technical specification.
- [`.kiro/steering/`](.kiro/steering/): architecture, coding, security, and testing guidelines.

## License

See [`LICENSE`](LICENSE).
