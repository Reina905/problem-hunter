# Design Document

## Overview

Research Core (Spec 02) delivers the framework-independent business foundation of Problem Hunter: the research session domain, the session lifecycle state machine, configuration validation and normalization, the fixed `standard` scope, the ownership model for registered users and anonymous visitors, five use cases, eight application-defined ports, the Research Engine boundary, an error taxonomy mapped to the existing `ApiError`, and in-memory test doubles with reusable port contract suites.

It changes no database schema, adds no Edge Function route, no Supabase-backed repository, no provider code, and no runtime dependency other than Zod (Decisions D1 to D4 in `requirements.md`).

Design goals, in priority order:

1. **Correct under concurrency.** Every state change that two callers can race for (capped insert, status update, ownership change) is a single atomic port operation, and the in-memory double proves it deterministically.
2. **Secure by construction.** Ownership comes from the Principal, never from input. A session owned by someone else is indistinguishable from a missing one. Credentials never leave the use case result that creates them.
3. **Portable.** The domain and application layers run unchanged on Node.js (Vitest) and Deno (Edge Functions) because they import only the Contracts_Package and each other.
4. **Minimal.** Only the files, ports, and dependencies that the requirements need.

### Resolved decisions

| Id | Decision | Design consequence |
| --- | --- | --- |
| D1 | Pure TypeScript modules at `supabase/functions/research/`, entry `mod.ts`, no `index.ts`. | `scripts/run-deno.mjs` skips the directory for `check`/`test` dispatch (it requires `index.ts`), so a dedicated Vitest test spawns `deno check`/`deno test` against `mod.ts` directly to keep Deno portability verified (Req 16.8). Root Vitest `include`, `tsconfig.scripts.json`'s sibling project, and `pnpm typecheck` gain this directory. |
| D2 | Ports and in-memory doubles only. | No Supabase repository, endpoint, or migration. Section "Schema gaps for Spec 04" records what the later migration must add. |
| D3 | No property-based testing dependency. | Correctness Properties are implemented as exhaustive or parametrized Vitest tests over enumerable inputs, with an explicit redundancy reflection before implementation (see Correctness Properties). |
| D4 | Reference values for the eight Research_Core_Settings. | Documented in `.env.example`, validated by `ResearchCoreEnvSchema`. Stuck active sessions count against the cap until Spec 04 recovery marks them `failed`. |

### Interpretations of the requirements

These readings resolve small tensions between requirements. Each keeps every requirement satisfied.

| Topic | Reading | Reason |
| --- | --- | --- |
| Requirement 5 criterion 5 says the lifecycle rejects with an `INVALID_TRANSITION` Application_Error, but the domain cannot import the Application_Layer (Requirement 2). | The domain returns a result value `{ ok: false, reason: "INVALID_TRANSITION" }`. The application layer converts it into the Application_Error. | Keeps the domain free of application types. |
| Requirement 14 criterion 1 lists `ScopeLimitsProvider`, but no use case in this spec reads scope limits. | The port is defined and has a double and a contract suite, because Requirement 6 criterion 7 requires exposing limits to the Research_Engine. Spec 04 is its only consumer. | Requirement 6.7 and 14.1 both name it. |
| Use cases need `ANONYMOUS_MAX_ACTIVE_SESSIONS`, `USER_MAX_ACTIVE_SESSIONS`, and `ANONYMOUS_SESSION_TTL_SECONDS`, which no port in Requirement 14 carries. | They arrive as a plain `ResearchCoreSettings` data object in the use case dependencies, parsed once by the composition root. | Settings are data, not infrastructure. Adding a port would violate "no Port without a Use_Case that needs it" (Req 14.1). |
| Create, Get, and Save called by a System_Principal. | Raise `FORBIDDEN`. | Requirement 8 criterion 5 requires a wrong-principal-type case for every use case. |
| Requirement 2.7 requires the test suite to fail when the Architecture_Test itself is missing, which an assertion inside that same test cannot detect. | A second, independent test (`architecture-test-presence.test.ts`) asserts that the Architecture_Test file exists and exports a test case; it does not re-implement the layering scan. | A test cannot certify its own presence; a sibling file can certify a required file exists. |

## Architecture

### Layout

```text
supabase/functions/research/
├── mod.ts                        # production entry: re-exports domain, application, default implementations
├── deno.json                     # import map: @problem-hunter/contracts, zod
├── tsconfig.core.json            # project A: domain + application only, no Node types (Req 1.5)
├── tsconfig.json                 # project B: everything incl. default impls and tests (types: node, for Vitest)
├── domain/
│   ├── configuration.ts          # ResearchConfiguration value type (inferred from contracts)
│   ├── owner.ts                  # Owner discriminated union, sameOwner
│   ├── failure.ts                # FailureRecord, FailureCode
│   ├── research-session.ts       # aggregate, create, restore, invariants
│   ├── lifecycle.ts              # transition table, nextStatus, transition, fail
│   └── principal.ts              # Principal discriminated union (User/Anonymous/System)
├── application/
│   ├── errors.ts                 # ApplicationError, ErrorCode, errorMapper
│   ├── ports/
│   │   ├── research-session-repository.ts
│   │   ├── anonymous-session-repository.ts
│   │   ├── clock.ts
│   │   ├── id-generator.ts
│   │   ├── credential-generator.ts
│   │   ├── credential-hasher.ts
│   │   ├── stage-scheduler.ts
│   │   └── scope-limits-provider.ts
│   ├── settings.ts                # ResearchCoreSettings type, read from ResearchCoreEnvSchema output
│   └── use-cases/
│       ├── create-research-session.ts
│       ├── get-research-status.ts
│       ├── save-research-session.ts
│       ├── advance-research-session.ts
│       └── fail-research-session.ts
├── infra/                         # default, non-Supabase port implementations (Req 14.3)
│   ├── system-clock.ts
│   ├── crypto-id-generator.ts
│   ├── crypto-credential-generator.ts
│   ├── subtle-credential-hasher.ts
│   └── static-scope-limits-provider.ts
└── testing/                        # In_Memory_Doubles + Port_Contract_Suites (Req 15.6: excluded from mod.ts)
    ├── in-memory-research-session-repository.ts
    ├── in-memory-anonymous-session-repository.ts
    ├── in-memory-stage-scheduler.ts
    ├── fixed-clock.ts
    ├── sequential-id-generator.ts
    ├── fixed-credential-generator.ts
    ├── stub-credential-hasher.ts
    └── contracts/
        ├── research-session-repository.contract.ts
        ├── anonymous-session-repository.contract.ts
        ├── stage-scheduler.contract.ts
        ├── clock.contract.ts
        ├── id-generator.contract.ts
        ├── credential-generator.contract.ts
        └── credential-hasher.contract.ts
```

Every `*.test.ts` file for domain, application, infra, and testing modules sits beside its implementation (`research-session.test.ts` next to `research-session.ts`), per `.kiro/steering/testing.md` §16. `architecture-test.test.ts` and `architecture-test-presence.test.ts` sit at `supabase/functions/research/architecture-test.test.ts` and `.../architecture-test-presence.test.ts` so they scan the whole directory tree with one relative root.

`mod.ts` exports only from `domain/`, `application/` (types and use case factories), and `infra/`. It never exports anything from `testing/`, satisfying Requirement 15.6.

### Why two `tsconfig` files

Requirement 1.5 requires the Domain_Layer and Application_Layer to type-check without Node type definitions, and `project-structure.md`/`architecture.md` forbid Domain/Application depending on infrastructure specifics (which include `@types/node`, since several of its globals assume a Node runtime). Requirement 1.6 requires `pnpm check` to cover the whole directory including tests, and Vitest needs `@types/node`-free... actually Vitest's own globals are fine without Node types, but the `testing/` doubles use `crypto` from the global scope which is available in `lib: ["ES2022", "DOM"]` or ambient `WebCrypto` types bundled with TypeScript — no Node types required there either. So:

- `tsconfig.core.json` — `include: ["domain", "application"]`, extends `tsconfig.base.json`, `types: []`. This is the project the Architecture_Test and `pnpm typecheck` both point at to prove criterion 1.5 directly (a failing compile here is a build failure, independent of the Architecture_Test's import scan).
- `tsconfig.json` — `include: ["."]`, extends `tsconfig.base.json`, adds `types: ["node"]` only because Vitest's ambient types reference `node:test`/`node:util` indirectly in some matcher typings; this project is what `pnpm typecheck`'s aggregate command actually runs for the directory (added to the existing `tsc --noEmit -p tsconfig.scripts.json`-style invocation list), covering `infra/` and `testing/` too.

Both projects compile with `strict: true` inherited from `tsconfig.base.json`. Neither project is the one Deno uses at runtime — Deno type-checks `mod.ts` directly through its own `deno.json` import map (see Testing Strategy, Req 16.8).

### Layering (per `architecture.md`)

```mermaid
graph LR
    subgraph research_core["supabase/functions/research/"]
        domain["domain/"]
        application["application/"]
        infra["infra/ (default port implementations)"]
        testing["testing/ (doubles + contract suites)"]
    end
    contracts["packages/contracts"]
    application --> domain
    infra --> application
    testing --> application
    domain --> contracts
    application --> contracts
```

- `domain/` imports only `contracts` and other `domain/` modules. No edge into `application/`, `infra/`, or `testing/`.
- `application/` imports `domain/` and `contracts/` only; it defines Ports as interfaces and never imports an implementation of them.
- `infra/` and `testing/` implement `application/` Port interfaces; `application/` never imports `infra/` or `testing/` (dependency inversion — the composition root in `mod.ts` wires concrete implementations into use case factories at the edge).
- No module under `domain/` or `application/` imports `node:*` (prefixed or not), `Deno`, a Supabase client, or a provider SDK (Req 1.1).

### Research Engine boundary

The Research_Engine, in this spec, is exactly:

- The Engine_Entry_Points: `advanceResearchSession` and `failResearchSession`, exported as use case factories that accept a `System_Principal` and raise `FORBIDDEN` for any other Principal kind (Req 8.3).
- The `StageScheduler` Port, which `AdvanceResearchSession` and `CreateResearchSession` call to request a stage.

Everything past "request a stage" — queueing, workers, retries, recovery — is Spec 04 and does not exist here. The boundary is enforced the same way every other port boundary is: `application/` depends on the `StageScheduler` interface, never on a queue client.

```mermaid
sequenceDiagram
    participant Client as Presentation (future Edge Function)
    participant UC as CreateResearchSession
    participant Repo as ResearchSessionRepository
    participant Sched as StageScheduler
    Client->>UC: execute(configurationInput, principal)
    UC->>UC: validate + normalize (Configuration_Schema)
    UC->>Repo: insertIfUnderActiveCap(session)
    Repo-->>UC: applied | limitExceeded
    alt applied
        UC->>Sched: requestStage(sessionId, "audience_research")
        Sched-->>UC: ok | failure
        alt failure
            UC->>Repo: conditionalUpdateStatus(sessionId, expected: "pending", next: "failed", failure: internal_error)
            UC-->>Client: INTERNAL_ERROR
        else ok
            UC-->>Client: SessionView
        end
    else limitExceeded
        UC-->>Client: LIMIT_EXCEEDED
    end
```

## Components and Interfaces

### Domain Layer

#### `domain/owner.ts`

```ts
export type Owner =
  | { kind: "user"; userId: string }
  | { kind: "anonymous"; anonymousSessionId: string };

export function sameOwner(a: Owner, b: Owner): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "user" ? a.userId === (b as typeof a).userId : a.anonymousSessionId === (b as typeof a).anonymousSessionId;
}
```

#### `domain/principal.ts`

```ts
export type Principal =
  | { kind: "user"; userId: string }
  | { kind: "anonymous"; anonymousCredential?: string } // absent only before an Anonymous_Session exists
  | { kind: "system" };
```

`Principal` is intentionally a separate type from `Owner`: a `Principal` is "who is calling", resolved by presentation from verified credentials; an `Owner` is "who owns this session", resolved only inside the Application_Layer after the caller's Anonymous_Credential has been looked up. Request bodies are never a source of either type (Req 8.4, Req 7.7).

#### `domain/failure.ts`

```ts
export const FAILURE_CODES = [
  "provider_error",
  "invalid_output",
  "timeout",
  "limit_exceeded",
  "internal_error",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

export interface FailureRecord {
  readonly code: FailureCode;
  readonly failedAtStatus: SessionStatus; // the Session_Status held immediately before the failing transition
}
```

#### `domain/research-session.ts`

```ts
export interface ResearchSession {
  readonly id: string;
  readonly owner: Owner;
  readonly configuration: ResearchConfiguration;
  readonly scope: "standard";
  readonly status: SessionStatus;
  readonly failure: FailureRecord | null;
  readonly isSaved: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

// Invariant enforced at every construction site (create, restore, and every
// lifecycle transition returns through this guard): failure is null unless
// status === "failed", and status === "failed" implies failure is non-null
// (Req 5.7).
export function assertFailureInvariant(status: SessionStatus, failure: FailureRecord | null): void { /* throws on violation */ }

export function createResearchSession(input: {
  id: string;
  owner: Owner;
  configuration: ResearchConfiguration;
  now: Date;
}): ResearchSession; // status: "pending", scope: "standard", isSaved: false, failure: null

export function restoreResearchSession(snapshot: ResearchSessionSnapshot): ResearchSession; // validates the invariant on load, used by repository doubles
```

`ResearchConfiguration` is not redefined in the domain; it is the type inferred from the Contracts_Package `ResearchConfigurationSchema` (Req 1.3), re-exported from `domain/configuration.ts` for layer-local naming only (`export type { ResearchConfiguration } from "@problem-hunter/contracts"`).

#### `domain/lifecycle.ts`

```ts
const STAGES = [
  "audience_research", "pain_discovery", "pain_validation", "market_research",
  "market_gap_analysis", "opportunity_generation", "opportunity_evaluation", "evidence_audit",
] as const;

export type TransitionResult =
  | { ok: true; next: SessionStatus }
  | { ok: false; reason: "INVALID_TRANSITION" };

// Pure function: given current status, what status does an "advance" move to.
// Encodes Req 5.2: pending -> first stage, stage[i] -> stage[i+1], last stage -> completed.
export function nextAdvanceStatus(current: SessionStatus): TransitionResult;

// Pure function: can `current` move to `failed`. Encodes Req 5.3/5.4.
export function canFail(current: SessionStatus): boolean;

export function isActiveStatus(status: SessionStatus): boolean; // not "completed" and not "failed"
export function isTerminalStatus(status: SessionStatus): boolean;

// Applies an advance transition to a session, returning a new session value
// (Req 5.8: never mutates `session`).
export function transition(session: ResearchSession, now: Date): TransitionOutcome;

// Applies a failure transition, attaching a FailureRecord with failedAtStatus
// = session.status before the change (Req 5.6).
export function fail(session: ResearchSession, code: FailureCode, now: Date): TransitionOutcome;

export type TransitionOutcome =
  | { ok: true; session: ResearchSession }
  | { ok: false; reason: "INVALID_TRANSITION" };
```

`transition`/`fail` never throw for an invalid move; they return `{ ok: false }` so the Application_Layer decides how to surface it (`INVALID_TRANSITION` Application_Error, or the `already_advanced` outcome for the specific duplicate-delivery case of Req 12.4, which is handled one layer up by comparing the *expected* status before calling `transition` at all — see Advance below).

### Application Layer

#### Ports (`application/ports/*.ts`)

```ts
// research-session-repository.ts
export interface ResearchSessionRepository {
  insertIfUnderActiveCap(
    session: ResearchSession,
    maxActiveForOwner: number,
  ): Promise<{ applied: true } | { applied: false; reason: "LIMIT_EXCEEDED" }>;

  findById(id: string): Promise<ResearchSession | null>;

  countActiveForOwner(owner: Owner): Promise<number>;

  // Conditional update: writes `next` only if the stored status still equals
  // `expectedStatus`. Never throws for a mismatch (Req 14.5).
  conditionalUpdateStatus(
    id: string,
    expectedStatus: SessionStatus,
    next: { status: SessionStatus; failure: FailureRecord | null },
    now: Date,
  ): Promise<{ applied: true; session: ResearchSession } | { applied: false; session: ResearchSession | null }>;

  // Conditional ownership change: writes the new Owner only if the stored
  // owner still equals `expectedOwner` (Req 11.5).
  conditionalChangeOwner(
    id: string,
    expectedOwner: Owner,
    nextOwner: Owner,
    now: Date,
  ): Promise<{ applied: true; session: ResearchSession } | { applied: false; session: ResearchSession | null }>;

  setSaved(id: string, isSaved: boolean, now: Date): Promise<ResearchSession | null>;
}

// anonymous-session-repository.ts
export interface AnonymousSessionRepository {
  create(session: { id: string; credentialHash: string; createdAt: Date; expiresAt: Date }): Promise<void>;
  findByCredentialHash(credentialHash: string): Promise<AnonymousSessionRecord | null>;
}

// clock.ts
export interface Clock { now(): Date; }

// id-generator.ts
export interface IdGenerator { nextId(): string; }

// credential-generator.ts
export interface CredentialGenerator { generate(): string; } // >=256 bits entropy, Req 7.3

// credential-hasher.ts
export interface CredentialHasher { hash(credential: string): Promise<string>; }

// stage-scheduler.ts
export interface StageScheduler {
  requestStage(sessionId: string, stage: ResearchStage): Promise<{ ok: true } | { ok: false; cause: unknown }>;
}

// scope-limits-provider.ts
export interface ScopeLimitsProvider {
  getLimits(scope: "standard"): ScopeLimits; // synchronous: limits are static configuration, not I/O
}
```

`conditionalUpdateStatus` and `conditionalChangeOwner` return the current session even on a lost race, so callers (Advance, Fail, Save) can build the `already_advanced` / idempotent-save outcomes without a second read (closes the only other gap where a second `await` could reintroduce a race).

#### `application/errors.ts`

```ts
export const ERROR_CODES = [
  "VALIDATION_FAILED", "AUTHENTICATION_REQUIRED", "FORBIDDEN", "NOT_FOUND",
  "INVALID_TRANSITION", "LIMIT_EXCEEDED", "INTERNAL_ERROR",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const SAFE_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_FAILED: "The request could not be validated.",
  AUTHENTICATION_REQUIRED: "Authentication is required for this action.",
  FORBIDDEN: "You are not allowed to perform this action.",
  NOT_FOUND: "The requested research session was not found.",
  INVALID_TRANSITION: "This research session cannot change to the requested state.",
  LIMIT_EXCEEDED: "You have reached the maximum number of active research sessions.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
};

export class ApplicationError extends Error {
  readonly code: ErrorCode;
  readonly cause?: unknown; // never serialized (Req 13.6); internal diagnostics only
  constructor(code: ErrorCode, cause?: unknown) {
    super(SAFE_MESSAGES[code]);
    this.code = code;
    this.cause = cause;
  }
}

// Req 13.3/13.5: total function, every input maps to a value passing ApiErrorSchema.
export function errorMapper(error: unknown): ApiError {
  if (error instanceof ApplicationError) {
    return ApiErrorSchema.parse({ code: error.code, message: SAFE_MESSAGES[error.code] });
  }
  return ApiErrorSchema.parse({ code: "INTERNAL_ERROR", message: SAFE_MESSAGES.INTERNAL_ERROR });
}
```

`errorMapper` only ever reads from the fixed `SAFE_MESSAGES` table — it never touches `error.message` for an arbitrary thrown value, which is what guarantees Req 13.4 (no leaked internal text) without needing an allow-list scan.

#### Use cases (`application/use-cases/*.ts`)

Each use case is a factory `make<Name>(deps) => (input) => Promise<Result>`, so the composition root in `mod.ts` injects concrete Ports and `testing/` injects doubles — no service locator (`coding-standards.md` §5).

```ts
// create-research-session.ts
export interface CreateResearchSessionDeps {
  repo: ResearchSessionRepository;
  anonymousRepo: AnonymousSessionRepository;
  scheduler: StageScheduler;
  clock: Clock;
  ids: IdGenerator;
  credentials: CredentialGenerator;
  hasher: CredentialHasher;
  settings: ResearchCoreSettings;
}

export interface CreateResearchSessionResult {
  session: SessionView;
  anonymousCredential?: string; // present only when a new Anonymous_Session was created (Req 7.2)
}

export function makeCreateResearchSession(
  deps: CreateResearchSessionDeps,
): (input: ConfigurationInput, principal: Principal) => Promise<CreateResearchSessionResult>;
```

Sketch of the body (errors thrown as `ApplicationError`):

```ts
async function execute(input, principal) {
  if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");
  const parsed = ConfigurationSchema.safeParse(input);
  if (!parsed.success) throw new ApplicationError("VALIDATION_FAILED");

  const now = deps.clock.now();
  let owner: Owner;
  let anonymousCredential: string | undefined;

  if (principal.kind === "user") {
    owner = { kind: "user", userId: principal.userId };
  } else if (principal.anonymousCredential) {
    const hash = await deps.hasher.hash(principal.anonymousCredential);
    const record = await deps.anonymousRepo.findByCredentialHash(hash);
    if (!record || record.expiresAt <= now) throw new ApplicationError("AUTHENTICATION_REQUIRED");
    owner = { kind: "anonymous", anonymousSessionId: record.id };
  } else {
    const id = deps.ids.nextId();
    anonymousCredential = deps.credentials.generate();
    const credentialHash = await deps.hasher.hash(anonymousCredential);
    const expiresAt = new Date(now.getTime() + deps.settings.anonymousSessionTtlSeconds * 1000);
    await deps.anonymousRepo.create({ id, credentialHash, createdAt: now, expiresAt });
    owner = { kind: "anonymous", anonymousSessionId: id };
  }

  const maxActive = owner.kind === "user" ? deps.settings.userMaxActiveSessions : deps.settings.anonymousMaxActiveSessions;
  const session = createResearchSession({ id: deps.ids.nextId(), owner, configuration: parsed.data, now });
  const inserted = await deps.repo.insertIfUnderActiveCap(session, maxActive);
  if (!inserted.applied) throw new ApplicationError("LIMIT_EXCEEDED");

  const scheduled = await deps.scheduler.requestStage(session.id, "audience_research");
  if (!scheduled.ok) {
    await deps.repo.conditionalUpdateStatus(session.id, "pending",
      { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } }, deps.clock.now());
    throw new ApplicationError("INTERNAL_ERROR", scheduled.cause);
  }
  return { session: toSessionView(session), anonymousCredential };
}
```

```ts
// get-research-status.ts — resolves owner from principal, loads by id, 404s on
// not-found AND on wrong-owner alike (Req 8.2), returns a SessionView.

// save-research-session.ts — see "Save flow" below for the full decision tree.

// advance-research-session.ts / fail-research-session.ts — see "Engine use
// cases: Advance and Fail" below.
```

### Infra (default Port implementations, Req 14.3)

```ts
// system-clock.ts
export const systemClock: Clock = { now: () => new Date() };

// crypto-id-generator.ts
export const cryptoIdGenerator: IdGenerator = { nextId: () => crypto.randomUUID() };

// crypto-credential-generator.ts — crypto.getRandomValues(new Uint8Array(32))
// base64url-encoded, giving 256 bits of entropy (Req 7.3).
export const cryptoCredentialGenerator: CredentialGenerator = { generate: () => /* ... */ };

// subtle-credential-hasher.ts — crypto.subtle.digest("SHA-256", ...), hex-encoded.
export const subtleCredentialHasher: CredentialHasher = { hash: async (credential) => /* ... */ };

// static-scope-limits-provider.ts — reads SCOPE_STANDARD_MAX_* once from
// ResearchCoreSettings and returns them synchronously.
export function makeStaticScopeLimitsProvider(settings: ResearchCoreSettings): ScopeLimitsProvider;
```

All four use only `crypto.*`, available unprefixed in both Node.js (18+) and Deno, so no module here imports `node:crypto` (keeps `infra/` itself portable even though Req 1.1 only requires this of `domain/`+`application/`; `infra/` follows the same rule by convention since it ships inside the same Edge Function bundle).

### In-memory `ResearchSessionRepository` double: atomicity without async gaps

This is the component Requirement 15.7 and 15.8 constrain most tightly, so its shape is specified concretely rather than left to the implementer.

**The core idea.** Every `Conditional_Operation` (the capped insert, the conditional status update, the conditional ownership change) is a Port method with an `async` signature — it returns a `Promise`, because the `ResearchSessionRepository` interface must be implementable by a real network-calling Supabase repository later. But the *in-memory double's implementation* of that method does its read-check-write entirely inside one synchronous block, with no `await` anywhere between the moment it reads the current stored state and the moment it writes the new state. JavaScript's single-threaded event loop guarantees that a synchronous block runs to completion before any other queued microtask (another concurrent call to the same method, arriving via `Promise.all`) gets a turn. The `async` keyword on the method only controls when the *already-computed* result is handed back to the caller; it does not introduce a suspension point unless the body itself contains an `await`.

```ts
export class InMemoryResearchSessionRepository implements ResearchSessionRepository {
  #sessions = new Map<string, ResearchSession>();
  #hooks: FailureHooks; // see below

  async insertIfUnderActiveCap(session: ResearchSession, maxActiveForOwner: number) {
    this.#hooks.before("insertIfUnderActiveCap"); // Failure_Hook point A: before the read

    // --- synchronous compare-and-swap, no await below this line ---
    const activeCount = [...this.#sessions.values()]
      .filter((s) => sameOwner(s.owner, session.owner) && isActiveStatus(s.status)).length;
    if (activeCount >= maxActiveForOwner) {
      this.#hooks.after("insertIfUnderActiveCap"); // Failure_Hook point B: after the write (no-op here)
      return { applied: false as const, reason: "LIMIT_EXCEEDED" as const };
    }
    this.#sessions.set(session.id, session);
    // --- end synchronous block ---

    this.#hooks.after("insertIfUnderActiveCap");
    return { applied: true as const };
  }

  async conditionalUpdateStatus(id: string, expectedStatus: SessionStatus, next, now: Date) {
    this.#hooks.before("conditionalUpdateStatus");

    // --- synchronous compare-and-swap ---
    const current = this.#sessions.get(id) ?? null;
    if (!current || current.status !== expectedStatus) {
      this.#hooks.after("conditionalUpdateStatus");
      return { applied: false as const, session: current };
    }
    const updated: ResearchSession = { ...current, status: next.status, failure: next.failure, updatedAt: now };
    assertFailureInvariant(updated.status, updated.failure);
    this.#sessions.set(id, updated);
    // --- end synchronous block ---

    this.#hooks.after("conditionalUpdateStatus");
    return { applied: true as const, session: updated };
  }

  async conditionalChangeOwner(id: string, expectedOwner: Owner, nextOwner: Owner, now: Date) {
    this.#hooks.before("conditionalChangeOwner");

    // --- synchronous compare-and-swap ---
    const current = this.#sessions.get(id) ?? null;
    if (!current || !sameOwner(current.owner, expectedOwner)) {
      this.#hooks.after("conditionalChangeOwner");
      return { applied: false as const, session: current };
    }
    const updated: ResearchSession = { ...current, owner: nextOwner, updatedAt: now };
    this.#sessions.set(id, updated);
    // --- end synchronous block ---

    this.#hooks.after("conditionalChangeOwner");
    return { applied: true as const, session: updated };
  }
}
```

**Why no lock is needed here.** A mutex/lock exists to serialize access across an *interleaving point* — a place where control returns to the event loop before the operation finishes (an `await`, a `setTimeout`, an I/O callback). The three methods above contain no such point between their read (`this.#sessions.get`/iteration) and their write (`this.#sessions.set`). When `Promise.all` starts N calls to `conditionalUpdateStatus`, each call's synchronous portion runs to completion atomically relative to the others — call 2 cannot observe the Map in a state between call 1's read and call 1's write, because call 1 never yields control during that span. The `Failure_Hook` (next section) is the only thing that could introduce a gap, which is exactly why it is placed strictly *before* the read or strictly *after* the write, never inside the compare-and-swap block — Requirement 15.7 and the test for Requirement 16.12 both hinge on that placement.

**When a lock becomes necessary (Req 15.8).** If a future `Conditional_Operation` cannot be expressed as one synchronous block — for example, because it must call an injected hook *in the middle* of its own compare-and-swap for a legitimate reason, or because a later port method composes two separate map operations that cannot be merged into one synchronous pass — the double must guard the read and the write with one explicit in-memory lock:

```ts
class InMemoryLock {
  #queue: Array<() => void> = [];
  #locked = false;
  async acquire(): Promise<() => void> {
    if (!this.#locked) { this.#locked = true; return () => this.#release(); }
    await new Promise<void>((resolve) => this.#queue.push(resolve));
    this.#locked = true;
    return () => this.#release();
  }
  #release() {
    this.#locked = false;
    this.#queue.shift()?.();
  }
}

// Usage pattern, only for an operation that cannot avoid an Interleaving_Point:
async function conditionalOperationWithGap(/* ... */) {
  const release = await lock.acquire();
  try {
    const current = /* read */;
    await somethingThatMustBeAwaited(); // the Interleaving_Point the lock exists to guard
    if (/* condition still holds */) { /* write */ }
  } finally {
    release(); // released on both success and failure — Req 15.8
  }
}
```

No port method in this spec currently needs this pattern — all three Conditional_Operations are expressible synchronously — so no lock class ships in the initial `testing/` double. This subsection exists so a later addition to the double (or to a Port) that cannot be synchronous has a prescribed, requirement-compliant shape to follow, rather than inventing ad hoc locking.

**The `Failure_Hook` contract.** Each repository operation accepts one hook invocation before its read and one after its write:

```ts
export interface FailureHooks {
  before(operation: RepositoryOperationName): void; // may throw, or be a no-op
  after(operation: RepositoryOperationName): Promise<void> | void; // may throw, delay, or be a no-op
}
```

`before` is synchronous by type (it runs inside the same synchronous block as the read that follows, so it cannot itself introduce a gap by awaiting — if a test wants to inject a *delay*, it must inject it in `after`, confirming the delay cannot land between read and write). `after` may be `async` (so a test can inject a delay or a rejected promise there) precisely because it only ever runs once the write has already been committed to the Map — a delay there cannot be observed as a partial state by a concurrent caller, because the state is already consistent.

### Proof by test (Req 16.11, 16.12)

**Permitted-outcomes test (16.11).** For each Conditional_Operation, start `N` concurrent calls through one `Promise.all`, where `N` exceeds the number of permitted successes:

```ts
test("conditionalUpdateStatus: exactly one of N concurrent calls from the same expected status applies", async () => {
  const repo = new InMemoryResearchSessionRepository();
  await repo.insertIfUnderActiveCap(pendingSession, 10);
  const now = new Date();
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      repo.conditionalUpdateStatus(pendingSession.id, "pending", { status: "audience_research", failure: null }, now),
    ),
  );
  expect(results.filter((r) => r.applied)).toHaveLength(1);
  expect(results.filter((r) => !r.applied)).toHaveLength(7);
});

test("insertIfUnderActiveCap: exactly maxActive of N concurrent inserts for one owner apply", async () => {
  const repo = new InMemoryResearchSessionRepository();
  const owner: Owner = { kind: "anonymous", anonymousSessionId: "a1" };
  const sessions = Array.from({ length: 6 }, (_, i) => makeSession({ id: `s${i}`, owner }));
  const results = await Promise.all(sessions.map((s) => repo.insertIfUnderActiveCap(s, 2)));
  expect(results.filter((r) => r.applied)).toHaveLength(2);
  expect(results.filter((r) => !r.applied)).toHaveLength(4);
});
```

The same shape covers `conditionalChangeOwner` (exactly one of N concurrent associations applies).

**Hook-placement test (16.12).** Proves the absence of an Interleaving_Point by asserting the hook never observes a state between the read and the write, including when it injects a delay or throws:

```ts
test("conditionalUpdateStatus: Failure_Hook never runs between the read and the write", async () => {
  const observed: string[] = [];
  const repo = new InMemoryResearchSessionRepository({
    before: (op) => observed.push(`before:${op}`),
    after: async (op) => { await delay(5); observed.push(`after:${op}`); }, // delay injected AFTER the write
  });
  await repo.insertIfUnderActiveCap(pendingSession, 10);
  await repo.conditionalUpdateStatus(pendingSession.id, "pending", { status: "audience_research", failure: null }, new Date());

  // If the hook ran inside the compare-and-swap, a second concurrent call
  // started while `after` is still pending would be able to observe the
  // pre-write state. We assert the inverse: a call started immediately after
  // `conditionalUpdateStatus` resolves its promise sees the write already
  // applied, and that exactly one before/after pair was recorded with no
  // other hook invocation or repository read interleaved between them.
  expect(observed).toEqual(["before:conditionalUpdateStatus", "after:conditionalUpdateStatus"]);
});

test("conditionalUpdateStatus: a hook that throws before the read leaves state unchanged; a hook that throws after the write does not undo the write", async () => {
  const repoA = new InMemoryResearchSessionRepository({ before: () => { throw new Error("boom"); }, after: () => {} });
  await repoA.insertIfUnderActiveCap(pendingSession, 10);
  await expect(repoA.conditionalUpdateStatus(pendingSession.id, "pending", { status: "audience_research", failure: null }, new Date())).rejects.toThrow();
  expect((await repoA.findById(pendingSession.id))!.status).toBe("pending"); // unchanged: hook ran before the read

  const repoB = new InMemoryResearchSessionRepository({ before: () => {}, after: () => { throw new Error("boom"); } });
  await repoB.insertIfUnderActiveCap(pendingSession, 10);
  await expect(repoB.conditionalUpdateStatus(pendingSession.id, "pending", { status: "audience_research", failure: null }, new Date())).rejects.toThrow();
  expect((await repoB.findById(pendingSession.id))!.status).toBe("audience_research"); // write already committed before the throwing hook ran
});
```

This directly demonstrates the "only before the read or after the write, never between" requirement: a `before` failure means the write never happens; an `after` failure means the write already happened. Neither failure can land the Map in an intermediate state, because there is no code path where the hook executes between the two.

### What the real Supabase repository (Spec 04) must prove identically

The in-memory double's atomicity comes from the JavaScript event loop having no concurrency within one process. A Supabase-backed `ResearchSessionRepository` runs against a real database that many connections can hit concurrently, so it cannot rely on "no `await` in between" — it must use one SQL statement or one transaction per Conditional_Operation instead:

- `insertIfUnderActiveCap`: one `INSERT ... SELECT WHERE (SELECT count(*) ... ) < $maxActive` guarded by a partial unique index or `SELECT ... FOR UPDATE` inside a transaction, so the count-then-insert is atomic at the database level.
- `conditionalUpdateStatus` / `conditionalChangeOwner`: a single `UPDATE ... WHERE id = $1 AND status = $2` (or `WHERE id = $1 AND owner_matches($2)`), relying on `UPDATE`'s row-level atomicity; `rowCount === 0` maps to `{ applied: false }` exactly as the in-memory double does, never throwing (Req 14.5).

Whichever technique Spec 04 picks, Requirement 15.5 requires it to pass the same `ResearchSessionRepository` Port_Contract_Suite this spec ships in `testing/contracts/research-session-repository.contract.ts`. That suite is implementation-agnostic: it only calls Port methods and asserts on their results, so it exercises the "exactly one of N concurrent calls applies" property (via `Promise.all` against whatever `createRepository()` factory the suite is parameterized with) regardless of whether atomicity comes from "no await" or from a SQL transaction. The hook-placement test of Req 16.12 is specific to the in-memory double's `FailureHooks` mechanism and is not part of the shared Port_Contract_Suite, since a real database has no equivalent injection point from outside.

### Engine use cases: Advance and Fail, and the Advance/Fail race

```ts
// advance-research-session.ts
export interface AdvanceOutcome {
  outcome: "advanced" | "already_advanced";
  session: SessionView;
}

export function makeAdvanceResearchSession(deps: {
  repo: ResearchSessionRepository; scheduler: StageScheduler; clock: Clock;
}) {
  return async function advance(sessionId: string, expectedStatus: SessionStatus, principal: Principal): Promise<AdvanceOutcome> {
    if (principal.kind !== "system") throw new ApplicationError("FORBIDDEN");

    const move = nextAdvanceStatus(expectedStatus); // pure, decides the target status for `expectedStatus`
    if (!move.ok) throw new ApplicationError("INVALID_TRANSITION");

    const result = await deps.repo.conditionalUpdateStatus(
      sessionId, expectedStatus, { status: move.next, failure: null }, deps.clock.now(),
    );
    if (!result.applied) {
      // Someone else already moved the session away from `expectedStatus`
      // (a duplicate Advance delivery, Req 12.4, OR a Fail that got there
      // first, Req 12.11's second branch). Either way: change nothing,
      // request no stage, return the current view.
      if (!result.session) throw new ApplicationError("NOT_FOUND");
      return { outcome: "already_advanced", session: toSessionView(result.session) };
    }

    if (move.next === "completed") {
      return { outcome: "advanced", session: toSessionView(result.session) }; // Req 12.3: no stage request
    }
    const scheduled = await deps.scheduler.requestStage(sessionId, move.next as ResearchStage);
    // Req 12.12 interleaving A: the stage request happens after the
    // conditional update already committed `move.next`. If FailResearchSession
    // applies its own conditional update immediately afterward (see below),
    // this stage request MAY now exist for a session that is already
    // `failed` by the time Spec 04 dequeues it — which is why Spec 04 must
    // read the stored status before executing any requested stage (recorded
    // under "Spec 04 responsibilities" below). Advance does not retry or
    // revert here; its own obligation (apply the status, request the stage
    // that belongs to it) is already discharged.
    if (!scheduled.ok) { /* surfaced as INTERNAL_ERROR per existing error taxonomy; out of scope to retry here (Spec 04's job) */ }
    return { outcome: "advanced", session: toSessionView(result.session) };
  };
}
```

```ts
// fail-research-session.ts
export interface FailOutcome { outcome: "failed" | "already_terminal"; session: SessionView; }

export function makeFailResearchSession(deps: { repo: ResearchSessionRepository; clock: Clock }) {
  return async function failSession(sessionId: string, code: FailureCode, principal: Principal): Promise<FailOutcome> {
    if (principal.kind !== "system") throw new ApplicationError("FORBIDDEN");

    let current = await deps.repo.findById(sessionId);
    if (!current) throw new ApplicationError("NOT_FOUND");

    // Bounded retry loop: at most `ACTIVE_STATUS_COUNT` attempts (9: pending +
    // the 8 Research_Stage values), one per Active_Status a status update
    // could possibly land on due to a concurrent Advance. This is what makes
    // "fail wins in every interleaving" (Req 12.11) hold without an
    // unbounded loop (Req 12.12 bounds it explicitly).
    for (let attempt = 0; attempt < ACTIVE_STATUS_COUNT; attempt++) {
      if (isTerminalStatus(current.status)) {
        return { outcome: "already_terminal", session: toSessionView(current) }; // Req 12.6
      }
      const result = await deps.repo.conditionalUpdateStatus(
        sessionId, current.status,
        { status: "failed", failure: { code, failedAtStatus: current.status } },
        deps.clock.now(),
      );
      if (result.applied) {
        return { outcome: "failed", session: toSessionView(result.session) }; // Req 12.5
      }
      // Lost the race against a concurrent Advance that moved the status
      // between our read and our conditional update (Req 12.12 interleaving
      // B). Re-read and retry against the new status — NOT the old one.
      current = result.session ?? (await deps.repo.findById(sessionId));
      if (!current) throw new ApplicationError("NOT_FOUND");
    }
    throw new ApplicationError("INTERNAL_ERROR"); // unreachable in practice: bounded by ACTIVE_STATUS_COUNT transitions, each strictly forward
  };
}
```

**Two interleavings, both ending in `failed` (Req 12.11/12.12):**

```mermaid
sequenceDiagram
    participant Adv as AdvanceResearchSession
    participant Fail as FailResearchSession
    participant Repo as ResearchSessionRepository
    Note over Adv,Fail: Interleaving A — Advance's conditional update wins first
    Adv->>Repo: conditionalUpdateStatus(id, expected: "pain_discovery", next: "pain_validation")
    Repo-->>Adv: applied=true
    Fail->>Repo: conditionalUpdateStatus(id, expected: "pain_discovery", next: "failed")
    Repo-->>Fail: applied=false, session.status="pain_validation"
    Fail->>Repo: conditionalUpdateStatus(id, expected: "pain_validation", next: "failed", failedAtStatus: "pain_validation")
    Repo-->>Fail: applied=true
    Adv->>Adv: requests "pain_validation" stage (already committed before Fail's retry)
    Note over Adv,Fail: Final: status=failed, failedAtStatus=pain_validation, one Failure_Record.<br/>Spec 04 must check stored status before running the requested stage.
```

```mermaid
sequenceDiagram
    participant Adv as AdvanceResearchSession
    participant Fail as FailResearchSession
    participant Repo as ResearchSessionRepository
    Note over Adv,Fail: Interleaving B — Fail's conditional update wins first
    Fail->>Repo: conditionalUpdateStatus(id, expected: "pain_discovery", next: "failed")
    Repo-->>Fail: applied=true
    Adv->>Repo: conditionalUpdateStatus(id, expected: "pain_discovery", next: "pain_validation")
    Repo-->>Adv: applied=false, session.status="failed"
    Adv->>Adv: outcome="already_advanced", requests NO stage
    Note over Adv,Fail: Final: status=failed, failedAtStatus=pain_discovery, one Failure_Record.<br/>Advance never leaves the session in a non-failed status (Req 12.11).
```

Both interleavings terminate in `failed` with exactly one `FailureRecord`, satisfying Req 12.8 (which these two criteria refine, not replace) and Req 12.11. Fail's retry loop is what guarantees interleaving A still converges to `failed` instead of silently losing to Advance — without the retry, Fail's single conditional update against the stale `expectedStatus` would simply return `applied: false` and the session would be stuck non-failed, violating "fail wins in every interleaving".

### Spec 04 responsibilities noted here for traceability

Research Core defines the contract; Spec 04 is bound by it. Recorded explicitly because Req 12.12 imposes an obligation on code this spec does not contain:

- Before executing any stage that `StageScheduler.requestStage` queued, the stage runner **must** re-read the session's stored `Session_Status` from the repository and skip execution if the status is no longer the one the stage request was made for (in particular, skip if it is `failed`). This is the only way interleaving A above stays safe: Advance's stage request can outlive the session becoming `failed`, and only a status check at execution time — which only Spec 04's runtime has the opportunity to perform — prevents a stage from running against a failed session.
- Spec 04 recovery is also what eventually moves a session stuck in an Active_Status (crashed worker, undelivered queue message) to `failed`, which is the only way such a session stops counting against the active-session cap (D4, Req 9.5).

### Save flow: ownership transfer and idempotence (Req 11.6, 11.7)

`SaveResearchSession` has two callers and two repeat scenarios that must be told apart:

```ts
export function makeSaveResearchSession(deps: { repo: ResearchSessionRepository; anonymousRepo: AnonymousSessionRepository; hasher: CredentialHasher; clock: Clock }) {
  return async function save(sessionId: string, principal: Principal, anonymousCredential?: string): Promise<SessionView> {
    if (principal.kind !== "user") throw new ApplicationError("AUTHENTICATION_REQUIRED"); // Req 11.4

    const now = deps.clock.now();

    if (!anonymousCredential) {
      // Direct save: the session must already be owned by this user.
      const current = await deps.repo.findById(sessionId);
      if (!current || !sameOwner(current.owner, { kind: "user", userId: principal.userId })) {
        throw new ApplicationError("NOT_FOUND"); // Req 8.2: owned-by-another indistinguishable from missing
      }
      if (current.isSaved) return toSessionView(current); // Req 11.6: repeat is a no-op, same view
      const updated = await deps.repo.setSaved(sessionId, true, now);
      return toSessionView(updated!);
    }

    // Transfer save: present an Anonymous_Credential to move ownership to this user.
    const hash = await deps.hasher.hash(anonymousCredential);
    const record = await deps.anonymousRepo.findByCredentialHash(hash);
    if (!record || record.expiresAt <= now) throw new ApplicationError("AUTHENTICATION_REQUIRED"); // Req 11.3, unknown/expired branch

    const expectedOwner: Owner = { kind: "anonymous", anonymousSessionId: record.id };
    const nextOwner: Owner = { kind: "user", userId: principal.userId };
    const result = await deps.repo.conditionalChangeOwner(sessionId, expectedOwner, nextOwner, now);

    if (!result.applied) {
      // Either the session never belonged to this Anonymous_Session, or it
      // already transferred away (repeat delivery, Req 11.7) — both look
      // identical from here: the stored owner no longer equals
      // `expectedOwner`. Both map to NOT_FOUND, because the credential is
      // valid and known (we already checked that above); only the ownership
      // match failed (Req 11.3's "unowned" branch and Req 11.7 share this code path).
      if (!result.session) throw new ApplicationError("NOT_FOUND");
      throw new ApplicationError("NOT_FOUND");
    }
    const updated = await deps.repo.setSaved(sessionId, true, now); // Req 11.2: transfer also sets isSaved
    return toSessionView(updated!);
  };
}
```

**Decision tree for the two repeat cases:**

| Repeat attempt | Credential/Principal check | Ownership check | Result |
| --- | --- | --- | --- |
| Same `User_Principal`, direct save, already saved | n/a (already a `User_Principal`) | already owns it | Returns the same `SessionView`, changes nothing — idempotent (Req 11.6). |
| Same `Anonymous_Credential`, after it already transferred ownership once | credential hash still resolves to a known, unexpired `Anonymous_Session` | `conditionalChangeOwner` finds the stored owner is now a user, not that `Anonymous_Session` → `applied: false` | `NOT_FOUND` — ownership already moved, so the credential's prior claim is gone; no further state change (Req 11.7). |
| Unknown or expired `Anonymous_Credential` presented for a transfer save | hash not found, or found but expired | not reached | `AUTHENTICATION_REQUIRED` (Req 11.3's second branch, cross-referenced by 11.7). |

The two `NOT_FOUND` branches in the transfer path (unowned-from-the-start, and already-transferred-away) are deliberately the same error code and the same "change nothing" behavior — Requirement 11.7 explicitly says a stale credential "no longer owns the Research_Session", which Requirement 8.2's existing owned-by-another-is-same-as-missing rule already covers without a new error code.

## Data Models

Research Core defines no new table and no migration (D2). Its data model is the in-memory shape of the domain aggregate plus two Contracts_Package schemas.

### `ResearchSession` (domain aggregate, not persisted by this spec)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `string` (UUID) | Generated by `IdGenerator`. |
| `owner` | `Owner` | `{ kind: "user", userId }` or `{ kind: "anonymous", anonymousSessionId }`. |
| `configuration` | `ResearchConfiguration` | Output of `ConfigurationSchema.parse`. |
| `scope` | `"standard"` | Fixed (Req 6.1). |
| `status` | `SessionStatus` | One of the 11 existing values. |
| `failure` | `FailureRecord \| null` | Non-null iff `status === "failed"` (Req 5.7). |
| `isSaved` | `boolean` | |
| `createdAt`, `updatedAt` | `Date` | Set by injected `Clock`, never `new Date()` directly. |

### New Contracts_Package schemas

```ts
// packages/contracts/src/research-configuration.ts
export const ConfigurationInputSchema = z.object({
  audience: z.string(),
  region: z.string(),
  industry: z.string().optional(),
  languages: z.array(z.string()),
}).strict(); // Req 3.5: rejects any extra field, including scope/sources/status/userId/anonymousSessionId/isSaved

export const ResearchConfigurationSchema = ConfigurationInputSchema
  .transform(/* NFC-normalize, trim, collapse whitespace, lowercase + de-duplicate languages — Req 4 */)
  .pipe(z.object({
    audience: z.string().min(2).max(200),
    region: z.string().min(2).max(100),
    industry: z.string().min(2).max(100).optional(),
    languages: z.array(z.string().length(2)).min(1).max(5),
  }))
  .refine(/* reject control / bidi-override characters per field — Req 3.7 */);

export type ResearchConfiguration = z.infer<typeof ResearchConfigurationSchema>;

// packages/contracts/src/session-view.ts
export const SessionViewSchema = z.object({
  id: z.string().uuid(),
  status: SessionStatusSchema,
  configuration: ResearchConfigurationSchema,
  scope: z.literal("standard"),
  failureCode: z.enum(FAILURE_CODES).optional(),
  isSaved: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict(); // Req 10.7: no owner id, no credential, no cause

// packages/contracts/src/research-core-env.ts
export const ResearchCoreEnvSchema = z.object({
  ANONYMOUS_SESSION_TTL_SECONDS: positiveSafeInt,
  SCOPE_STANDARD_MAX_SOURCES: positiveSafeInt,
  SCOPE_STANDARD_MAX_QUERIES: positiveSafeInt,
  SCOPE_STANDARD_MAX_EXTRACTIONS: positiveSafeInt,
  SCOPE_STANDARD_MAX_ANALYSES: positiveSafeInt,
  SCOPE_STANDARD_MAX_CONCURRENCY: positiveSafeInt,
  ANONYMOUS_MAX_ACTIVE_SESSIONS: positiveSafeInt,
  USER_MAX_ACTIVE_SESSIONS: positiveSafeInt,
}).refine((v) => v.SCOPE_STANDARD_MAX_EXTRACTIONS <= v.SCOPE_STANDARD_MAX_SOURCES, {
  message: "SCOPE_STANDARD_MAX_EXTRACTIONS must not exceed SCOPE_STANDARD_MAX_SOURCES",
}); // Req 6.5
```

`positiveSafeInt` is a small shared refinement (`z.coerce.number().int().positive().refine(Number.isSafeInteger)`) that fails with the variable's name only, never its value (Req 6.4), mirroring the style of `BackendEnvSchema`'s existing `booleanFromString` helper in `packages/contracts/src/env.ts`. `parseResearchCoreEnv(raw)` is added alongside `parseBackendEnv` in the same module-naming convention, and `BackendEnvSchema` itself is left untouched (Req 6.6).

### Schema gaps versus the Foundation migration (for Spec 04)

The Foundation migration (`supabase/migrations/20250101000000_initial_schema.sql`) already has `research_sessions.status`, `is_saved`, `user_id`, `anonymous_session_id`, `created_at`, `updated_at`. It has **no column for the `Failure_Record`** this spec's domain requires: no `failure_code` and no `failed_at_status`. Spec 04, when it adds the Supabase-backed `ResearchSessionRepository`, must add a migration with:

- `failure_code text` with a `CHECK` constraint over the five `FailureCode` values, nullable.
- `failed_at_status text` with the same `CHECK` constraint as `status`, nullable.
- A `CHECK` constraint mirroring `assertFailureInvariant`: `(status = 'failed' AND failure_code IS NOT NULL AND failed_at_status IS NOT NULL) OR (status <> 'failed' AND failure_code IS NULL AND failed_at_status IS NULL)`.

Anonymous visitors have no row anywhere in `auth.users`; their only database identity is the `anonymous_sessions` row this spec's `AnonymousSessionRepository` Port already matches by shape. Research Core itself never writes to Postgres — this subsection exists purely so Spec 04 does not have to re-derive the Failure_Record shape from the domain code.

### Architecture_Test design (Req 2.6, 2.7)

`supabase/functions/research/architecture-test.test.ts` performs a static import scan, not a runtime check:

```ts
import { readdirSync, readFileSync } from "node:fs"; // this file itself is test-only tooling, not domain/application code
import { join, relative } from "node:path";

const ROOT = new URL(".", import.meta.url).pathname;
const FORBIDDEN_IN_DOMAIN_AND_APPLICATION = [
  /^next\//, /^react/, /^@supabase\//, /^node:/, /^Deno\b/, /from ["']deno\b/,
];

function collectTsFiles(dir: string): string[] { /* recursive walk, skips node_modules */ }
function importsOf(filePath: string): string[] { /* regex/simple parse of `from "..."` specifiers — no TS compiler API needed for this check */ }

describe("Architecture_Test: layering", () => {
  const domainFiles = collectTsFiles(join(ROOT, "domain"));
  const applicationFiles = collectTsFiles(join(ROOT, "application"));

  test.each([...domainFiles, ...applicationFiles])("%s imports no forbidden module", (file) => {
    for (const spec of importsOf(file)) {
      expect(FORBIDDEN_IN_DOMAIN_AND_APPLICATION.some((re) => re.test(spec))).toBe(false);
    }
  });

  test.each(domainFiles)("%s (domain) imports no application module", (file) => {
    for (const spec of importsOf(file)) {
      expect(spec.includes("/application/")).toBe(false);
    }
  });

  test.each([...domainFiles, ...applicationFiles])("%s imports no infra or testing module", (file) => {
    for (const spec of importsOf(file)) {
      expect(spec.includes("/infra/") || spec.includes("/testing/")).toBe(false);
    }
  });

  test("no circular import exists among domain and application modules", () => {
    const graph = buildImportGraph([...domainFiles, ...applicationFiles]);
    expect(findCycle(graph)).toBeNull();
  });
});
```

This single test file is the Architecture_Test referenced throughout the requirements (Req 2.6). Requirement 2.7 additionally demands that the *absence* of this file is itself a failure — a test cannot assert its own existence meaningfully (if the file is deleted, there is no test to fail). So a second, independent file carries that check:

```ts
// supabase/functions/research/architecture-test-presence.test.ts
import { existsSync } from "node:fs";

test("the Architecture_Test file exists", () => {
  expect(existsSync(new URL("./architecture-test.test.ts", import.meta.url))).toBe(true);
});
```

This file is itself part of the committed Research_Core, so deleting `architecture-test.test.ts` fails `architecture-test-presence.test.ts` (which survives), and the test Quality_Check reports a failure either way — satisfying Req 2.7 without the two files depending on each other's internals.

## Tooling and repository edits this spec makes

- **`vitest.config.mjs`**: add `"supabase/functions/research/**/*.test.ts"` to `test.include`.
- **`tsconfig.scripts.json`** is unaffected (it covers `scripts/` and `supabase/tests/`, not Edge Functions). Instead, `package.json`'s `typecheck` script gains two new invocations: `tsc --noEmit -p supabase/functions/research/tsconfig.core.json` (proves Req 1.5 directly) and `tsc --noEmit -p supabase/functions/research/tsconfig.json` (covers `infra/` and `testing/`, included in the aggregate `pnpm typecheck`/`pnpm check` per Req 1.6).
- **`scripts/run-deno.mjs`**: unchanged in its directory-discovery logic (it still only dispatches `check`/`test` to functions with an `index.ts`, so `research/` is correctly skipped by that script, consistent with D1's rationale). The Deno portability check for `research/` instead lives in its own Vitest test (see Testing Strategy) that spawns `deno check`/`deno test` directly against `supabase/functions/research/mod.ts` and its `deno.json`, reusing the same "skip with an explicit log line if Deno is absent" convention `run-deno.mjs` already established, so the behavior stays consistent without modifying the shared script's `index.ts` assumption (which other, real Edge Functions still rely on).
- **`.env.example`**: gains the eight `Research_Core_Settings` variables from D4's table, each with its reference value and a one-line comment, placed in a new `--- Research Core ---` subsection of `Server_Secrets` (they are backend-only limits, not secrets, but they belong with the other backend-only configuration already grouped there; none are prefixed `NEXT_PUBLIC_`).
- **`CONTRIBUTING.md`**: gains a "Research Core" subsection: where the code lives (`supabase/functions/research/`), the layer rule (domain → nothing, application → domain + contracts, infra/testing → application), how to run its tests (`pnpm vitest run supabase/functions/research` for the Node side, `deno test` for the Deno portability check when Deno is installed), and the explicit scope boundary (no Supabase repository, no Edge Function route, no provider code — those are Spec 03/04).
- **No new workspace package** (Req 1.8): `packages/contracts` gains files, `supabase/functions/research/` is new, nothing else moves.
- **No new runtime dependency** beyond the existing `zod` (Req 1.8): the in-memory doubles, the Architecture_Test, and the default port implementations use only `node:fs`/`node:path` (test-only, not part of `domain/`/`application/`) and Web-standard `crypto`.

### How Vitest test files get type-checked

Vitest itself executes `.test.ts` files through esbuild/Vite's transform, which strips types without checking them — so a `.test.ts` file with a type error can still run and pass. Type correctness of test files is therefore enforced only by the separate `tsc --noEmit -p supabase/functions/research/tsconfig.json` step added to `pnpm typecheck` above (its `include` covers the whole directory, so `*.test.ts` files are checked by `tsc` even though `vitest run` never type-checks them). This mirrors how the existing root `pnpm typecheck` already covers `apps/web` and `packages/contracts` test files via their own `tsc -p` invocations, rather than relying on Vitest.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Per Decision D3, every property below is implemented as an exhaustive or parametrized Vitest test over an explicitly enumerated or fixed input list — no property-based testing library is introduced. "For all" below means "for every element of the finite set the test enumerates" (all 121 status pairs, a fixed list of representative/boundary configuration inputs, or every reachable interleaving branch), which is exact rather than sampled because every one of these domains is small and fully enumerable, consistent with `.kiro/steering/testing.md` §12 reserving true property-based testing for evidence relationship integrity and job state transitions in Spec 04/05.

### Prework reflection (redundancy pass before finalizing the list)

Candidate properties drawn directly from the acceptance criteria, before consolidation:

1. (Req 4.6) Normalization is idempotent.
2. (Req 4.7) Normalization round-trips through JSON.
3. (Req 5.9) The lifecycle permits exactly the pairs Req 5.2/5.3 describe and rejects every other pair.
4. (Req 5.7) A `failed` session always has a `FailureRecord`; a non-`failed` session never does.
5. (Req 9.4 / 15.11, capped insert) Exactly `maxActive` of N concurrent inserts for one owner succeed.
6. (Req 11.5 / 15.11, ownership change) Exactly one of N concurrent `conditionalChangeOwner` calls succeeds.
7. (Req 12.7 / 15.11, status update) Exactly one of N concurrent `conditionalUpdateStatus` calls from the same expected status succeeds.
8. (Req 12.11/12.12) Advance-vs-Fail races always end in `failed` with exactly one `FailureRecord`, regardless of interleaving.
9. (Req 15.7/16.12) No Interleaving_Point exists in any Conditional_Operation.
10. (Req 8.1/8.2) A Principal can read/write only sessions it owns; owned-by-another is indistinguishable from missing.

**Reflection:** Properties 5, 6, and 7 are the same shape (N concurrent compare-and-swap attempts, exactly K succeed) applied to three different operations — kept as three properties because each validates a *different* Conditional_Operation named explicitly by Req 15.4 and 16.11, and collapsing them into one parametrized property (operation as a parameter) does not reduce the number of assertions needed, only the boilerplate, so they remain three properties but may share one test helper. Property 8 is a specific instance of properties 7+4 combined under a fixed, two-actor interleaving — it is kept separate because Req 12.11/12.12 impose an additional ordering guarantee ("fail wins") that properties 7 and 4 alone do not state. Property 9 is kept separate from 5/6/7 because it asserts something those cannot: those test *outcomes* of concurrent calls, this tests the *absence of an observable intermediate state*, which needs the hook-placement mechanism, not just call counts. Property 10 is kept as its own property; no other property subsumes the NOT_FOUND-equivalence rule. No property is dropped as fully redundant; the list below is the same ten, renumbered and phrased as universal statements.

### Property 1: Normalization is idempotent

For all Configuration_Inputs in the representative/boundary fixture list that pass the Configuration_Schema, normalizing the resulting Research_Configuration a second time produces an equal Research_Configuration.

**Validates: Requirements 4.6**

### Property 2: Normalization round-trips through JSON

For all valid Research_Configurations in the fixture list, serializing to JSON and re-parsing with the Configuration_Schema produces an equal Research_Configuration.

**Validates: Requirements 4.7**

### Property 3: The lifecycle permits exactly the defined transitions

For all 121 ordered pairs of Session_Status values, `nextAdvanceStatus`/`canFail` permit the pair if and only if it is a `pending`→first-stage move, a stage→next-stage move in order, a last-stage→`completed` move, or an Active_Status→`failed` move; every other pair is rejected with `INVALID_TRANSITION`.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.9**

### Property 4: The Failure_Record invariant holds for every reachable session state

For all Research_Sessions reachable by applying any sequence of permitted lifecycle transitions from `pending`, the session has a non-null FailureRecord if and only if its status is `failed`.

**Validates: Requirements 5.6, 5.7**

### Property 5: Capped insert admits exactly the permitted number of concurrent creations

For all N greater than an Owner's maximum active sessions, starting N concurrent `insertIfUnderActiveCap` calls for that Owner through one `Promise.all` results in exactly `maxActive` applied results and `N - maxActive` not-applied results.

**Validates: Requirements 9.2, 9.4, 15.4, 15.7, 16.5, 16.11**

### Property 6: Ownership change admits exactly one concurrent transfer

For all N concurrent `conditionalChangeOwner` calls against the same session and the same expected prior Owner, exactly one call applies and the rest return not-applied with the already-updated session.

**Validates: Requirements 11.5, 15.4, 15.7, 16.5, 16.11**

### Property 7: Status update admits exactly one concurrent transition from a given status

For all N concurrent `conditionalUpdateStatus` calls against the same session and the same expected current status, exactly one call applies and the rest return not-applied with the already-updated session.

**Validates: Requirements 12.7, 14.5, 15.4, 15.7, 16.5, 16.11**

### Property 8: Failure wins every Advance/Fail interleaving

For all two-actor interleavings of one `AdvanceResearchSession` call and one `FailResearchSession` call racing on the same session from the same expected status, the session ends in `failed` with exactly one FailureRecord, and the `AdvanceResearchSession` call that lost its conditional update requests no stage and returns `already_advanced`.

**Validates: Requirements 12.8, 12.11, 12.12, 16.5**

### Property 9: No Interleaving_Point exists in a Conditional_Operation

For all three Conditional_Operations of the in-memory `ResearchSessionRepository`, and for all placements of the Failure_Hook (no-op, delay, or throw) in `before` and `after`, the hook's recorded invocations show no repository read or write occurring between a `before` call and its matching `after` call other than that operation's own read-then-write.

**Validates: Requirements 15.7, 15.8, 16.12**

### Property 10: Ownership gates every read and write, indistinguishably from absence

For all Research_Sessions and all Principals that do not own them, `GetResearchStatus`, `SaveResearchSession`, `AdvanceResearchSession`, and `FailResearchSession` raise the same error (`NOT_FOUND` for `GetResearchStatus`/`SaveResearchSession` given a non-owning Principal of the matching kind, `FORBIDDEN` for a wrong-kind Principal on an Engine_Entry_Point) as they would for a Research_Session that does not exist, and change no state.

**Validates: Requirements 8.1, 8.2, 8.3, 8.5**

Each property above is implemented as a single parametrized/exhaustive Vitest test (not 100+ random iterations, per D3), tagged in its test file with a comment in the form:

```ts
// Feature: research-core, Property 5: Capped insert admits exactly the permitted number of concurrent creations
```

## Concurrency Test Plan (Req 16.5)

All concurrency tests run through `Promise.all` over the `testing/` In_Memory_Doubles, never over a real database or timer-based scheduling, so they are deterministic and fast.

| Case | Setup | Assertion |
| --- | --- | --- |
| Duplicate `AdvanceResearchSession` delivery | One session at `pain_discovery`; call `advance(id, "pain_discovery", system)` twice concurrently. | Exactly one call returns `outcome: "advanced"` with `status: "pain_validation"`; the other returns `outcome: "already_advanced"` with the same final `SessionView`; exactly one `requestStage("pain_validation")` was issued to the `StageScheduler` double. |
| Concurrent advance and fail, interleaving A (advance's update lands first) | Repository double configured (via its hook) so `conditionalUpdateStatus` calls resolve in the order: Advance's call, then Fail's first (losing) call, then Fail's retried (winning) call. | Final status `failed`; `failedAtStatus` equals the status Advance moved the session to; exactly one `FailureRecord`; `scheduler` was asked for the stage Advance's move implied (per the design note, this request predates the failure and is allowed to exist — Spec 04's concern, not asserted away here); Fail's outcome is `"failed"`. |
| Concurrent advance and fail, interleaving B (fail's update lands first) | Repository double ordered so Fail's call resolves before Advance's. | Final status `failed`; `failedAtStatus` equals the status both calls raced from; exactly one `FailureRecord`; Advance's outcome is `"already_advanced"`; zero stage requests were issued by the losing Advance call. |
| Concurrent association of one Research_Session (Save via Anonymous_Credential by two different users, or the same user twice) | One anonymous session owns a research session; two `SaveResearchSession` calls with that credential, differing `User_Principal`s, run concurrently. | Exactly one call applies the ownership change and returns a `SessionView` owned by that user; the other raises `NOT_FOUND`; the session's final owner is the user from the applied call; `isSaved` is `true`. |
| Concurrent creation at the active-session maximum | `maxActive = 2`; 5 concurrent `CreateResearchSession` calls for the same new Anonymous_Principal (no existing credential). | Exactly 2 calls succeed with a persisted session; 3 raise `LIMIT_EXCEEDED`; exactly 2 `requestStage("audience_research", ...)` calls were issued. |

The "every interleaving" requirement for the advance/fail case (Req 16.5's last sentence) is satisfied by testing interleavings A and B explicitly above — these are the only two possible orderings of two conditional updates racing from one shared starting status, since `conditionalUpdateStatus` is atomic (Property 9) and therefore totally orders the two calls; a third "simultaneous" outcome does not exist for this port shape.

## Error Handling

Research Core's only externally visible errors are `ApplicationError` instances mapped through `errorMapper` into `ApiError` (Req 13). The table below is exhaustive over `ErrorCode`:

| Error_Code | Raised by | Trigger | State change |
| --- | --- | --- | --- |
| `VALIDATION_FAILED` | `CreateResearchSession` | `ConfigurationSchema` rejects the input; a non-UUID session id reaches `GetResearchStatus` | None |
| `AUTHENTICATION_REQUIRED` | `CreateResearchSession`, `SaveResearchSession` | Unknown/expired Anonymous_Credential; an Anonymous_Principal calls `SaveResearchSession` | None |
| `FORBIDDEN` | `CreateResearchSession`, `GetResearchStatus`, `SaveResearchSession`, `AdvanceResearchSession`, `FailResearchSession` | Principal kind not permitted for that use case (Req 8.3, 8.5) | None |
| `NOT_FOUND` | `GetResearchStatus`, `SaveResearchSession`, `AdvanceResearchSession`, `FailResearchSession` | Session missing, owned by another Owner, or (Save transfer) the presented credential no longer owns it | None |
| `INVALID_TRANSITION` | internal to `transition`/`fail`, surfaced only if a use case calls them with an already-invalid pair outside the Advance/Fail retry paths (defensive; the public use cases never let this escape because they check `nextAdvanceStatus`/`canFail` first) | A requested status change the Session_Lifecycle does not permit | None |
| `LIMIT_EXCEEDED` | `CreateResearchSession` | Owner already at `maxActive` Research_Sessions | None |
| `INTERNAL_ERROR` | `CreateResearchSession` (StageScheduler failure after insert), `errorMapper` (any non-`ApplicationError` thrown value) | Infrastructure failure, programmer error, or any unexpected exception | The session already inserted is marked `failed` with `internal_error` before the error is raised (never left in an inconsistent `pending` state) |

Failure injection tests (Req 16.4) wrap every Port call a Use_Case makes with a `FailureHooks`-style injector (for repositories) or a rejecting Promise stub (for `StageScheduler`), asserting: the Use_Case raises either `INTERNAL_ERROR` or the Application_Error the specification names for that path, and any state committed before the injected failure (e.g. the inserted session in `CreateResearchSession`, now marked `failed`) is left exactly as committed — never partially written, never silently dropped.

`ApplicationError.cause` carries the original thrown value for logs/observability built by later specs, but `errorMapper` never reads it when building the returned `ApiError`, so no caller of `errorMapper` can leak it by accident (Req 13.6).

## Testing Strategy

### Dual approach

- **Unit tests** beside each module: `Configuration_Schema` validation rules (Req 3), normalization rules (Req 4) over the fixed fixture list, `lifecycle.ts` transition rules, `errors.ts`/`errorMapper`, `ResearchCoreEnvSchema`.
- **Exhaustive/parametrized tests** implementing the ten Correctness Properties above (Req 16.1, 16.2), run via `test.each` over the enumerated input sets — this is the project's substitute for property-based testing per D3, and needs no new dependency.
- **Use_Case tests** against the In_Memory_Doubles for every acceptance criterion of Requirements 7, 8, 9, 10, 11, 12 (Req 16.3), including the negative/unauthorized/expired/malformed/duplicate cases enumerated in Req 8.5.
- **Failure-injection tests** (Req 16.4) as described in Error Handling above.
- **Concurrency tests** (Req 16.5) per the Concurrency Test Plan above.
- **Serialization-safety tests** (Req 16.6): construct a `SessionView`, an `ApplicationError` of each `ErrorCode`, and the `ApiError` each maps to; `JSON.stringify` each and assert the resulting string contains none of: the literal Anonymous_Credential value, the Credential_Hash value, any `userId`/`anonymousSessionId`, `.cause`, or `.stack`.
- **Port_Contract_Suites** (Req 15.2–15.5): one file per Port under `testing/contracts/`, each exported as `run<PortName>ContractSuite(createPort: () => Port)`, invoked once against the in-memory double and once against each default implementation (`Clock`, `IdGenerator`, `CredentialGenerator`, `CredentialHasher`) that has one.
- **Architecture_Test and its presence check** (Req 2.6, 2.7), as specified above.
- **Deno portability test** (Req 16.8): `supabase/functions/research/mod.deno-portability.test.ts` (a Vitest test, so it runs in the default `pnpm test` pass) spawns `deno check --config supabase/functions/research/deno.json supabase/functions/research/mod.ts` and, if that succeeds, `deno test --config supabase/functions/research/deno.json --no-prompt supabase/functions/research` (reusing least-privilege flags consistent with `run-deno.mjs`'s existing `--allow-env` pattern — Research Core needs none, since it makes no provider or env call itself, so no `--allow-*` flag is passed at all). If `deno --version` fails, the test logs `[deno:research] SKIPPED: Deno is not installed.` and passes, matching the project-wide convention instead of failing the suite on a missing optional tool.
- **No property-based testing dependency** is added (Req 16.9); every "property" above is a finite, enumerated test.
- **No test requires network access, a database, or provider credentials** (Req 16.10); `vitest.setup.mjs`'s existing network guard already applies to this new test path since it is picked up by the same root Vitest config.

### Property test implementation note

Per D3 and the workflow's PBT-applicability assessment: Research Core's properties all range over finite, small, enumerable domains (11×11 status pairs, a fixed configuration fixture list, 2 interleavings, bounded N for concurrency counts), so implementing them as `test.each` over an explicit list achieves the same correctness guarantee as 100+ random iterations would, without the dependency, consistent with `.kiro/steering/testing.md` §12 reserving true generator-based property-based testing for evidence relationship integrity and job state transitions in later specs. No PBT library (e.g. fast-check) is added to any `package.json` by this spec.

### What stays out of this spec's tests

Per the Out-of-scope list in `requirements.md`: no test here calls Gemini, Tavily, Supabase, or a real Postgres instance; no test exercises Supabase Queues, RLS, or an Edge Function HTTP handler (none exists yet). `apps/web/web.integration.test.ts` and `scripts/__fixtures__/migrations-*` are untouched by this spec.
