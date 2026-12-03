# Requirements Document

## Introduction

This document defines Spec 02 (Research Core) of the Problem Hunter roadmap. Research Core is the framework-independent business foundation that manages research sessions and coordinates research operations. It delivers the research domain entities and invariants, the research session lifecycle as a state machine over the eleven Session_Status values, research configuration validation and normalization, the fixed `standard` research scope, the ownership model for registered users and anonymous visitors, application use cases written against application-defined ports, in-memory test doubles for those ports with controllable interleaving, reusable port contract test suites, the Research Engine boundaries, a Failure_Code selection rule, an application error taxonomy normalized to the existing `ApiError` contract, and usage limits for visitors.

Research Core builds on Foundation (Spec 01). It reuses the existing `packages/contracts` package, the `research_sessions`, `anonymous_sessions`, and `research_jobs` tables, the Vitest and Deno test tooling, and the Health_Function pattern. It changes none of them except by adding new shared schemas to the Contracts_Package and by the tooling and documentation edits fenced in Requirement 21.

Research Core is independent of Next.js, Supabase, Gemini, Tavily, and every other external provider and infrastructure implementation. It is testable without network access, provider credentials, or a database. It runs unchanged under Node.js (Vitest) and Deno, and a parity test proves this (Requirement 1).

**Out of scope (owned by other specs):**

- LLM, Search, Extraction, and Cache provider interfaces and adapters, and the mapping of normalized provider errors to Failure_Codes (Spec 03).
- Supabase Queues integration, job management implementation, stage orchestration runtime, caches, request deduplication, retry and recovery implementation, and the Shared Research Pool infrastructure (Spec 04).
- The four agents, the Evidence Registry, claims, market gaps, opportunities, and the classification of invalid AI output as a Failure_Code (Spec 05).
- User interface, personal library, product specification generation, and exports (Spec 06).
- Row Level Security policies, rate limiting infrastructure (including the Usage_Limiter implementation), SSRF protection, prompt injection protection, and cross-platform hardening (Spec 07). Security rules are still built into the behavior and tests of Research Core, as required by `.kiro/steering/spec-roadmap.md`.
- Supabase-backed repository implementations, Edge Function entry points (`research-create`, `research-status`, and related routes), and database migrations. Requirement 21 records this boundary, and Decision D2 records the alternative that was not chosen.

**Decisions** D1 to D4 are listed at the end of this document with the outcome that was approved. Requirements 1, 5, 10, 17, 20, and 21 reference those outcomes.

## Glossary

- **Research_Core**: The framework-independent Domain_Layer and Application_Layer code, the shared schemas it adds to the Contracts_Package, the default Web-standard port implementations of Requirement 11, the In_Memory_Doubles, the Port_Contract_Suites, and the Parity_Suite, all delivered by this spec.
- **Domain_Layer**: The part of Research_Core that holds entities, value objects, invariants, and the Session_Lifecycle, with no dependency on the Application_Layer or on infrastructure.
- **Application_Layer**: The part of Research_Core that holds Use_Cases, ports, Application_Errors, and the Error_Mapper. The Application_Layer depends on the Domain_Layer and on the Contracts_Package only.
- **Contracts_Package**: The shared package at `packages/contracts` that holds Zod schemas and inferred types.
- **Monorepo**: The single Git repository `problem-hunter`.
- **Quality_Check**: A repository-level command that runs type checking, linting, formatting verification, or tests, as defined in Foundation.
- **Server_Secret**: A credential that must remain server-side, as defined in Foundation. For Research_Core this includes every Anonymous_Credential.
- **Session_Status**: One of the eleven values `pending`, `audience_research`, `pain_discovery`, `pain_validation`, `market_research`, `market_gap_analysis`, `opportunity_generation`, `opportunity_evaluation`, `evidence_audit`, `completed`, `failed`.
- **Research_Stage**: One of the eight Session_Status values from `audience_research` to `evidence_audit`, in that order.
- **Active_Status**: A Session_Status other than `completed` and `failed`.
- **Terminal_Status**: `completed` or `failed`.
- **Session_Lifecycle**: The state machine over the Session_Status values defined in Requirement 7.
- **Research_Session**: The Domain_Layer aggregate that represents one research run, with an identifier, an Owner, a Research_Configuration, the Research_Scope, a Session_Status, an optional Failure_Record, a saved flag, and creation and update timestamps.
- **Configuration_Input**: The untrusted data submitted by a client to start research.
- **Research_Configuration**: The validated and normalized audience, region, optional industry, and languages of a Research_Session.
- **Configuration_Schema**: The Zod schema in the Contracts_Package that validates and normalizes a Configuration_Input into a Research_Configuration.
- **Research_Scope**: A named set of research limits. The only Research_Scope is `standard`.
- **Scope_Limits**: The numeric limits of a Research_Scope: maximum sources, maximum queries, maximum extractions, maximum analyses, and maximum concurrency.
- **Research_Core_Env**: The set of required backend configuration variables of Research_Core listed in Requirement 20 criterion 7, validated at startup by the `ResearchCoreEnvSchema` of the Contracts_Package.
- **Failure_Code**: One of a closed set of failure classes defined in Requirement 8.
- **Failure_Code_Rule**: The selection rule of Requirement 8 criteria 8 to 16, together with the tie-break criteria 21 to 27, that determines which Failure_Code a failure receives.
- **Failure_Record**: The pair of a Failure_Code and the Session_Status (`failed_at_status`) that the Research_Session had when the failure was recorded.
- **Principal**: The authenticated caller of a Use_Case, resolved by the presentation boundary from verified credentials and never from request body fields. A Principal is a User_Principal, an Anonymous_Principal, or a System_Principal.
- **User_Principal**: A Principal that carries the identifier of a registered user whose identity the presentation boundary has verified through Supabase Auth.
- **Anonymous_Principal**: A Principal that carries an Anonymous_Credential presented by a visitor, or no credential for a visitor who has no Anonymous_Session yet.
- **System_Principal**: A Principal for trusted backend execution (the Research_Engine). A System_Principal is never constructed from request data.
- **Owner**: The party that owns a Research_Session: either a registered user or an Anonymous_Session.
- **Anonymous_Session**: A temporary visitor identity with an identifier, a Credential_Hash, a creation timestamp, and an expiration timestamp.
- **Anonymous_Credential**: A secret random value that proves control of an Anonymous_Session.
- **Credential_Hash**: The cryptographic hash of an Anonymous_Credential. Only the Credential_Hash is stored.
- **Port**: An interface defined by the Application_Layer that infrastructure implements.
- **In_Memory_Double**: A deterministic, network-free implementation of a Port used by automated tests, with controllable failure injection and Checkpoints.
- **Checkpoint**: A named point of an In_Memory_Double operation, either `before:<operation>` or `after:<operation>`, at which a test can pause a call and release it explicitly.
- **Checkpoint_Trace**: The ordered list of Checkpoints that the calls of one test reached, recorded by the In_Memory_Doubles of that test in one shared recorder, with the call that reached each Checkpoint.
- **Use_Case_Input_Schema**: A Zod schema of the Contracts_Package that validates the input of a Use_Case: the Research_Session identifier, the Anonymous_Credential format, the advance request (Research_Session identifier and expected Session_Status), and the fail request (Research_Session identifier and Failure_Code).
- **Port_Contract_Suite**: A reusable test function, parameterized by a factory that creates the Port implementation under test, that asserts the contract of one Port.
- **Capped_Insert**: The conditional operation of the research session repository Port that inserts a new Research_Session only when the Owner has fewer Research_Sessions in an Active_Status than a maximum supplied by the caller.
- **Use_Case**: An Application_Layer operation that coordinates domain behavior through Ports: `CreateResearchSession`, `GetResearchStatus`, `GetResearchResults`, `SaveResearchSession`, `AdvanceResearchSession`, and `FailResearchSession`.
- **Research_Engine**: The backend capability that coordinates the research lifecycle across requests. In Research_Core the Research_Engine boundary consists of the Engine_Entry_Points and the Stage_Scheduler Port.
- **Engine_Entry_Points**: The `AdvanceResearchSession` and `FailResearchSession` Use_Cases, callable only by a System_Principal.
- **Stage_Scheduler**: The Port through which the Application_Layer requests that a Research_Stage be queued for execution.
- **Usage_Limiter**: The Port through which the Application_Layer decides whether an action is allowed.
- **Usage_Subject**: The opaque string used for usage limiting: a registered user identifier, an Anonymous_Session identifier, or an opaque client key supplied by the presentation boundary for a visitor who has no Anonymous_Session yet.
- **Session_View**: The user-facing representation of a Research_Session defined by the Contracts_Package, which contains no ownership identifier and no credential data.
- **Results_Shell**: The response of `GetResearchResults`: a Session_View and a flag that states whether results are ready. Result content is added by later specs.
- **Application_Error**: A typed error raised by the Application_Layer with an Error_Code, a fixed user-safe message, and an optional internal cause that is never serialized.
- **Error_Code**: One of `VALIDATION_FAILED`, `AUTHENTICATION_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `RATE_LIMITED`, `INTERNAL_ERROR`.
- **Error_Mapper**: The function that converts any thrown value into an `ApiError` of the Contracts_Package.
- **Architecture_Test**: An automated test that inspects module imports and fails when a dependency rule is violated.
- **Parity_Suite**: The single module under `supabase/functions/research/parity/` that exercises the public API of Research_Core deterministically and produces a JSON digest.
- **Golden_Digest**: The one committed JSON file that holds the expected digest of the Parity_Suite.

## Requirements

### Requirement 1: Framework-Independent and Runtime-Portable Core

**User Story:** As a maintainer, I want the research domain and application code to be independent of frameworks, providers, and runtimes, and I want that portability proven by tests, so that business rules are testable in isolation and run unchanged in Node.js and Deno.

#### Acceptance Criteria

1. THE Domain_Layer and THE Application_Layer SHALL import no module from Next.js, React, a Supabase client library, a provider SDK, a Node.js built-in module, or the `Deno` namespace.
2. THE Research_Core SHALL use explicit `.ts` extensions in relative imports and SHALL resolve under both the Node.js test runner and the Deno runtime without Node.js-specific shims.
3. WHEN the test Quality_Check runs, THE Research_Core tests SHALL execute without network access, without a database, and without provider credentials.
4. THE Research_Core SHALL be located in one place in the Monorepo that satisfies all of the following: the Contracts_Package receives schemas only and no business logic; no new workspace package exists without a recorded justification; the Research_Engine execution code remains under `supabase/functions/research/` as required by `.kiro/steering/project-structure.md`; and `apps/web` contains no Research_Core logic.
5. THE location of Research_Core SHALL be covered by the type check, lint, format verification, and test Quality_Checks of the aggregate `pnpm check` command.
6. THE design document SHALL record the selected location and the reason for it (Decision D1).
7. THE Research_Core SHALL include one Parity_Suite module that exercises the public API of Research_Core deterministically, covering the exported names of the `mod.ts` entry, all 121 ordered pairs of the Session_Lifecycle, the normalization of a fixed set of Configuration_Inputs, the Credential_Hash of a fixed Anonymous_Credential, and the Error_Mapper outputs for a fixed set of inputs, and that produces a JSON digest of the results.
8. THE Research_Core SHALL include one Vitest test and one Deno test that import the same Parity_Suite module through the same relative path and assert that the produced digest equals the one committed Golden_Digest file, and THE Vitest configuration SHALL exclude the `*.deno.test.ts` files from the Node.js run.
9. THE Deno parity test SHALL run with no Deno permissions granted, and THE Golden_Digest SHALL be loaded through a static module import and not through a file system API.
10. THE Research_Core SHALL include a test that the Zod version resolved in the `deno.lock` of `supabase/functions/research/` equals the Zod version resolved in `pnpm-lock.yaml`.
11. THE Architecture_Test SHALL fail WHEN a Domain_Layer or Application_Layer module imports a module with the `node:` prefix or a bare Node.js built-in module name, AND THE Research_Core SHALL type check the Domain_Layer and the Application_Layer under a TypeScript configuration that includes no Node.js type definitions, because the Deno type check does not reject `node:` imports.
12. THE Deno test step SHALL execute only the `*.deno.test.ts` files of the Research_Core directory and SHALL grant that directory no Deno permission.
13. IF Deno is absent AND the environment variable `DENO_REQUIRED` is not set, THEN THE Deno check and test steps SHALL be skipped with an explicit log line.
14. IF Deno is absent AND `DENO_REQUIRED=1`, THEN THE Deno check and test steps SHALL fail instead of being skipped, AND THE aggregate check used in continuous integration SHALL set `DENO_REQUIRED=1`.
15. THE Research_Core SHALL be type-checked by `tsc` through a dedicated TypeScript project at `supabase/functions/research/tsconfig.json` that includes no Node.js type definitions, AND THE root `typecheck` script SHALL run that project independently of whether Deno is installed, so that the skipped Deno check of criterion 13 never leaves the Research_Core without a type check. This project is the one that Requirement 1 criterion 11 refers to.
16. THE `tsc` project of criterion 15 SHALL exclude the `*.deno.test.ts` files, AND THE Deno check step SHALL check those files with `deno check`.
17. THE design document SHALL record how the Vitest test files of the Research_Core directory are type-checked under criterion 15.

### Requirement 2: Architectural Layering and Dependency Rules

**User Story:** As an architect, I want the layer boundaries of `architecture.md` enforced by tests, so that dependencies keep pointing inward.

#### Acceptance Criteria

1. THE Domain_Layer SHALL depend on no module of the Application_Layer and on no infrastructure module.
2. THE Application_Layer SHALL depend on no infrastructure implementation and SHALL reach persistence, time, identifiers, credentials, scheduling, and usage limiting only through Ports.
3. THE Research_Core SHALL define each Port in the Application_Layer and SHALL place each Port implementation outside the Domain_Layer and the Application_Layer.
4. THE Research_Core SHALL contain no circular import between modules.
5. THE Research_Core SHALL include an Architecture_Test that fails when a Domain_Layer or Application_Layer module breaks rule 1 or rule 2, breaks Requirement 1 criterion 1, or breaks Requirement 20 criterion 12 (Zod imported other than through the Contracts_Package).
6. THE Domain_Layer and THE Application_Layer SHALL contain no provider-specific type, no SQL, and no HTTP type.

### Requirement 3: Research Configuration Validation

**User Story:** As a visitor, I want my research request validated against clear rules, so that invalid or abusive input is rejected before any research starts.

#### Acceptance Criteria

1. THE Configuration_Schema SHALL accept a Configuration_Input with the fields `audience`, `region`, `languages`, and an optional `industry`.
2. THE Configuration_Schema SHALL require `audience` to contain between 2 and 200 characters, `region` between 2 and 100 characters, and `industry`, when present, between 2 and 100 characters, each measured after normalization.
3. THE Configuration_Schema SHALL require `languages` to contain between 1 and 5 entries, each an ISO 639-1 language code.
4. IF a Configuration_Input omits `audience`, `region`, or `languages`, THEN THE Configuration_Schema SHALL return a validation failure that names the missing field.
5. IF a Configuration_Input contains a field other than `audience`, `region`, `industry`, and `languages`, THEN THE Configuration_Schema SHALL return a validation failure. This includes the fields `scope`, `sources`, `status`, `userId`, `anonymousSessionId`, and `isSaved`.
6. IF a text field of a Configuration_Input is not a string, or `languages` is not an array of strings, THEN THE Configuration_Schema SHALL return a validation failure.
7. IF a text field contains a Unicode control character other than ordinary whitespace, or a bidirectional override or isolate character (U+202A to U+202E and U+2066 to U+2069), THEN THE Configuration_Schema SHALL return a validation failure.
8. IF a `languages` entry is not an ISO 639-1 code, THEN THE Configuration_Schema SHALL return a validation failure that names the `languages` field.
9. IF a Configuration_Input fails validation, THEN THE Configuration_Schema SHALL return failure details that contain field paths and rule names only and SHALL NOT contain the rejected input values.
10. THE Configuration_Schema SHALL live in the Contracts_Package so that the Web_App and the backend validate with one definition, and the Web_App validation SHALL NOT replace server-side validation.

### Requirement 4: Research Configuration Normalization

**User Story:** As a developer, I want configuration values normalized to one canonical form, so that equal requests produce equal sessions and later cache keys stay consistent.

#### Acceptance Criteria

1. WHEN a Configuration_Input passes validation, THE Configuration_Schema SHALL produce a Research_Configuration whose text fields are Unicode NFC normalized, trimmed, and have each run of whitespace replaced by a single space.
2. WHEN `industry` is absent or empty after trimming, THE Configuration_Schema SHALL produce a Research_Configuration with no industry value.
3. WHEN a language code is submitted, THE Configuration_Schema SHALL lowercase the code.
4. WHEN `languages` contains duplicate codes after lowercasing, THE Configuration_Schema SHALL remove later duplicates and keep the order of first occurrence.
5. THE Configuration_Schema SHALL preserve the letter case of `audience`, `region`, and `industry` apart from the normalization of criterion 1.
6. FOR ALL valid Configuration_Inputs, normalizing the Research_Configuration again SHALL produce an equal Research_Configuration (idempotence).
7. FOR ALL valid Research_Configurations, serializing to JSON and parsing the JSON with the Configuration_Schema SHALL produce an equal Research_Configuration (round-trip property).

### Requirement 5: Research Scope

**User Story:** As an operator, I want every research session to use the default `standard` scope with limits configured on the backend, so that users never choose scopes or sources and resource consumption stays bounded.

#### Acceptance Criteria

1. THE Contracts_Package SHALL export a schema for the Research_Scope that contains exactly the value `standard`.
2. WHEN a Research_Session is created, THE Application_Layer SHALL assign the Research_Scope `standard` regardless of the content of the Configuration_Input.
3. THE Research_Core SHALL define Scope_Limits as five positive integers: maximum sources, maximum queries, maximum extractions, maximum analyses, and maximum concurrency.
4. THE Application_Layer SHALL obtain the Scope_Limits of a Research_Scope through a Port, so that the limits are configurable from the backend and never supplied by a client.
5. IF a Scope_Limits value is missing, is not a positive integer, or is not a safe integer, THEN THE Scope_Limits validation SHALL fail with an error that names the offending limit, and the configuration variable of criterion 8 when the value comes from configuration, and does not print its value.
6. THE Research_Session SHALL store only the Research_Scope name, and THE Research_Engine SHALL read the current Scope_Limits through the Port when a stage executes.
7. THE Research_Core SHALL accept no field, argument, or Port that lets a client select information sources.
8. THE Scope_Limits of the Research_Scope `standard` SHALL be supplied by the Research_Core_Env variables `SCOPE_STANDARD_MAX_SOURCES`, `SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_EXTRACTIONS`, `SCOPE_STANDARD_MAX_ANALYSES`, and `SCOPE_STANDARD_MAX_CONCURRENCY`, each required and validated at startup as stated in Requirement 20 criterion 7.

### Requirement 6: Research Session Entity and Invariants

**User Story:** As a developer, I want the Research_Session to enforce its own invariants, so that invalid sessions cannot exist in memory or reach persistence.

#### Acceptance Criteria

1. THE Domain_Layer SHALL define the Research_Session with an identifier, an Owner, a Research_Configuration, the Research_Scope, a Session_Status, an optional Failure_Record, a saved flag, a creation timestamp, and an update timestamp.
2. THE Domain_Layer SHALL create a Research_Session with the status `pending`, no Failure_Record, and a saved flag of false.
3. THE Domain_Layer SHALL reject the creation of a Research_Session that has no Owner.
4. THE Domain_Layer SHALL represent the Owner as a discriminated union of a registered user identifier and an Anonymous_Session identifier.
5. THE Research_Session SHALL hold a Failure_Record if and only if its status is `failed`.
6. THE Research_Session SHALL have a saved flag of true only when its Owner is a registered user.
7. THE Research_Session SHALL keep its update timestamp greater than or equal to its creation timestamp after every change.
8. THE Research_Session SHALL change its status only through the Session_Lifecycle operations of Requirement 7.
9. THE Research_Session SHALL receive its identifier from the IdGenerator Port and its timestamps from the Clock Port, and SHALL NOT read the system time or generate random values directly.
10. THE Domain_Layer SHALL define an Anonymous_Session entity that is expired at or after its expiration timestamp and is valid before it.

### Requirement 7: Session Lifecycle State Machine

**User Story:** As a maintainer, I want the session lifecycle expressed as an explicit state machine, so that every transition is valid, every stage is tracked, and no stage can be omitted.

#### Acceptance Criteria

1. THE Session_Lifecycle SHALL define the Session_Status order `pending`, then the eight Research_Stages in the order `audience_research`, `pain_discovery`, `pain_validation`, `market_research`, `market_gap_analysis`, `opportunity_generation`, `opportunity_evaluation`, `evidence_audit`, then `completed`.
2. WHEN the Session_Lifecycle receives a request to advance a Research_Session in an Active_Status, THE Session_Lifecycle SHALL move the status to the next status in the order of criterion 1 and to no other status.
3. THE Session_Lifecycle SHALL permit a transition to `failed` from every Active_Status.
4. THE Session_Lifecycle SHALL treat `completed` and `failed` as Terminal_Statuses with no outgoing transition.
5. IF a transition skips a status, moves backward, leaves a Terminal_Status, or targets the current status, THEN THE Session_Lifecycle SHALL reject the transition with an `INVALID_TRANSITION` Application_Error.
6. THE Session_Lifecycle SHALL permit exactly nine advance transitions and nine failure transitions, and SHALL reject every other ordered pair of the eleven Session_Statuses.
7. FOR ALL Research_Sessions, advancing from `pending` until `completed` SHALL visit each Research_Stage exactly once, in order, in nine transitions.
8. THE Domain_Layer SHALL provide a function that reports, for a Session_Status, the number of Research_Stages that have finished: zero for `pending`, the stage position minus one for a Research_Stage, eight for `completed`, and, for `failed`, the number of finished Research_Stages that the `failed_at_status` value has under this same rule.
9. THE Contracts_Package SHALL export a schema for the Research_Stage that contains the eight stage values and SHALL contain no transition logic.

### Requirement 8: Failure Model

**User Story:** As a user, I want a failed research session to say where and why it failed in safe terms, and as a maintainer of later specs I want one rule for choosing the failure class, so that every spec classifies the same failure the same way.

#### Acceptance Criteria

1. THE Contracts_Package SHALL export a schema for the Failure_Code with exactly these values: `provider_unavailable`, `rate_limited`, `timeout`, `persistence_failed`, `scheduling_failed`, `invalid_ai_output`, `internal_error`.
2. WHEN a Research_Session transitions to `failed`, THE Domain_Layer SHALL record a Failure_Record with the supplied Failure_Code and the status that the Research_Session had before the transition.
3. THE Failure_Record SHALL contain no free-text message, no stack trace, and no provider payload.
4. WHEN a Research_Session in the status `failed` receives another failure request, THE Domain_Layer SHALL keep the first Failure_Record unchanged.
5. IF a failure request targets a Research_Session in the status `completed`, THEN THE Domain_Layer SHALL reject the request with an `INVALID_TRANSITION` Application_Error.
6. THE Domain_Layer SHALL provide no operation that moves a Research_Session from `failed` to another status.
7. WHEN a Research_Session has the status `failed`, THE Session_View SHALL expose the Failure_Code and the `failed_at_status` value and nothing else about the failure.
8. THE Failure_Code_Rule SHALL select the Failure_Code by component first and by symptom second, and WHEN more than one Failure_Code could apply, THE Failure_Code_Rule SHALL select the Failure_Code of the first failing operation in the causal chain.
9. THE Failure_Code_Rule SHALL select `persistence_failed` for a failure in which a repository read or write that the stage needs failed, including a database timeout.
10. THE Failure_Code_Rule SHALL select `scheduling_failed` for a failure of the Stage_Scheduler, including a Stage_Scheduler timeout.
11. THE Failure_Code_Rule SHALL select `rate_limited` for a failure in which a provider answered with a rate limit or quota exhaustion (HTTP 429 class) after bounded retries.
12. THE Failure_Code_Rule SHALL select `timeout` for a failure in which a provider call or the whole stage exceeded its deadline.
13. THE Failure_Code_Rule SHALL select `provider_unavailable` for a failure of a provider call for any reason other than those of criteria 11 and 12, including a network failure, a server error, rejected credentials, and a response from a search, extraction, or public-data provider (Tavily, Hacker News, GitHub, World Bank) that is malformed or fails schema validation.
14. THE Failure_Code_Rule SHALL select `invalid_ai_output` only for content generated by the LLM provider (Gemini through the LLMProvider) in a call that itself succeeded, and only when that content failed schema validation, contained unsupported claims, or had missing evidence references.
15. THE Failure_Code_Rule SHALL select `internal_error` for a defect in the code of Problem Hunter, a violated invariant, persisted data of Problem Hunter that does not match its schema, or an exception that no other Failure_Code classifies.
16. THE Failure_Code_Rule SHALL select `internal_error` only when no other Failure_Code applies.
17. THE Failure_Code `rate_limited`, which means that a provider limit was reached during research, SHALL be distinct from the Error_Code `RATE_LIMITED`, which means that the usage limit rejected a caller before a Research_Session existed, AND THE Research_Core SHALL use neither enumeration in place of the other.
18. THE Research_Core SHALL document the Failure_Code_Rule in the schema documentation of the Failure_Code in the Contracts_Package and in the design document, AND THE Research_Core SHALL add no function that classifies a failure into a Failure_Code.
19. THE Failure_Code mapping of normalized provider errors SHALL be done by Spec 03 at the provider boundary, AND THE Failure_Code `invalid_ai_output` SHALL be assigned by Spec 05, AND both specs SHALL follow the Failure_Code_Rule.
20. THE assignment of `scheduling_failed` in Requirement 12 criterion 10 and Requirement 15 criterion 8 SHALL remain unchanged and SHALL be an application of criterion 10.
21. WHEN a call to the LLM provider succeeded AND its content failed schema validation, contained unsupported claims, or had missing evidence references, THE Failure_Code_Rule SHALL select `invalid_ai_output`, AND WHEN the same validation fails on data read back from the Problem Hunter database, on output produced by the code of Problem Hunter, or because an invariant is violated, THE Failure_Code_Rule SHALL select `internal_error`.
22. WHEN a call to the LLM provider itself failed, other than by the rate limit of criterion 24 or the deadline of criterion 23, THE Failure_Code_Rule SHALL select `provider_unavailable`, AND WHEN that call succeeded and its content was bad, THE Failure_Code_Rule SHALL select `invalid_ai_output`.
23. WHEN the deadline of a provider call or of a stage expires before a complete provider response arrives, THE Failure_Code_Rule SHALL select `timeout`, AND WHEN the provider answers with an error status (including HTTP 408 and 504) or the connection fails before that deadline, THE Failure_Code_Rule SHALL select `provider_unavailable`.
24. WHEN a provider answers with a rate limit or quota exhaustion (HTTP 429 class) and the bounded retries are exhausted, THE Failure_Code_Rule SHALL select `rate_limited`, AND a rate limit answer that is followed by a successful retry, or whose retries are not yet exhausted, SHALL NOT be a failure and SHALL receive no Failure_Code, AND WHEN a provider fails in any other way, THE Failure_Code_Rule SHALL select `provider_unavailable`.
25. WHEN a repository call exceeds its deadline, THE Failure_Code_Rule SHALL select `persistence_failed`, because the component is selected before the symptom, AND THE Failure_Code_Rule SHALL select `timeout` only when the operation in flight at the deadline is a provider call, or a stage deadline expires while no repository or Stage_Scheduler call is in flight.
26. WHEN a repository call that a stage needs failed (rejected, errored, or timed out), THE Failure_Code_Rule SHALL select `persistence_failed`, AND WHEN the repository call succeeded and returned a row or data that violates the schema of Problem Hunter, THE Failure_Code_Rule SHALL select `internal_error`.
27. WHEN a Stage_Scheduler call failed, THE Failure_Code_Rule SHALL select `scheduling_failed`, even when the status change was stored before that call, AND WHEN the repository call that stores the status change failed before any Stage_Scheduler call was made, THE Failure_Code_Rule SHALL select `persistence_failed`.
28. THE tie-break criteria 21 to 27 SHALL be applications of criterion 8 (component first, symptom second, first failing operation in the causal chain) and SHALL NOT override it, AND THE Failure_Code_Rule SHALL keep the closed list of seven Failure_Codes of criterion 1 unchanged.
29. THE tie-break criteria 21 to 27 SHALL be normative for Specs 03, 04, and 05, which map failures onto the Failure_Code, AND each of those specs SHALL test its mapping with at least one case per tie-break criterion, AND THE Research_Core SHALL verify by test that the Failure_Code schema contains exactly the seven values of criterion 1 and carries the documentation of criterion 18.

### Requirement 9: Ownership Model and Principals

**User Story:** As a security reviewer, I want ownership verified server-side for every read and modification, so that no caller can reach research they do not own.

#### Acceptance Criteria

1. THE Application_Layer SHALL receive the caller identity of every Use_Case as a Principal that is separate from the request data.
2. THE Use_Case input schemas SHALL contain no ownership field, so that no Use_Case accepts a user identifier, an Anonymous_Session identifier, or an Owner from request data.
3. WHEN `GetResearchStatus`, `GetResearchResults`, or `SaveResearchSession` receives a User_Principal, THE Use_Case SHALL authorize the call only when the Research_Session Owner is the registered user identified by the User_Principal.
4. WHEN `GetResearchStatus`, `GetResearchResults`, or `SaveResearchSession` receives an Anonymous_Principal, THE Use_Case SHALL authorize the call only when the Credential_Hash of the presented Anonymous_Credential matches a non-expired Anonymous_Session that is the Owner of the Research_Session.
5. IF the Research_Session does not exist, or is owned by another Owner, THEN THE Use_Case SHALL raise the same `NOT_FOUND` Application_Error in both cases, so that the existence of a Research_Session is not revealed to a non-owner.
6. IF an Anonymous_Principal presents a missing, unknown, malformed, or expired Anonymous_Credential for an operation that requires one, THEN THE Use_Case SHALL raise an `AUTHENTICATION_REQUIRED` Application_Error that does not state which condition occurred.
7. IF a User_Principal or an Anonymous_Principal calls an Engine_Entry_Point, THEN THE Use_Case SHALL raise a `FORBIDDEN` Application_Error and SHALL NOT read or change any Research_Session.
8. THE Application_Layer SHALL perform the ownership check before it returns any Research_Session data and before it changes any Research_Session.
9. THE Research_Core SHALL expose no operation that lists, searches, or reads Research_Sessions across Owners.
10. THE Research_Core SHALL give an authenticated registered user no access to a Research_Session solely because the user is authenticated.

### Requirement 10: Anonymous Session and Credential Handling

**User Story:** As a visitor, I want a secure temporary identity, so that I can research without registering and no one else can reach my research.

#### Acceptance Criteria

1. THE CredentialGenerator Port SHALL produce Anonymous_Credentials with at least 256 bits of entropy from a cryptographically secure random source, encoded with URL-safe characters.
2. THE CredentialHasher Port SHALL compute the Credential_Hash with a cryptographic hash function of at least the strength of SHA-256 and SHALL produce the same Credential_Hash for the same Anonymous_Credential.
3. WHEN an Anonymous_Session is created, THE Application_Layer SHALL store only the Credential_Hash and SHALL NOT store, log, or serialize the Anonymous_Credential.
4. WHEN a new Anonymous_Session is created, THE `CreateResearchSession` Use_Case SHALL return the Anonymous_Credential to the caller once, in the creation response only.
5. THE Anonymous_Credential SHALL NOT appear in a Session_View, a Results_Shell, an Application_Error, an `ApiError`, or any log output of Research_Core.
6. THE Research_Core SHALL define the Anonymous_Credential as an input separate from the request path and query, so that a credential never appears in a URL.
7. WHEN the Application_Layer compares Credential_Hash values, THE comparison SHALL take constant time with respect to the content of the values.
8. WHEN an Anonymous_Session is created, THE Application_Layer SHALL set its expiration timestamp to the creation time plus the lifetime in seconds given by the Research_Core_Env variable `ANONYMOUS_SESSION_TTL_SECONDS`, which is a required positive safe integer validated at startup as stated in Requirement 20 criterion 7.
9. WHILE an Anonymous_Session is expired, THE Application_Layer SHALL treat the Anonymous_Credential as unauthenticated for every Use_Case, including `SaveResearchSession`.
10. THE Application_Layer SHALL NOT extend the expiration of an Anonymous_Session when the session is read or used.
11. THE Research_Core SHALL define no operation that reassigns a Research_Session between Anonymous_Sessions.

### Requirement 11: Application Ports and In-Memory Doubles

**User Story:** As a developer, I want every external dependency of the application behind a Port with a deterministic test double whose interleavings I can control, so that use cases and their concurrency behavior are tested without infrastructure.

#### Acceptance Criteria

1. THE Application_Layer SHALL define these Ports: a research session repository, an Anonymous_Session repository, a Clock, an IdGenerator, a CredentialGenerator, a CredentialHasher, a Stage_Scheduler, a Usage_Limiter, and a Scope_Limits provider.
2. THE research session repository Port SHALL provide conditional operations that change a Research_Session only when its stored status, or its stored Owner, still equals the value that the caller expects, and SHALL report whether the change was applied.
3. THE research session repository Port SHALL provide an atomic operation that associates a Research_Session with a registered user, clears its Anonymous_Session Owner, and sets its saved flag, so that either all three changes apply or none applies.
4. THE research session repository Port SHALL provide a conditional operation that sets `failed` and the Failure_Record only when the stored status is an Active_Status.
5. THE Stage_Scheduler Port SHALL accept a Research_Session identifier and a Research_Stage and SHALL carry no Owner data, no Anonymous_Credential, and no Configuration_Input in the request it makes.
6. THE Research_Core SHALL provide one In_Memory_Double for each Port, and each In_Memory_Double SHALL be deterministic and make no network access.
7. THE In_Memory_Doubles SHALL support injecting a failure into the next call of any Port operation, so that tests exercise failure paths.
8. THE In_Memory_Double of the research session repository SHALL apply the conditional operations of criteria 2 to 4 and criterion 11 with the same outcomes that the Port contract states.
9. THE Research_Core SHALL provide default implementations of the Clock, the IdGenerator, the CredentialGenerator, and the CredentialHasher that use only Web-standard APIs available in both Node.js and Deno, and SHALL place them outside the Domain_Layer and the Application_Layer.
10. THE Research_Core SHALL provide tests of the default implementations that verify credential length and encoding, uniqueness across a sample of generated credentials, hash determinism, and identifier format.
11. THE research session repository Port SHALL provide the Capped_Insert as one atomic operation that inserts a new Research_Session only when the number of Research_Sessions in an Active_Status of the same Owner is below a maximum supplied by the caller, and SHALL report whether the insert was applied.
12. THE In_Memory_Double of each Port operation SHALL expose the Checkpoints `before:<operation>` and `after:<operation>` for every operation of that Port, where `<operation>` is an operation identifier that is unique across all Ports.
13. WHEN a test arms a Checkpoint, THE In_Memory_Double SHALL pause the first call that arrives at that Checkpoint after the arming, and arming SHALL be one-shot, so that later calls that arrive at the same Checkpoint are not paused unless the test arms it again.
14. WHILE a call executes between two consecutive Checkpoints of one In_Memory_Double operation, THE In_Memory_Double SHALL execute it without interruption, so that each operation models a single-statement atomic update.
15. IF an armed Checkpoint has not been reached when the call that the test expected to reach it settles (resolves or rejects), or when the test ends, THEN THE In_Memory_Double SHALL fail the test with an error that names the Checkpoint, AND the detection SHALL occur when the call settles and SHALL NOT depend on a timeout or timer.
16. WHEN a test arms a Checkpoint, THE In_Memory_Double SHALL return to the test a promise that resolves when a call is paused at that Checkpoint, AND THE In_Memory_Double SHALL provide an explicit release operation that resumes the paused call, so that the order of two calls is controlled only by awaited promises, with no timers, no sleeps, and no real parallelism.
17. THE In_Memory_Doubles of one test SHALL record a Checkpoint_Trace of every Checkpoint that each call reaches, in the order reached, in one shared recorder, AND THE test SHALL be able to run an operation once without pausing, read the ordered Checkpoints of its call path from the Checkpoint_Trace (a dry run on a fresh copy of the same initial state), and then iterate over that list instead of using a hard-coded list.
18. FOR ALL runs of the same call from the same initial state and the same injected failures, THE In_Memory_Doubles SHALL produce the same Checkpoint_Trace (determinism).

### Requirement 12: Create Research Session Use Case

**User Story:** As a visitor, I want to start research without registering, so that I can reach results before I decide to create an account.

#### Acceptance Criteria

1. WHEN `CreateResearchSession` receives a Configuration_Input and a Principal, THE Use_Case SHALL validate the Configuration_Input with the Configuration_Schema before it reads or changes any other state.
2. IF the Configuration_Input fails validation, THEN THE Use_Case SHALL raise a `VALIDATION_FAILED` Application_Error and SHALL create no Research_Session and no Anonymous_Session.
3. WHEN the Principal is an Anonymous_Principal with a valid Anonymous_Credential, THE Use_Case SHALL create the Research_Session for the existing Anonymous_Session and SHALL NOT create a new Anonymous_Session.
4. WHEN the Principal is an Anonymous_Principal with no Anonymous_Credential, THE Use_Case SHALL create a new Anonymous_Session and a Research_Session owned by it.
5. IF the Principal is an Anonymous_Principal with an Anonymous_Credential that is unknown, malformed, or expired, THEN THE Use_Case SHALL raise an `AUTHENTICATION_REQUIRED` Application_Error and SHALL NOT create a new Anonymous_Session.
6. WHEN the Principal is a User_Principal, THE Use_Case SHALL create a Research_Session owned by that registered user.
7. THE Use_Case SHALL consume one use from the Usage_Limiter under Requirement 17 after authentication and before it persists any state.
8. WHEN the Use_Case has persisted the Research_Session with the status `pending` through the Capped_Insert, THE Use_Case SHALL start the Research_Session through the same operation as `AdvanceResearchSession`, so that the status becomes `audience_research` and the Stage_Scheduler receives a request for `audience_research`.
9. IF persistence of a new Anonymous_Session or Research_Session fails, THEN THE Use_Case SHALL raise an `INTERNAL_ERROR` Application_Error and SHALL leave no Research_Session without an Owner.
10. IF the Stage_Scheduler fails when the Use_Case starts the Research_Session, THEN THE Use_Case SHALL record the Failure_Code `scheduling_failed` on the Research_Session and SHALL raise an `INTERNAL_ERROR` Application_Error.
11. WHEN creation succeeds, THE Use_Case SHALL return a Session_View and, only when a new Anonymous_Session was created, the Anonymous_Credential.
12. THE Use_Case SHALL return after it has requested the first stage and SHALL NOT execute any Research_Stage, so that a complete research never runs inside one request.
13. THE Use_Case SHALL persist the new Research_Session only through the Capped_Insert, with the maximum of Requirement 17 criterion 4 for the Owner type, and SHALL NOT perform a separate count of Active_Status Research_Sessions followed by an insert.
14. IF the Capped_Insert reports that the insert was not applied, THEN THE Use_Case SHALL raise a `RATE_LIMITED` Application_Error and SHALL create no Research_Session.

### Requirement 13: Status and Results Shell Use Cases

**User Story:** As a research owner, I want to read the status and the results of my session, so that I can follow progress and see the outcome.

#### Acceptance Criteria

1. WHEN `GetResearchStatus` receives an authorized Principal and a Research_Session identifier, THE Use_Case SHALL return a Session_View of the Research_Session.
2. THE Session_View SHALL contain the identifier, the status, the Research_Configuration, the Research_Scope, the saved flag, the progress, the Failure_Record when present, and the creation and update timestamps.
3. THE Session_View progress SHALL contain the current stage or null, the number of finished stages from Requirement 7 criterion 8, and the total number of stages, which is eight.
4. THE Session_View SHALL contain no user identifier, no Anonymous_Session identifier, no Credential_Hash, and no Anonymous_Credential.
5. WHEN `GetResearchResults` receives an authorized Principal, THE Use_Case SHALL return a Results_Shell with the Session_View and a ready flag that is true only when the status is `completed`.
6. WHILE a Research_Session has any status other than `completed`, THE Use_Case `GetResearchResults` SHALL return the Results_Shell with the ready flag false and SHALL NOT raise an error for that reason.
7. IF the Research_Session identifier is not a valid UUID, THEN THE Use_Case SHALL raise a `VALIDATION_FAILED` Application_Error before it reads any state.
8. THE Contracts_Package SHALL export the schemas for the Session_View, the Results_Shell, and the creation response.
9. THE Results_Shell SHALL define no evidence, claim, pain point, or opportunity content, which later specs add.

### Requirement 14: Save and Associate Research Session Use Case

**User Story:** As a visitor who registers, I want to keep my existing research in my account, so that I do not repeat the research.

#### Acceptance Criteria

1. WHEN `SaveResearchSession` receives a User_Principal that owns the Research_Session, THE Use_Case SHALL set the saved flag to true.
2. WHEN `SaveResearchSession` receives a User_Principal and the Research_Session identifier of a Research_Session owned by an Anonymous_Session, THE Use_Case SHALL associate the Research_Session with the registered user only when the request also carries an Anonymous_Credential whose Credential_Hash matches that non-expired Anonymous_Session.
3. WHEN the association of criterion 2 succeeds, THE Use_Case SHALL apply the change of Requirement 11 criterion 3 as one atomic operation: set the registered user as Owner, clear the Anonymous_Session Owner, and set the saved flag to true.
4. WHEN the association succeeds, THE Use_Case SHALL leave every other Research_Session of the same Anonymous_Session unchanged.
5. WHEN the association succeeds, THE Anonymous_Credential SHALL no longer authorize access to the associated Research_Session.
6. IF the Anonymous_Credential is missing, unknown, or expired for a Research_Session owned by an Anonymous_Session, THEN THE Use_Case SHALL raise a `NOT_FOUND` Application_Error and SHALL leave the Research_Session unchanged.
7. IF the Principal is an Anonymous_Principal, THEN THE Use_Case SHALL raise an `AUTHENTICATION_REQUIRED` Application_Error and SHALL leave the Research_Session unchanged.
8. IF two association or save requests for the same Research_Session run concurrently, at any interleaving of the Checkpoints of Requirement 11, THEN THE Use_Case SHALL apply exactly one association, and the other request SHALL either observe the completed association and return the same result or raise a `NOT_FOUND` Application_Error.
9. WHEN `SaveResearchSession` repeats for a Research_Session that the User_Principal already owns and has saved, THE Use_Case SHALL return the same Session_View and change nothing (idempotence).
10. THE Use_Case SHALL accept a Research_Session in any status.

### Requirement 15: Engine Entry Points

**User Story:** As the Research_Engine, I want controlled operations to advance a session to its next stage and to mark it failed, so that lifecycle coordination stays correct under duplicate delivery and concurrent execution.

#### Acceptance Criteria

1. THE `AdvanceResearchSession` Use_Case SHALL accept a Research_Session identifier and the status that the caller expects the Research_Session to have.
2. WHEN `AdvanceResearchSession` receives a System_Principal and the stored status equals the expected status and is an Active_Status, THE Use_Case SHALL apply the conditional status change to the next status and SHALL return the outcome `advanced`.
3. WHEN the new status is a Research_Stage, THE Use_Case SHALL request that stage from the Stage_Scheduler after the status change is stored.
4. WHEN the new status is `completed`, THE Use_Case SHALL request no stage from the Stage_Scheduler.
5. WHEN `AdvanceResearchSession` receives an expected status that is the immediate predecessor of the stored status in the order of Requirement 7 criterion 1, and the stored status is not `failed`, THE Use_Case SHALL return the outcome `already_advanced`, SHALL change nothing, and SHALL make no Stage_Scheduler request, so that duplicate delivery produces no duplicate transition and no duplicate scheduling request. This includes the stored status `completed` with the expected status `evidence_audit`, so that duplicate delivery of the last stage returns `already_advanced`.
6. IF the stored status is `failed`, or the stored status is `completed` and the expected status is not `evidence_audit`, or the expected status matches neither the stored status nor its immediate predecessor, THEN THE Use_Case SHALL raise an `INVALID_TRANSITION` Application_Error and SHALL change nothing. Criterion 5 takes precedence over this criterion for the stored status `completed` with the expected status `evidence_audit`, and for every other combination criteria 5 and 6 are mutually exclusive.
7. IF two `AdvanceResearchSession` calls with the same expected status run concurrently, at any interleaving of the Checkpoints of Requirement 11, THEN THE Use_Case SHALL apply exactly one transition and, when the new status is a Research_Stage, exactly one Stage_Scheduler request (none when the new status is `completed`), and the other call SHALL return `already_advanced`.
8. IF the Stage_Scheduler fails after the status change is stored, THEN THE Use_Case SHALL record the Failure_Code `scheduling_failed` on the Research_Session and SHALL raise an `INTERNAL_ERROR` Application_Error.
9. WHEN `FailResearchSession` receives a System_Principal, a Research_Session identifier, and a Failure_Code, THE Use_Case SHALL apply the conditional failure operation of Requirement 11 criterion 4 and SHALL return the Session_View.
10. WHEN `FailResearchSession` targets a Research_Session already in the status `failed`, THE Use_Case SHALL return the existing Session_View and keep the first Failure_Record.
11. IF `FailResearchSession` targets a Research_Session in the status `completed`, THEN THE Use_Case SHALL raise an `INVALID_TRANSITION` Application_Error.
12. WHEN `AdvanceResearchSession` with the expected status X, where X is an Active_Status, and `FailResearchSession` run concurrently for the same Research_Session, at every interleaving of the Checkpoints of Requirement 11, THE Application_Layer SHALL produce exactly one of these outcomes: (a) the advance is applied first, to the new status Y, and the failure is applied next: the final status is `failed`, `failed_at_status` is Y, and exactly one Stage_Scheduler request exists, which is the request of the advance for Y; (b) the failure is applied first: the final status is `failed`, `failed_at_status` is X, the advance raises `INVALID_TRANSITION`, and zero Stage_Scheduler requests exist; (c) X is `evidence_audit` and the advance is applied first: the final status is `completed`, the failure raises `INVALID_TRANSITION`, no Failure_Record exists, and zero Stage_Scheduler requests exist. In every outcome the Research_Session ends in a status that the Session_Lifecycle permits, in outcomes (a) and (b) exactly one Failure_Record exists, and a Stage_Scheduler request exists if and only if the advance was applied and its new status is a Research_Stage.
13. THE Application_Layer SHALL provide no operation that completes a Research_Session except `AdvanceResearchSession` from `evidence_audit`.
14. IF a Research_Session identifier does not exist, THEN THE Engine_Entry_Points SHALL raise a `NOT_FOUND` Application_Error.
15. WHEN an advance is applied and a failure is applied before the Stage_Scheduler request of that advance is consumed (criterion 12 outcome (a)), THE Stage_Scheduler request MAY exist for a Research_Stage of a Research_Session that is already `failed`, AND THE design document SHALL record that Spec 04 must read the stored status and must not execute a stage for a Research_Session in a Terminal_Status. Research_Core provides no stage execution and builds no such check.

### Requirement 16: Research Engine Boundaries

**User Story:** As an architect, I want the Research Engine's responsibilities and limits stated, so that later specs add execution without breaking the boundaries.

#### Acceptance Criteria

1. THE Research_Core SHALL define the Research_Engine boundary as the Engine_Entry_Points, the Stage_Scheduler Port, and the Scope_Limits Port, and SHALL define no stage execution, queue, job table access, cache, or provider call.
2. THE Research_Core SHALL define no agent, no agent interface, and no operation through which an agent can read or change a Research_Session, an Owner, an Anonymous_Credential, or a Credential_Hash.
3. THE Stage_Scheduler request SHALL contain only a Research_Session identifier and a Research_Stage, so that a recovered or replayed job re-reads the Owner and the status from the repository and never from the message.
4. THE Research_Core SHALL document, in the design document, the responsibilities that remain with Spec 04: persisting stage results before calling `AdvanceResearchSession`, checking the stored status before executing a stage (Requirement 15 criterion 15), queue delivery, bounded retries, recovery of interrupted sessions, and duplicate job prevention.
5. THE Research_Core SHALL document that the Research_Engine calls `AdvanceResearchSession` for a Research_Stage only after the required results of that stage are persisted, so that a Research_Session cannot reach `completed` before its results are persisted.
6. WHEN a request to execute a Use_Case ends, THE Research_Core SHALL hold no state in memory that later requests depend on.

### Requirement 17: Usage Limits

**User Story:** As an operator, I want usage limits applied to research creation, so that visitors and users cannot start unbounded research, and I want the Port to stay minimal so that the rate limiting implementation of Spec 07 is not constrained by Spec 02.

#### Acceptance Criteria

1. THE Usage_Limiter Port SHALL provide one operation `consume(subject, action)`, where `subject` is an opaque Usage_Subject string and `action` is the single value `research_create`, AND THE operation SHALL return either `allowed` or `denied` with `retryAfterSeconds`, a positive safe integer, AND THE Usage_Limiter SHALL signal a failure of the Port by rejection.
2. WHEN `CreateResearchSession` runs, THE Use_Case SHALL call `consume` with the action `research_create` for the Usage_Subject of the Principal.
3. IF the Usage_Limiter returns a denied decision, THEN THE Use_Case SHALL raise a `RATE_LIMITED` Application_Error that carries the `retryAfterSeconds` value internally and SHALL create no Research_Session.
4. THE Application_Layer SHALL enforce a maximum number of Research_Sessions in an Active_Status for each Owner through the Capped_Insert of Requirement 11 criterion 11, with the Research_Core_Env variable `ANONYMOUS_MAX_ACTIVE_SESSIONS` for Anonymous_Sessions and the Research_Core_Env variable `USER_MAX_ACTIVE_SESSIONS` for registered users.
5. IF the Capped_Insert reports that the insert was not applied because the Owner is at its maximum, THEN THE Use_Case SHALL raise a `RATE_LIMITED` Application_Error and SHALL create no Research_Session.
6. IF the Usage_Limiter fails, THEN THE Use_Case SHALL deny the creation, raise an `INTERNAL_ERROR` Application_Error, and create no Research_Session.
7. THE values of `ANONYMOUS_MAX_ACTIVE_SESSIONS` and `USER_MAX_ACTIVE_SESSIONS` SHALL be required positive safe integers supplied through backend configuration and validated at startup as stated in Requirement 20 criterion 7, and a missing or invalid value SHALL fail validation with an error that names the variable and does not print its value.
8. THE Research_Core SHALL define the Usage_Limiter as a Port only, and the rate limiting infrastructure SHALL remain in Spec 07.
9. THE `allowed` decision of the Usage_Limiter SHALL count the call as one use, and THE bookkeeping of that count SHALL be internal to the Usage_Limiter implementation.
10. THE Usage_Limiter Port SHALL define no time window, no quota size, no storage, no key format, and no configuration, because those belong to the implementation in Spec 07.
11. THE Port_Contract_Suite of the Usage_Limiter SHALL assert only these shape rules: the decision shape, `retryAfterSeconds` as a positive safe integer on denial, rejection on failure, and independence between different subjects, so that any later implementation can run the same suite.
12. THE In_Memory_Double of the Usage_Limiter SHALL be scripted with the three behaviors allow next, deny next with a given `retryAfterSeconds`, and fail next, and SHALL contain no counting algorithm.
13. IF two `CreateResearchSession` calls for the same Owner run concurrently at the maximum of criterion 4, at any interleaving of the Checkpoints of Requirement 11, THEN THE Application_Layer SHALL admit exactly the number of Research_Sessions that the maximum permits, and the other calls SHALL raise a `RATE_LIMITED` Application_Error.

### Requirement 18: Application Error Taxonomy and Normalization

**User Story:** As a security reviewer, I want one error model that never leaks internals, so that failures are classified consistently and safe to show.

#### Acceptance Criteria

1. THE Application_Layer SHALL raise only Application_Errors with an Error_Code from the closed set `VALIDATION_FAILED`, `AUTHENTICATION_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `RATE_LIMITED`, and `INTERNAL_ERROR`.
2. THE Contracts_Package SHALL export a schema for the Error_Code and SHALL keep the existing `ApiErrorSchema` shape of a `code` and a `message` unchanged.
3. THE Error_Mapper SHALL convert every Application_Error into an `ApiError` whose message is a fixed text per Error_Code and contains no input value, identifier, credential, or cause.
4. WHEN the Error_Mapper receives a value that is not an Application_Error, THE Error_Mapper SHALL return an `ApiError` with the code `INTERNAL_ERROR` and a fixed generic message.
5. THE Error_Mapper SHALL return a value that passes `ApiErrorSchema` for every input, including thrown strings, `null`, and objects with a circular reference.
6. THE Application_Error SHALL keep its internal cause available to the caller for diagnostics and SHALL exclude the cause from JSON serialization.
7. WHEN the Application_Layer normalizes a failure of a Port, THE Application_Layer SHALL classify the failure as an Application_Error before it reaches a Use_Case caller, and SHALL classify an unknown Port failure as `INTERNAL_ERROR`.
8. THE Research_Core SHALL leave the mapping of Error_Codes to HTTP status codes to the presentation boundary.

### Requirement 19: Security Baseline for Research Core

**User Story:** As a security reviewer, I want security rules built into Research_Core behavior and tests, so that later specs inherit safe defaults.

#### Acceptance Criteria

1. THE Research_Core SHALL contain no hardcoded secret, API key, or credential.
2. THE Research_Core SHALL validate every Use_Case input at the Application_Layer boundary with a Use_Case_Input_Schema of the Contracts_Package, including the Research_Session identifier and the Anonymous_Credential format, and SHALL reject malformed input before any Port call that reads or changes state.
3. THE Research_Core SHALL produce no log output, error message, or serialized object that contains an Anonymous_Credential, a Credential_Hash, or a complete Configuration_Input.
4. THE Research_Core SHALL treat every Configuration_Input text field as untrusted data and SHALL pass it to no interpreter, template, or query string as code.
5. THE Research_Core SHALL deny by default: a Use_Case SHALL proceed only after an explicit authorization decision of Requirement 9 returns allowed.
6. WHEN an authorization check fails, THE Use_Case SHALL return the same Application_Error and the same message regardless of which condition failed, within the rules of Requirement 9.
7. THE Research_Core SHALL provide automated negative tests for every authorization rule of Requirements 9, 10, 14, and 15.
8. THE Research_Core SHALL keep Server_Secrets out of the Contracts_Package schemas that the Web_App imports, and the new schemas SHALL contain no secret field other than the one-time Anonymous_Credential in the creation response and the format schema of the Anonymous_Credential in the Use_Case_Input_Schemas, which holds no credential value.

### Requirement 20: Contracts Package Additions

**User Story:** As a frontend or backend developer, I want the shared research schemas in one package, so that both sides use one definition.

#### Acceptance Criteria

1. THE Contracts_Package SHALL add schemas for the Configuration_Input, the Research_Configuration, the Research_Scope, the Research_Stage, the Failure_Code, the Session_View, the creation response, the Results_Shell, the Error_Code, and the Use_Case_Input_Schemas (the Research_Session identifier, the Anonymous_Credential format, the advance request, and the fail request), each with its inferred TypeScript type.
2. THE Contracts_Package SHALL export the new schemas through the existing single entry point `src/index.ts` with named exports.
3. THE Contracts_Package SHALL keep Zod as its only runtime dependency and SHALL import no Node.js built-in module.
4. THE Contracts_Package SHALL leave the existing exports `SessionStatusSchema`, `ApiErrorSchema`, `HealthResponseSchema`, `BackendEnvSchema`, and `parseBackendEnv` unchanged in name and behavior.
5. THE Contracts_Package SHALL contain data structures and validation and normalization rules only, and SHALL contain no Session_Lifecycle logic, no ownership logic, and no Use_Case logic.
6. THE Contracts_Package SHALL resolve and execute the new schemas in the Web_App build and in the Deno runtime without shims.
7. THE Contracts_Package SHALL export a `ResearchCoreEnvSchema` that validates the Research_Core_Env variables `ANONYMOUS_SESSION_TTL_SECONDS`, `SCOPE_STANDARD_MAX_SOURCES`, `SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_EXTRACTIONS`, `SCOPE_STANDARD_MAX_ANALYSES`, `SCOPE_STANDARD_MAX_CONCURRENCY`, `ANONYMOUS_MAX_ACTIVE_SESSIONS`, and `USER_MAX_ACTIVE_SESSIONS`, each as a required positive safe integer, and SHALL leave `BackendEnvSchema` unchanged.
8. IF a Research_Core_Env variable is missing or invalid, THEN THE `ResearchCoreEnvSchema` SHALL fail with an error that names the variable and never prints a value, following the error rule of `parseBackendEnv`.
9. THE `.env.example` SHALL document each Research_Core_Env variable with the reference value of Decision D4 and no secret, AND THE Research_Core SHALL contain no in-code fallback value for any Research_Core_Env variable.
10. THE presentation boundary SHALL validate the Research_Core_Env at startup and pass the validated values to the Application_Layer, AND THE Application_Layer SHALL read no environment variable.
11. IF `SCOPE_STANDARD_MAX_EXTRACTIONS` is greater than `SCOPE_STANDARD_MAX_SOURCES`, THEN THE `ResearchCoreEnvSchema` SHALL fail with an error that names both variables and prints neither value.
12. THE Domain_Layer and THE Application_Layer SHALL import Zod only through the Contracts_Package and SHALL NOT import the `zod` module directly, because `zod` is resolved by pnpm for the Contracts_Package and by the `deno.json` import map for Deno.

### Requirement 21: Persistence, Deployment, and Structure Boundary

**User Story:** As a maintainer, I want the boundary between Research_Core and infrastructure stated and the set of touched files fenced, so that Spec 02 stays small and later specs know what they must add.

#### Acceptance Criteria

1. THE Research_Core SHALL deliver the Ports of Requirement 11 and their In_Memory_Doubles and SHALL deliver no Supabase-backed Port implementation.
2. THE Research_Core SHALL deliver no Edge Function entry point for `research-create`, `research-status`, `research-results`, or `research-save`.
3. THE Research_Core SHALL add no migration file to `supabase/migrations/` and SHALL leave the Foundation migration unchanged.
4. THE design document SHALL record, for the later spec that implements the research session repository, these schema gaps relative to the Research_Core entities: the Failure_Record has no column in `research_sessions`; the anonymous creation quota has no storage; and the conditional operations of Requirement 11, including the Capped_Insert, need a transactional or single-statement implementation.
5. THE design document SHALL record that anonymous visitors have no database identity because anonymous sign-ins are disabled in `supabase/config.toml`, so access for visitors is mediated by the Use_Cases and Row Level Security policies for visitors are not expressible.
6. THE design document SHALL record that any later Supabase repository using privileged credentials depends on the Use_Cases for ownership checks, and that owner-scoped Row Level Security policies for registered users, including any policy needed for Realtime delivery of progress to the browser, are deferred to Spec 06 and Spec 07.
7. THE design document SHALL record that the cleanup of data owned by expired Anonymous_Sessions is deferred to Spec 04 and Spec 07.
8. THE Research_Core SHALL add no new top-level directory and no new workspace package, and SHALL touch neither `apps/web` nor `supabase/migrations/`.
9. THE Research_Core SHALL confine new files to `packages/contracts/src/` and to `supabase/functions/research/`, whose root holds `mod.ts`, `deno.json`, `deno.lock`, and `tsconfig.json` and whose folders are `domain/`, `application/`, `adapters/` (the default Web-standard port implementations), `testing/` (the In_Memory_Doubles and the Port_Contract_Suites), and `parity/` (the Parity_Suite and the Golden_Digest).
10. THE Research_Core SHALL limit its edits to existing files to the tooling and documentation needed to run and describe it: `vitest.config.mjs` (include glob, alias for `@problem-hunter/contracts`, and exclusion of `*.deno.test.ts`), `scripts/run-deno.mjs` (eligibility by `deno.json` plus `index.ts` or `mod.ts`, per-function permissions, and `DENO_REQUIRED`), the root `typecheck` script, `.env.example`, `CONTRIBUTING.md`, and the exports of `packages/contracts/src/index.ts`.
11. IF the design proposes a file or an edit outside the fence of criteria 8 to 10, THEN THE design document SHALL flag it as a conflict with `.kiro/steering/project-structure.md`.
12. THE design document SHALL record that a Research_Session stuck in an Active_Status counts against the maximum of Requirement 17 criterion 4 until the recovery of Spec 04 sets it to `failed`.

### Requirement 22: Research Core Test Coverage

**User Story:** As a maintainer, I want deterministic automated tests for the domain and application behavior, so that regressions in the research lifecycle and ownership rules are caught early.

#### Acceptance Criteria

1. THE Research_Core SHALL include unit tests of the Configuration_Schema covering valid input, each missing required field, each bound at its limit and one beyond, unknown fields (including `scope`, `sources`, and ownership fields), non-string values, control and bidirectional characters, invalid and duplicate language codes, and the absence of rejected values in failure details.
2. THE Research_Core SHALL include tests of the normalization idempotence and round-trip properties of Requirement 4 over a fixed set of representative inputs.
3. THE Research_Core SHALL include an exhaustive test of the Session_Lifecycle over all 121 ordered pairs of the eleven Session_Statuses, asserting that exactly the eighteen permitted transitions of Requirement 7 are accepted.
4. THE Research_Core SHALL include tests of the progress calculation for each of the eleven Session_Statuses and for `failed` after failure at each Active_Status.
5. THE Research_Core SHALL include Use_Case tests with In_Memory_Doubles for creation (registered, new anonymous, existing anonymous, invalid credential), status, results shell, save and association, advance (including duplicate delivery of the last stage: stored `completed` with expected `evidence_audit` returns `already_advanced`, changes nothing, and schedules nothing, while stored `failed` and stored `completed` with any other expected status raise `INVALID_TRANSITION`), and fail.
6. THE Research_Core SHALL include authorization negative tests for: another user's session, another visitor's session, an expired Anonymous_Credential, a malformed Anonymous_Credential, a client-supplied ownership field, an anonymous caller of Save, a non-system caller of the Engine_Entry_Points, and association without a valid Anonymous_Credential.
7. THE Research_Core SHALL include failure tests for: repository failure, Stage_Scheduler failure on creation and on advance, Usage_Limiter failure and denial, active-session cap exceeded through the Capped_Insert, and failure injection during association.
8. THE Research_Core SHALL include concurrency tests that use the Checkpoints of Requirement 11 and, for each of these four cases, read the Checkpoints on the call path of the first operation from the Checkpoint_Trace of a dry run (Requirement 11 criterion 17) instead of a hard-coded list, then pause the first call at each of those Checkpoints in turn, run the second call to completion, and release the first call: duplicate `AdvanceResearchSession` delivery (at an intermediate stage and at `evidence_audit`), concurrent advance and fail (once with the advance as the paused first call and once with the failure as the paused first call), concurrent save and association of one Research_Session, and concurrent creation at the active-session cap.
9. THE concurrency tests of criterion 8 SHALL assert per case: for duplicate advance delivery, exactly one transition, exactly one Stage_Scheduler request (zero when the new status is `completed`), and `already_advanced` for the losing call; for concurrent advance and fail, one of the outcomes (a), (b), or (c) of Requirement 15 criterion 12 with the final status, the `failed_at_status`, the Failure_Record count, and the Stage_Scheduler request count that the outcome states; for concurrent save and association, exactly one association applied and the other call returning the same result or `NOT_FOUND`; for concurrent creation at the cap, exactly the number of inserts that the maximum permits and `RATE_LIMITED` for the other calls. FOR ALL cases the final status SHALL be one that the Session_Lifecycle permits and the losing call SHALL change nothing beyond the outcome it reports. THE generic assertion "exactly one transition, association, or insert" SHALL NOT be applied to the advance-and-fail case.
10. THE Research_Core SHALL include tests that serialize Session_Views, Results_Shells, Application_Errors, and `ApiError` values and assert the absence of Anonymous_Credentials, Credential_Hashes, owner identifiers, and causes.
11. THE Research_Core SHALL include tests of the Error_Mapper for every Error_Code and for non-Application_Error inputs.
12. THE Research_Core SHALL cover the lifecycle and the other enumerated domains with exhaustive or parametrized tests and SHALL NOT add a property-based testing dependency to the Monorepo (Decision D3).
13. THE default automated test suite of Research_Core SHALL pass without Gemini, Tavily, or other provider credentials and without network access.
14. THE tests of Requirements 7, 9, 10, 14, 15, 17, 18, and 19 and all concurrency tests of criterion 8 SHALL be mandatory deliverables of this spec and SHALL NOT be treated as optional.
15. THE Research_Core SHALL write the Port_Contract_Suites of the research session repository, the Anonymous_Session repository, the Usage_Limiter, the Scope_Limits provider, the Stage_Scheduler, the Clock, the IdGenerator, the CredentialGenerator, and the CredentialHasher as reusable functions parameterized by a factory, so that a later Port implementation runs the same suite (Requirement 23 criterion 6), AND THE In_Memory_Doubles and the default implementations of Requirement 11 SHALL each pass the suite of their Port.
16. THE Research_Core SHALL include tests of the `ResearchCoreEnvSchema` covering each variable missing, zero, negative, non-integer, unsafe, and valid, the case in which `SCOPE_STANDARD_MAX_EXTRACTIONS` is greater than `SCOPE_STANDARD_MAX_SOURCES` and the case in which they are equal, and asserting that every failure names the variable and does not contain its value.

### Requirement 23: Research Core Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Research Core, so that the provider and pipeline specs can build on it.

#### Acceptance Criteria

1. WHEN the aggregate Quality_Check runs on the committed Research_Core, THE Monorepo SHALL report zero failures in type checking, linting, format verification, and tests.
2. THE Research_Core SHALL satisfy the structure, boundaries, and restrictions of `.kiro/steering/architecture.md`, `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, `.kiro/steering/security.md`, and `.kiro/steering/testing.md`.
3. THE Research_Core SHALL satisfy the definition of done of `.kiro/steering/testing.md` section 17: expected behavior implemented, relevant inputs validated, critical business rules covered by automated tests, important failure scenarios handled, architectural boundaries respected, security requirements verified where applicable, type checking and linting passing, relevant tests passing, and documentation updated.
4. THE Contributor_Guide SHALL be updated to describe the Research_Core location, the layer rules, how to run its tests including `DENO_REQUIRED`, and the boundary of Requirement 21.
5. THE Monorepo SHALL contain no unused dependency and no unused code introduced by this spec.
6. WHEN a later spec implements a Port of Requirement 11, THE Port implementation SHALL be verifiable against the same Port_Contract_Suite that the In_Memory_Double satisfies.

## Decisions

These decisions were reviewed and approved. The requirements above are written to hold under the outcome of each decision.

**D1. Location of the Domain_Layer and Application_Layer. Resolved: option (a).** Pure TypeScript modules under `supabase/functions/research/`, in the folders of Requirement 21 criterion 9, with no Deno or Node.js API in the layers. The directory has no `index.ts` and uses `mod.ts` as its entry, because no Edge Function entry point is delivered (Decision D2). The tooling edits are the ones fenced in Requirement 21 criterion 10, plus a `deno.json` with the import map for the Contracts_Package and Zod. Rationale: it matches the project structure rule that the Research_Engine lives there, adds no workspace package, and keeps logic out of the Contracts_Package. The `_shared` directory is not suitable because `run-deno.mjs` skips directories that start with an underscore and because `_shared` is for code that at least two functions use.

**D2. Supabase repository and Edge Function endpoints. Resolved: Ports and In_Memory_Doubles only.** Requirement 21 stands. Rationale: Spec 02 stays independent of infrastructure, as the roadmap states, and needs no migration for the Failure_Record and the quotas. The Supabase repository, the endpoints, and the migration belong to later specs.

**D3. Property-based testing dependency. Resolved: none; exhaustive tests.** The lifecycle has eleven statuses and 121 ordered pairs, and every other tested domain is small and enumerable. `testing.md` section 12 reserves property-based testing for evidence relationship integrity and job state transitions, which belong to Spec 04 and Spec 05. Concurrency is tested through the Checkpoints of Requirement 11, not through random generation.

**D4. Configuration variables and reference values. Resolved.** The variables are required and validated at startup by the `ResearchCoreEnvSchema` of the Contracts_Package, which leaves `BackendEnvSchema` unchanged. The values are documented in `.env.example`, and the code holds no fallback. A missing or invalid value fails with the variable name and no value.

| Variable | Reference value | Justification |
| --- | --- | --- |
| `ANONYMOUS_SESSION_TTL_SECONDS` | 86400 | A visitor gets one day to explore, export, and register to save; this is shorter than the 7-day search cache, so visitor data expires first. |
| `SCOPE_STANDARD_MAX_SOURCES` | 40 | Lets Pain Hunter and Market Hunter combine at least two source types (about 20 each) without unbounded collection. |
| `SCOPE_STANDARD_MAX_QUERIES` | 24 | About 3 search queries for each of the 8 stages; caps Tavily credits per session. |
| `SCOPE_STANDARD_MAX_EXTRACTIONS` | 20 | Half of the sources are fully extracted because extraction is the costliest provider call; must not exceed `SCOPE_STANDARD_MAX_SOURCES`. |
| `SCOPE_STANDARD_MAX_ANALYSES` | 16 | About 2 LLM analyses per stage (one pass plus one repair or follow-up); caps Gemini calls. |
| `SCOPE_STANDARD_MAX_CONCURRENCY` | 3 | Allows parallel queries inside a stage while staying under the low unauthenticated rate limits of the public-data APIs, notably GitHub Search. |
| `ANONYMOUS_MAX_ACTIVE_SESSIONS` | 1 | One research at a time per visitor limits fan-out of unpaid provider spend; a stuck session blocks the visitor until recovery or session expiry (Requirement 21 criterion 12). |
| `USER_MAX_ACTIVE_SESSIONS` | 3 | Lets a registered user compare a few audiences in parallel while bounding spend. |

These are initial reference values, to be tuned with measurements in Specs 04 and 05.

A Research_Session stuck in an Active_Status counts against the active-session maximum until the recovery of Spec 04 sets it to `failed` (Requirement 21 criterion 12).
