# Design Document

## Overview

Foundation establishes the technical base for Problem Hunter: a pnpm workspace monorepo containing a minimal Next.js application shell, a shared Zod contracts package that runs identically on Node.js and Deno, a Supabase backend structure with the complete initial PostgreSQL schema (RLS enabled, deny-by-default), a minimal Health Edge Function that proves the contracts package works across runtimes, a strict TypeScript/lint/format/test toolchain, environment and secrets management, the three Supabase drift-guard Kiro hooks (plus the changed-files quality hook, which the guard allows), and contributor documentation.

Foundation deliberately excludes business logic: no research orchestration, no provider adapters, no cache logic, no agent logic, and no RLS *policies* (only RLS being *enabled* with no permissive policy, which is itself the deny-by-default posture). Those are the responsibility of Specs 02–07, per `.kiro/steering/spec-roadmap.md`.

Design goals, in priority order:

1. **Reproducibility** — any contributor can reach a working local state by following the Contributor_Guide.
2. **Secure defaults** — RLS deny-by-default, no secrets committed, server secrets never reachable from the browser bundle.
3. **Minimalism** — only the directories, dependencies, and tools that Foundation's own requirements need (`.kiro/steering/project-structure.md` §10, `.kiro/steering/tech-stack.md` §13).
4. **Verifiability** — every acceptance criterion in `requirements.md` maps to an automated Quality_Check that runs without external provider credentials (`.kiro/steering/testing.md` §14).

## Architecture

### Repository layout

Foundation creates exactly the subset of the structure in `.kiro/steering/project-structure.md` §2 that its own requirements need:

```
problem-hunter/
├── .kiro/
│   ├── steering/            (pre-existing)
│   ├── specs/foundation/    (this spec)
│   └── hooks/               (3 drift-guard hooks, pre-existing)
├── apps/
│   └── web/                 # Next.js App Router shell
│       ├── app/
│       ├── lib/
│       └── public/
├── packages/
│   └── contracts/           # Zod schemas + inferred types, Node+Deno compatible
│       └── src/
├── supabase/
│   ├── config.toml
│   ├── migrations/
│   │   └── <timestamp>_initial_schema.sql
│   └── functions/
│       └── health/
│           └── index.ts
├── doc/
│   └── spec-project.md      (pre-existing)
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── tsconfig.base.json
├── CONTRIBUTING.md
├── LICENSE                  (pre-existing)
└── README.md
```

`components/`, `features/`, and `hooks/` under `apps/web` (Req 3.2) are created only once a file is needed there; Foundation's minimal page does not require them.

### Layering (per `architecture.md`)

Foundation has no Domain or Application layer yet — those arrive in Spec 02. What Foundation builds maps onto the architecture's outer layers only:

| Steering layer | Foundation deliverable |
|---|---|
| Presentation | `apps/web` minimal page; `health` Edge Function |
| Infrastructure | Supabase config, migrations, RLS posture |
| Shared contracts (cross-cutting) | `packages/contracts` |

The Health_Function deliberately contains no Application/Domain logic — it only validates its own response against a Contracts_Package schema, which is why it is classified as Presentation-only plumbing, consistent with `architecture.md` §2 ("Presentation must not contain business logic").

### Monorepo dependency graph

```mermaid
graph LR
    web["apps/web (Next.js)"] --> contracts["packages/contracts (Zod)"]
    health["supabase/functions/health (Deno)"] --> contracts
    contracts --> zod["zod (only runtime dep)"]
```

No edge exists from `contracts` back into `web` or `supabase/functions`, and no edge exists between `web` and `supabase/functions` directly (enforced by Requirement 3.5 and 5.7). This is verified at review time by inspecting each workspace's `package.json` dependencies (Requirement 8.5) rather than by a runtime check, since it is a structural property of the committed manifests.

### Toolchain decision

One tool per responsibility (Requirement 10.1), matching `.kiro/steering/tech-stack.md` §9 and `testing.md` §15:

| Responsibility | Tool | Rationale |
|---|---|---|
| Type checking | TypeScript (`tsc --noEmit`) | Already the project language; no alternative needed. |
| Linting | ESLint, flat config, one shared root config | Standard for TS/Next.js; `@typescript-eslint` enforces no-explicit-any and no-unused-vars (Req 2.5). |
| Formatting | Prettier, one shared root config | Avoids ESLint/Prettier rule overlap. |
| Node.js unit/contract tests | Vitest | Fast, native ESM/TS support, works for `apps/web` and `packages/contracts` without a compile step. |
| Deno Edge Function tests | `deno test` (built into Deno) | Edge Functions run on Deno; introducing a second Node-based runner for them would violate the Deno/Node compatibility caution in `tech-stack.md` §11. |
| Database tests | Vitest + `pg` against local Supabase Postgres | Reuses the Node test runner; no new dependency. |

No property-based testing library is added (Requirement 10.6, `testing.md` §12): Foundation's testable surfaces (schema round-trips over an 11-value enum, RLS deny-by-default over a fixed 20-table list, migration-safety detection over 5 enumerated statement types) are all over small, fully-enumerable spaces, not the two steering-designated PBT areas (evidence relationship integrity, job state transitions), which belong to later specs.

### Migration and RLS strategy

The first migration file creates the complete Initial_Schema (20 tables) in one pass:

1. Tables, columns, constraints (PK, FK, UNIQUE, CHECK) — §14.2/14.3 of `spec-project.md` plus columns derived from §8, §11, §12.
2. An `updated_at` trigger function applied to every table that has an `updated_at` column.
3. `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on all 20 tables, with **no policies**.
4. `REVOKE ALL ON <internal_table> FROM anon, authenticated` for the four Cache_Tables, `research_jobs`, and `agent_runs`.
5. `ALTER DEFAULT PRIVILEGES ... REVOKE ... FROM anon` for the schema, so future tables added by later migrations do not accidentally inherit grants.

This single-migration approach is chosen over splitting into per-table migrations because Requirement 8 treats the Initial_Schema as one atomic structural unit with cross-table invariants (e.g., Cache_Tables must never reference Evidence_Tables); one file keeps that invariant easy to review and test as a unit. Later specs add their own migrations for policies and business logic — Foundation's migration is never edited after being merged (append-only migration history, implied by `project-structure.md` §5).

### Data-safety marker mechanism

The `Migration_Safety_Check` is a small Node script (`scripts/check-migration-safety.ts`, run via a root script) that:

1. Globs `supabase/migrations/*.sql`.
2. Scans line-by-line with a regex set for each `Data_Losing_Statement` type (`DROP TABLE`, `DROP COLUMN`, narrowing `ALTER COLUMN ... TYPE`, `TRUNCATE`, `DELETE` without `WHERE`).
3. For each match, checks whether one of the immediately preceding non-blank comment lines matches `-- data-safety: (backup|preserve) .+`.
4. Exits non-zero printing `<file>: <statement type> at line <n> has no data-safety marker` for the first unmarked match (and continues scanning to report all of them).

Because Foundation's own initial migration contains no `ALTER`/`DROP`/`TRUNCATE` (it only creates), this check has nothing to flag yet; its tests use fixture migration files under `scripts/__fixtures__/`, not the real migration, so the check's own test suite is independent of future migrations' content.

### Environment validation strategy

A Zod schema (in `packages/contracts`, since both `apps/web`'s server-side code and future Edge Functions will read environment configuration, and the schema itself has no Node/Deno-incompatible dependency) validates the backend environment object at process start. On failure, the validator throws an `EnvValidationError` whose message names the offending variable(s) but never includes `process.env` values, satisfying Requirement 9.8 without needing a redaction step for the happy path (the value is simply never interpolated into the message).

### Drift-guard hooks

The three hooks already present in `.kiro/hooks/` (`supabase-drift-session-check.json`, `supabase-drift-after-cloud-change.json`, `supabase-block-ddl-via-sql.json`) satisfy Requirement 12.1 and the Guarded_State definition. The guard checks these three file names; other hook files, such as `quality-on-save.json`, are allowed and not inspected. Foundation's `Hook_Guard_Check` (a Vitest unit test, not a Kiro hook itself) reads `.kiro/hooks/*.json`, parses each as JSON, and asserts:

- Exactly 3 files exist in the directory.
- Each parses as valid JSON matching the hook schema shape (`version`, `hooks[]` with `name`, `trigger`, `action.type`).
- None has a top-level `"enabled": false` (absence of the field means enabled, matching the hook tool's own default).

## Components and Interfaces

### `packages/contracts`

Single entry point `packages/contracts/src/index.ts` re-exporting named schemas/types. No default export, no deep imports expected by consumers (Requirement 4.7).

```typescript
// packages/contracts/src/session-status.ts
export const SessionStatusSchema = z.enum([
  "pending",
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
  "completed",
  "failed",
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
```

```typescript
// packages/contracts/src/api-error.ts
export const ApiErrorSchema = z.object({
  code: z.string().min(1),      // machine-readable, e.g. "VALIDATION_FAILED"
  message: z.string().min(1),   // user-safe, no stack traces or internals
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
```

```typescript
// packages/contracts/src/health.ts
export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("problem-hunter-health"),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
```

```typescript
// packages/contracts/src/env.ts
export const BackendEnvSchema = z.object({
  LLM_PROVIDER: z.literal("gemini"),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  SEARCH_PROVIDER: z.literal("tavily"),
  SEARCH_API_KEY: z.string().min(1),
  CACHE_ENABLED: z.coerce.boolean(),
  SEARCH_CACHE_TTL: z.coerce.number().int().positive(),
  EXTRACTION_CACHE_TTL: z.coerce.number().int().positive(),
  AI_CACHE_TTL: z.coerce.number().int().positive(),
  CACHE_REFRESH_ENABLED: z.coerce.boolean(),
  CACHE_MAX_ENTRIES: z.coerce.number().int().positive(),
});
export type BackendEnv = z.infer<typeof BackendEnvSchema>;

export function parseBackendEnv(raw: Record<string, string | undefined>): BackendEnv {
  const result = BackendEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = result.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid backend environment configuration for: ${names}`);
  }
  return result.data;
}
```

`package.json` for `packages/contracts` declares `zod` as the sole `dependency`; no `devDependencies` that would be imported at runtime (Requirement 4.2–4.3).

### `apps/web`

- `app/layout.tsx`, `app/page.tsx` — minimal server component rendering "Problem Hunter" (Requirement 3.3).
- `app/middleware.ts` (or `next.config.ts` `headers()`) — sets `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` on every route (Requirement 3.7). `next.config.ts` `headers()` is preferred over middleware because it is declarative, applies to static assets too, and avoids running JS on every request.
- `lib/env.ts` — a thin wrapper that imports `BackendEnvSchema` from contracts for any server-only code path; nothing under `apps/web` reads a Server_Secret from a client component (Requirement 3.6, 14.2).

`apps/web/package.json` depends on `@problem-hunter/contracts` via the pnpm workspace protocol (`workspace:*`).

### `supabase/functions/health`

```typescript
// supabase/functions/health/index.ts
import { HealthResponseSchema, ApiErrorSchema } from "@problem-hunter/contracts";

Deno.serve((req) => {
  if (req.method === "OPTIONS") return corsPreflightResponse(req);
  if (req.method !== "GET") {
    const error = ApiErrorSchema.parse({
      code: "METHOD_NOT_ALLOWED",
      message: "Only GET is supported.",
    });
    return jsonResponse(error, 405, req);
  }
  const body = HealthResponseSchema.parse({
    status: "ok",
    service: "problem-hunter-health",
    timestamp: new Date().toISOString(),
  });
  return jsonResponse(body, 200, req);
});
```

CORS allow-list is read from an environment variable (e.g. `ALLOWED_ORIGINS`), never wildcarded, and is not treated as an authorization control (Requirement 6.5). The function performs no provider calls and no database access, so its execution time is bounded by construction (Requirement 6.6).

Deno resolves `@problem-hunter/contracts` through an import map (`deno.json` import map or a relative path into `packages/contracts/src`), since Deno cannot resolve a pnpm workspace `node_modules` symlink the way Node does; this is the one concrete cross-runtime compatibility point the design must get right (Requirement 4.8).

### Quality_Check scripts (root `package.json`)

| Script | Command (conceptual) |
|---|---|
| `typecheck` | `tsc -b --noEmit` across workspaces with project references, plus `deno check` for `supabase/functions` |
| `lint` | `eslint .` |
| `format:check` | `prettier --check .` |
| `test` | `vitest run` (Node workspaces) + `deno test` (Edge Functions) |
| `test:db` | Vitest project gated by the Database_Target_Classifier (see below) |
| `check:migrations` | runs Migration_Safety_Check script |
| `check:hooks` | runs Hook_Guard_Check (also exercised as a Vitest test) |
| `check:secrets` | runs a secret-pattern scan over `git ls-files` |
| `check` | runs all of the above, aggregate (Requirement 10.7, 12.7) |

### Database_Target_Classifier

```typescript
// supabase or scripts shared module
type DbTarget = "local" | "isolated" | "hosted" | "unrecognized";

function classifyDatabaseUrl(url: string | undefined): DbTarget {
  if (!url) return "unrecognized";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "unrecognized";
  }
  const host = parsed.hostname;
  if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".supabase.local")) {
    return "local";
  }
  if (host.includes("test") || host.includes("isolated")) {
    return "isolated";
  }
  if (host.endsWith(".supabase.co") || host.endsWith(".supabase.com")) {
    return "hosted";
  }
  return "unrecognized";
}
```

Database tests call `classifyDatabaseUrl(process.env.DATABASE_URL)` in a Vitest `beforeAll`/setup file and throw (failing the run with a non-zero exit) unless the result is `"local"` or `"isolated"` (Requirement 11.9–11.10).

## Data Models

The Initial_Schema (20 tables) is defined entirely in the first migration; Foundation does not define TypeScript row types for it beyond what Requirement 4 already covers (`SessionStatus`, `ApiError`, `HealthResponse`) — generating full row types from the live schema is a later-spec/tooling concern (`supabase gen types`), not a Foundation contract.

Column derivation per table, summarized from `spec-project.md` §14 and the cross-references in Requirement 8:

| Table | Key columns (beyond id/timestamps) | FK target |
|---|---|---|
| `research_sessions` | `user_id`, `anonymous_session_id`, `audience`, `region`, `industry`, `languages[]`, `status` (CHECK: 11 values), `is_saved` default false | `auth.users`, `anonymous_sessions` |
| `anonymous_sessions` | `credential_hash`, `expires_at` | — |
| `research_jobs` | `research_session_id`, `stage`, `state` (CHECK: Job_State) | `research_sessions` |
| `sources` | `research_session_id`, `url`, `canonical_url`, `source_type` | `research_sessions` |
| `evidence_records` | `source_id`, `excerpt`, `content_hash` | `sources` |
| `claims` | `research_session_id`, `statement`, `audit_status` (CHECK: Audit_Status) | `research_sessions` |
| `pain_points` | `research_session_id`, `title`, `description` | `research_sessions` |
| `pain_point_evidence` | `pain_point_id`, `evidence_record_id` | `pain_points`, `evidence_records` |
| `competitors` | `research_session_id`, `name` | `research_sessions` |
| `market_analyses` | `research_session_id`, `pain_point_id` | `research_sessions`, `pain_points` |
| `market_gaps` | `research_session_id` | `research_sessions` |
| `business_opportunities` | `research_session_id`, `pain_point_id` | `research_sessions`, `pain_points` |
| `opportunity_claims` | `business_opportunity_id`, `claim_id` | `business_opportunities`, `claims` |
| `opportunity_scores` | `business_opportunity_id`, dimension columns | `business_opportunities` |
| `opportunity_audits` | `business_opportunity_id`, `audit_status` (CHECK: Audit_Status) | `business_opportunities` |
| `agent_runs` | `research_session_id`, `agent_type` | `research_sessions` |
| `search_cache` | `cache_key` (UNIQUE), `query`, `provider`, `response`, `expires_at`, `hit_count` default 0 | — |
| `extraction_cache` | `canonical_url`, `provider` (UNIQUE pair), `extracted_content`, `content_hash`, `expires_at`, `hit_count` default 0 | — |
| `ai_analysis_cache` | `cache_key` (UNIQUE), `agent_type`, `model`, `prompt_version`, `result`, `expires_at`, `hit_count` default 0 | — |
| `cache_locks` | `cache_key` (UNIQUE), `lock_owner`, `expires_at` | — |

`research_sessions` enforces `CHECK ((user_id IS NOT NULL) OR (anonymous_session_id IS NOT NULL))` (Requirement 8.7). No Cache_Table has an FK into an Evidence_Table (`sources`, `evidence_records`, `claims`, `pain_point_evidence`, `opportunity_claims`, `opportunity_audits`), and vice versa (Requirement 8.14), which is what makes the "delete all cache rows, evidence survives" invariant structurally guaranteed rather than just behaviorally tested.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Per `.kiro/steering/testing.md` §12, Foundation does not add a property-based testing dependency, and PBT is reserved for evidence relationship integrity and job state transitions in later specs. The properties below are still universally quantified as required by this workflow, but — per the prework analysis — every one of them ranges over a small, fully enumerable space (11 status values, 20 tables × 2 roles, 5 statement types, a handful of documented env variables, 3 hook files). They are therefore implemented as conventional exhaustive/parametrized unit or integration tests that iterate over the full enumerated domain, not as randomized generative tests, and no PBT library is introduced.

### Property 1: Session status round-trip

*For all* values `s` in the eleven-member `SessionStatus` enum, parsing `s`, serializing the parsed value to JSON, and parsing the JSON again SHALL produce a value deeply equal to `s`.

**Validates: Requirements 4.4, 4.10**

### Property 2: RLS deny-by-default across the Initial Schema

*For all* tables `t` in the twenty-table Initial_Schema and *for all* roles `r` in `{anon, authenticated}`, attempting a `SELECT` or `INSERT` against `t` as `r` SHALL either return zero rows or be rejected by the database.

**Validates: Requirements 8.16, 8.17, 8.18, 8.21, 8.22**

### Property 3: Cache deletion preserves evidence

*For all* seeded states of the database containing at least one row in every Evidence_Table (`sources`, `evidence_records`, `claims`, `pain_point_evidence`, `opportunity_claims`, `opportunity_audits`) and every Cache_Table, deleting all rows from every Cache_Table SHALL leave the row count of every Evidence_Table unchanged.

**Validates: Requirements 8.14, 8.24**

### Property 4: Migration safety marker detection

*For all* statement types `d` in `{DROP TABLE, DROP COLUMN, narrowing ALTER COLUMN TYPE, TRUNCATE, unguarded DELETE}`, a migration fixture containing an instance of `d` SHALL fail the Migration_Safety_Check when no preceding Data_Safety_Marker with a non-empty description is present, and SHALL pass when a valid marker precedes it.

**Validates: Requirements 7.6, 7.9, 7.11**

### Property 5: Backend environment validation names the failure without leaking values

*For all* required backend environment variables `v`, a configuration where `v` is missing or malformed (and every other variable is valid) SHALL fail validation with an error whose message contains the name of `v` and does not contain the attempted value of `v` or of any other variable.

**Validates: Requirements 9.7, 9.8**

### Property 6: Database target classification is total and conservative

*For all* strings `u` presented as a candidate database URL, `classifyDatabaseUrl(u)` SHALL return exactly one of `local`, `isolated`, `hosted`, `unrecognized`; and *for all* `u` not classified as `local` or `isolated`, the database test suite SHALL refuse to run against `u`.

**Validates: Requirements 11.9, 11.10, 11.11**

### Property 7: Hook guard completeness

*For all* states of `.kiro/hooks/` containing the three named Drift_Guard_Hook files, each present, parseable, and not explicitly disabled, the Hook_Guard_Check SHALL pass; for a state with a missing hook, a malformed hook, or a disabled hook among the named files, the Hook_Guard_Check SHALL fail and name the offending file and condition.

**Validates: Requirements 12.1, 12.5, 12.6, 12.8**

### Reflection on Property Redundancy

- Property 2 (RLS deny-by-default) subsumes what would otherwise be separate properties for "anon cannot read" and "authenticated cannot read" and for "SELECT" vs "INSERT" — all four combinations are one property parametrized over role and operation, per the "combine properties checking different fields of the same invariant" guidance.
- Property 3 is kept separate from Property 2 because it is a cross-table *relationship* invariant (cache vs. evidence independence), not a per-table access-control invariant; collapsing them would hide the distinct architectural rule in `architecture.md` §5 that cache and evidence must stay decoupled.
- Properties 4, 5, and 7 all follow the same shape ("for each case in an enumerated set of failure modes, with/without the mitigating marker/value/file, assert pass/fail") but test three unrelated subsystems (migration scanning, env parsing, hook configuration) with no shared invariant, so they are kept as three properties rather than merged.
- No property is written for Requirement 4.11 (validation errors don't echo full input) as a universal property; it is covered by Property 5's narrower, already-universal env-specific statement plus a couple of representative edge-case unit tests for the generic Contracts_Package validators, since "any invalid input to any schema" is not a single well-typed domain to quantify over without a generator (and Foundation adds no generator library).

## Error Handling

Foundation establishes the error-handling conventions that later specs build on, scoped to what it ships:

- **Contracts_Package validation errors**: `safeParse` is used at every boundary (env parsing, Health_Function request/response). Raw Zod issues are never returned to a caller; they are reduced to the `ApiErrorSchema` shape (`code`, `message`) before leaving a boundary, per `.kiro/steering/coding-standards.md` §7 and §12.
- **Health_Function**: the only two outcomes are `200` (valid request, valid response) and `405` (wrong method). Any unexpected internal failure (e.g., the outgoing response fails its own schema validation) results in a generic `500` with a fixed `ApiError` body (`code: "INTERNAL_ERROR"`), never a stack trace (Requirement 6.4, 14.3).
- **Environment validation failures**: thrown as a plain `Error` with a variable-name-only message at process start, intentionally crashing startup rather than running with partial configuration (fail-fast, fail-safe).
- **Migration_Safety_Check / Hook_Guard_Check / secret scan**: each is a standalone script that prints a specific, actionable line (file + rule/condition) to stderr and exits non-zero; they never throw uncaught stack traces as their primary output, so CI logs stay readable (Requirement 7.9, 12.6).
- **Database tests**: the Database_Target_Classifier gate runs in a `beforeAll` that throws synchronously before any test body executes if the target is not `local`/`isolated`, so a misconfigured `DATABASE_URL` cannot accidentally run destructive tests against a hosted project (Requirement 11.10, and `.kiro/steering/testing.md` §14 "never execute destructive tests against production").

## Testing Strategy

### Unit tests (Vitest, `packages/contracts` and root `scripts/`)

- `SessionStatusSchema`: valid/invalid examples, including the round-trip exhaustive test (Property 1).
- `ApiErrorSchema`, `HealthResponseSchema`: valid/invalid shape examples.
- `BackendEnvSchema` / `parseBackendEnv`: one fully valid fixture; parametrized per-variable missing/malformed cases (Property 5).
- `classifyDatabaseUrl`: local, isolated, hosted, unrecognized, malformed, missing (Property 6).
- Migration_Safety_Check: parametrized fixtures per statement type × marker presence × empty-description marker × safe-only migration (Property 4).
- Hook_Guard_Check: guarded state, missing hook, malformed hook, disabled hook, unrelated extra hook allowed (Property 7).
- Secret-pattern scan: fixture file with a fake key pattern must fail; a clean fixture must pass.
- No-PBT-dependency check: asserts no known PBT package names appear in any workspace `package.json`.

### Contract tests (Vitest)

- Round-trip property for `SessionStatus` (also listed under unit tests; it is simultaneously a contract test per `testing.md` §3.3, since it protects the frontend/backend shared contract).
- `apps/web` build-time import of `@problem-hunter/contracts` resolves and type-checks (compile-time contract check, run as part of `typecheck`).

### Integration tests

- **Deno tests for `health`**: GET success against `HealthResponseSchema`; non-GET returns 405 against `ApiErrorSchema`; no Server_Secret appears in any response body.
- **Database tests** (gated by Database_Target_Classifier, local/isolated only):
  - All 20 tables exist with a primary key after running migrations from empty (Requirement 7.2, 8.3).
  - FK relationships from Requirement 8.4–8.6 reject orphaned inserts.
  - CHECK constraints for `status`, `state`, and the two `audit_status` columns reject out-of-range values.
  - Cache key uniqueness constraints reject duplicates (search, AI analysis, locks by `cache_key`; extraction by `(canonical_url, provider)`).
  - RLS deny-by-default matrix across all 20 tables × {anon, authenticated} × {SELECT, INSERT} (Property 2).
  - Cache-deletion-preserves-evidence (Property 3).
  - `updated_at` trigger fires on update for a representative table.
- **Web app integration test**: `GET /` returns 200 with "Problem Hunter" in the body; security headers present on `/` and one additional route.
- **Build check**: `next build` completes without errors (Requirement 3.8), run as a Quality_Check rather than a unit test.

### Quality_Check aggregation

`pnpm check` runs, in order: `typecheck`, `lint`, `format:check`, `check:secrets`, `check:migrations`, `check:hooks`, `test` (Node + Deno), `test:db` (only when a local/isolated target is configured; otherwise this step is skipped in CI with a clear log line, not silently passed, since Requirement 11.10 only requires *refusal to run against an unsafe target*, not that the suite always executes). This matches Requirement 10.7, 12.7, and `testing.md` §15.

### What is explicitly not tested in Foundation

No agent, provider, cache-behavior (TTL expiry, deduplication), or research-orchestration test is written here — those areas have no implementation yet and belong to Specs 02–05 per `.kiro/steering/spec-roadmap.md`. Foundation's database tests check *structure* (constraints, RLS posture, the cache/evidence independence invariant), not runtime cache semantics.
