# Requirements Document

## Introduction

This document defines Spec 02 (Research Core) of the Problem Hunter roadmap. Research Core is the framework-independent business foundation that manages research sessions and coordinates research operations. It delivers the research domain entities and invariants, the research session lifecycle as a state machine over the eleven Session_Status values, research configuration validation and normalization, the fixed `standard` Research_Scope, the ownership model for registered users and anonymous visitors, the application use cases, the application-defined ports, the Research Engine boundary, an application error taxonomy mapped to the existing `ApiError` contract, and in-memory test doubles with reusable port contract tests.

Research Core builds on Foundation (Spec 01). It reuses the `packages/contracts` package (`SessionStatusSchema`, `ApiErrorSchema`, `parseBackendEnv`), the `research_sessions` and `anonymous_sessions` tables, and the Vitest and Deno tooling. It changes the database schema in no way.

Research Core is independent of Next.js, Supabase clients, Gemini, Tavily, and every other provider or infrastructure implementation. It runs without network access, provider credentials, or a database.

**Out of scope (owned by other specs):**

- LLM, search, extraction, and cache provider interfaces and adapters (Spec 03).
- Supabase Queues, job management, the stage orchestration runtime, caches, request deduplication, retries, interrupted-session recovery, and the Shared Research Pool (Spec 04).
- The four agents, the Evidence Registry, claims, market gaps, opportunities, and audit (Spec 05).
- User interface, personal library, exports, and product specifications (Spec 06).
- Row Level Security policies, API rate limiting infrastructure, SSRF and prompt injection protection, and cross-platform hardening (Spec 07).
- Supabase-backed repository implementations, Edge Function endpoints (`research-create`, `research-status`, and related routes), and database migrations (Decision D2).

Security, validation, and testing are part of this spec, as `.kiro/steering/spec-roadmap.md` requires. Decisions D1 to D4 at the end of this document record the choices that shape the requirements.

## Glossary

- **Research_Core**: The Domain_Layer, Application_Layer, default port implementations, In_Memory_Doubles, and Port_Contract_Suites delivered by this spec, together with the shared schemas it adds to the Contracts_Package.
- **Domain_Layer**: The part of Research_Core that holds entities, value objects, invariants, and the Session_Lifecycle. The Domain_Layer depends on no other layer.
- **Application_Layer**: The part of Research_Core that holds Use_Cases, Ports, Application_Errors, and the Error_Mapper. The Application_Layer depends on the Domain_Layer and the Contracts_Package only.
- **Contracts_Package**: The shared package at `packages/contracts` that holds Zod schemas and inferred types.
- **Quality_Check**: A repository-level command that runs type checking, linting, formatting verification, or tests, as defined in Foundation.
- **Session_Status**: One of the eleven values `pending`, `audience_research`, `pain_discovery`, `pain_validation`, `market_research`, `market_gap_analysis`, `opportunity_generation`, `opportunity_evaluation`, `evidence_audit`, `completed`, `failed`.
- **Research_Stage**: One of the eight Session_Status values from `audience_research` to `evidence_audit`, in that order.
- **Active_Status**: A Session_Status other than `completed` and `failed`.
- **Terminal_Status**: `completed` or `failed`.
- **Session_Lifecycle**: The state machine over the Session_Status values defined in Requirement 5.
- **Research_Session**: The Domain_Layer aggregate that represents one research run, with an identifier, an Owner, a Research_Configuration, the Research_Scope, a Session_Status, an optional Failure_Record, a saved flag, and creation and update timestamps.
- **Configuration_Input**: The untrusted data submitted by a client to start research.
- **Research_Configuration**: The validated and normalized audience, region, optional industry, and languages of a Research_Session.
- **Configuration_Schema**: The Zod schema in the Contracts_Package that validates and normalizes a Configuration_Input into a Research_Configuration.
- **Research_Scope**: A named set of research limits. The only Research_Scope is `standard`.
- **Scope_Limits**: The numeric limits of a Research_Scope: maximum sources, maximum queries, maximum extractions, maximum analyses, and maximum concurrency.
- **Research_Core_Settings**: The backend configuration values of Research_Core listed in Requirement 9, validated by the `ResearchCoreEnvSchema` of the Contracts_Package.
- **Failure_Code**: One of the closed set `provider_error`, `invalid_output`, `timeout`, `limit_exceeded`, `internal_error`, used to classify why a Research_Session failed.
- **Failure_Record**: The pair of a Failure_Code and the Session_Status (`failed_at_status`) that the Research_Session had when the failure was recorded.
- **Principal**: The authenticated caller of a Use_Case, resolved by the presentation boundary from verified credentials and never from request body fields. A Principal is a User_Principal, an Anonymous_Principal, or a System_Principal.
- **User_Principal**: A Principal that carries the identifier of a registered user verified through Supabase Auth.
- **Anonymous_Principal**: A Principal that carries an Anonymous_Credential presented by a visitor, or no credential for a visitor who has no Anonymous_Session yet.
- **System_Principal**: A Principal for trusted backend execution. A System_Principal is never constructed from request data.
- **Owner**: The party that owns a Research_Session: a registered user or an Anonymous_Session.
- **Anonymous_Session**: A temporary visitor identity with an identifier, a Credential_Hash, a creation timestamp, and an expiration timestamp.
- **Anonymous_Credential**: A secret random value that proves control of an Anonymous_Session.
- **Credential_Hash**: The cryptographic hash of an Anonymous_Credential. Only the Credential_Hash is stored.
- **Port**: An interface defined by the Application_Layer that infrastructure implements.
- **In_Memory_Double**: A deterministic, network-free implementation of a Port used by automated tests, with failure injection.
- **Port_Contract_Suite**: A reusable test function, parameterized by a factory that creates the Port implementation under test, that asserts the contract of one Port.
- **Use_Case**: An Application_Layer operation that coordinates domain behavior through Ports: `CreateResearchSession`, `GetResearchStatus`, `SaveResearchSession`, `AdvanceResearchSession`, and `FailResearchSession`.
- **Research_Engine**: The backend capability that coordinates the research lifecycle across requests. In Research_Core the Research_Engine boundary consists of the Engine_Entry_Points and the Stage_Scheduler Port.
- **Engine_Entry_Points**: The `AdvanceResearchSession` and `FailResearchSession` Use_Cases, callable only by a System_Principal.
- **Stage_Scheduler**: The Port through which the Application_Layer requests that a Research_Stage be queued for execution.
- **Session_View**: The user-facing representation of a Research_Session, defined by the Contracts_Package, with no owner identifier and no credential data.
- **Application_Error**: A typed error raised by the Application_Layer with an Error_Code, a fixed user-safe message, and an optional internal cause that is never serialized.
- **Error_Code**: One of `VALIDATION_FAILED`, `AUTHENTICATION_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `LIMIT_EXCEEDED`, `INTERNAL_ERROR`.
- **Error_Mapper**: The function that converts any thrown value into an `ApiError` of the Contracts_Package.
- **Architecture_Test**: An automated test that inspects module imports and fails when a dependency rule is violated.
- **Conditional_Operation**: An operation of the `ResearchSessionRepository` Port that reads the current state and writes the new state only when a stated condition holds: the active-session-capped insert (Requirement 9 criterion 2), the conditional status update (Requirement 12 criterion 7), and the conditional ownership change (Requirement 11 criterion 5).
- **Interleaving_Point**: A point inside a Conditional_Operation, between the read of the current state and the write of the new state, at which another call could run (for example an `await`).
- **Failure_Hook**: The failure and delay injection hook of an In_Memory_Double that runs injected failures or delays for one repository operation.

## Requirements

### Requirement 1: Framework-Independent Core and Location

**User Story:** As a maintainer, I want the research domain and application code isolated from frameworks, providers, and runtimes, so that business rules are testable in isolation and run unchanged in Node.js and Deno.

#### Acceptance Criteria

1. THE Domain_Layer and THE Application_Layer SHALL import no module from Next.js, React, a Supabase client library, a provider SDK, a Node.js built-in module (with or without the `node:` prefix), or the `Deno` namespace.
2. THE Research_Core SHALL be located at `supabase/functions/research/`, with the Domain_Layer, the Application_Layer, and the default port implementations in separate subdirectories, a `mod.ts` entry file, and a `deno.json` import map for the Contracts_Package and Zod (Decision D1).
3. THE Contracts_Package SHALL receive Research_Core schemas and inferred types only and SHALL contain no Research_Core business logic.
4. THE `apps/web` workspace SHALL contain no Research_Core logic.
5. THE Research_Core SHALL use explicit `.ts` extensions in relative imports and SHALL pass the TypeScript type check without Node.js type definitions in the Domain_Layer and Application_Layer project.
6. WHEN the aggregate `pnpm check` command runs, THE Quality_Checks for type checking, linting, formatting, and testing SHALL cover the Research_Core directory.
7. WHEN the test Quality_Check runs, THE Research_Core tests SHALL execute without network access, without a database, and without provider credentials.
8. THE Research_Core SHALL add no runtime dependency beyond Zod and SHALL add no new workspace package.

### Requirement 2: Architectural Layering

**User Story:** As an architect, I want the layer rules of `architecture.md` enforced by tests, so that dependencies keep pointing inward.

#### Acceptance Criteria

1. THE Domain_Layer SHALL depend on no module of the Application_Layer and on no infrastructure module.
2. THE Application_Layer SHALL reach persistence, time, identifier generation, credential generation and hashing, and stage scheduling only through Ports.
3. THE Research_Core SHALL define each Port in the Application_Layer and SHALL place each Port implementation outside the Domain_Layer and the Application_Layer.
4. THE Domain_Layer and THE Application_Layer SHALL contain no provider-specific type, no SQL, and no HTTP type.
5. THE Research_Core SHALL contain no circular import between modules.
6. THE Research_Core SHALL include an Architecture_Test that fails WHEN a Domain_Layer or Application_Layer module breaks criterion 1 or 2, breaks Requirement 1 criterion 1, or contains a circular import.
7. IF the Architecture_Test is missing from the Research_Core, so that no automated layering check exists, THEN THE test Quality_Check SHALL fail, even when no Domain_Layer or Application_Layer module violates criteria 1 to 5 or Requirement 1 criterion 1.

### Requirement 3: Research Configuration Validation

**User Story:** As a visitor, I want my research request validated against clear rules, so that invalid or abusive input is rejected before any research starts.

#### Acceptance Criteria

1. THE Configuration_Schema SHALL accept a Configuration_Input with the fields `audience`, `region`, `languages`, and an optional `industry`.
2. THE Configuration_Schema SHALL require `audience` to contain between 2 and 200 characters, `region` between 2 and 100 characters, and `industry`, when present and non-empty, between 2 and 100 characters, each measured after normalization.
3. THE Configuration_Schema SHALL require `languages` to contain between 1 and 5 entries, each an ISO 639-1 language code.
4. IF a Configuration_Input omits `audience`, `region`, or `languages`, THEN THE Configuration_Schema SHALL return a validation failure that names the missing field.
5. IF a Configuration_Input contains a field other than `audience`, `region`, `industry`, and `languages`, THEN THE Configuration_Schema SHALL return a validation failure. This includes the fields `scope`, `sources`, `status`, `userId`, `anonymousSessionId`, and `isSaved`.
6. IF a text field of a Configuration_Input is not a string, or `languages` is not an array of strings, THEN THE Configuration_Schema SHALL return a validation failure.
7. IF a text field contains a Unicode control character other than ordinary whitespace, or a bidirectional override or isolate character (U+202A to U+202E and U+2066 to U+2069), THEN THE Configuration_Schema SHALL return a validation failure.
8. IF a Configuration_Input fails validation, THEN THE Configuration_Schema SHALL return failure details that contain field paths and rule names only and SHALL NOT contain the rejected input values.
9. THE Configuration_Schema SHALL live in the Contracts_Package so that the Web_App and the backend validate with one definition, AND server-side validation SHALL remain mandatory regardless of client-side validation.

### Requirement 4: Research Configuration Normalization

**User Story:** As a developer, I want configuration values normalized to one canonical form, so that equal requests produce equal sessions and later cache keys stay consistent.

#### Acceptance Criteria

1. WHEN a Configuration_Input passes validation, THE Configuration_Schema SHALL produce a Research_Configuration whose text fields are Unicode NFC normalized, trimmed, and have each run of whitespace replaced by a single space.
2. WHEN `industry` is absent or empty after trimming, THE Configuration_Schema SHALL produce a Research_Configuration with no industry value.
3. WHEN a language code is submitted, THE Configuration_Schema SHALL lowercase the code.
4. WHEN `languages` contains duplicate codes after lowercasing, THE Configuration_Schema SHALL remove later duplicates and keep the order of first occurrence.
5. THE Configuration_Schema SHALL preserve the letter case of `audience`, `region`, and `industry` apart from the normalization of criterion 1.
6. FOR ALL valid Configuration_Inputs, normalizing the resulting Research_Configuration again SHALL produce an equal Research_Configuration (idempotence).
7. FOR ALL valid Research_Configurations, serializing to JSON and parsing the JSON with the Configuration_Schema SHALL produce an equal Research_Configuration (round-trip property).

### Requirement 5: Research Session Lifecycle

**User Story:** As a maintainer, I want the session lifecycle defined as a state machine in the domain, so that every status change obeys one set of rules and no stage is skipped.

#### Acceptance Criteria

1. THE Session_Lifecycle SHALL define the Session_Status values as exactly those of the existing `SessionStatusSchema` of the Contracts_Package, without redefining them.
2. THE Session_Lifecycle SHALL permit a transition from `pending` to `audience_research`, from each Research_Stage to the next Research_Stage in order, and from `evidence_audit` to `completed`.
3. THE Session_Lifecycle SHALL permit a transition from each Active_Status to `failed`.
4. THE Session_Lifecycle SHALL permit no transition from `completed` or `failed`.
5. IF a transition outside criteria 2 and 3 is requested, THEN THE Session_Lifecycle SHALL reject the transition with an `INVALID_TRANSITION` Application_Error, including any transition that skips a Research_Stage or moves backward.
6. WHEN a Research_Session transitions to `failed`, THE Domain_Layer SHALL record a Failure_Record with a Failure_Code and the previous Session_Status as `failed_at_status`.
7. THE Domain_Layer SHALL reject a Failure_Record on a Research_Session whose Session_Status is not `failed`, and SHALL reject a `failed` Research_Session that has no Failure_Record.
8. WHEN the Session_Lifecycle evaluates a transition, THE Domain_Layer SHALL return a new Research_Session value and SHALL leave the original Research_Session unchanged.
9. THE Research_Core tests SHALL evaluate all 121 ordered pairs of Session_Status values against the Session_Lifecycle and SHALL assert the permitted and rejected sets of criteria 2 to 4.

### Requirement 6: Research Scope and Settings

**User Story:** As an operator, I want every research session to use the `standard` scope with limits configured on the backend, so that users never choose scopes or sources and resource consumption stays bounded.

#### Acceptance Criteria

1. THE Research_Core SHALL assign the `standard` Research_Scope to every Research_Session at creation, regardless of the Configuration_Input.
2. THE Research_Core SHALL define the Scope_Limits of the `standard` Research_Scope as positive integers for maximum sources, maximum queries, maximum extractions, maximum analyses, and maximum concurrency.
3. THE Research_Core SHALL read the Scope_Limits and the settings of Requirement 9 from backend configuration through the `ResearchCoreEnvSchema` and SHALL hold no fallback values in code.
4. IF a required Research_Core_Settings variable is missing, zero, negative, not an integer, or not a safe integer, THEN THE `ResearchCoreEnvSchema` SHALL fail validation with an error that names the variable and does not contain its value.
5. IF the maximum extractions exceeds the maximum sources, THEN THE `ResearchCoreEnvSchema` SHALL fail validation with an error that names both variables.
6. THE `ResearchCoreEnvSchema` SHALL leave the existing `BackendEnvSchema` unchanged, AND THE `.env.example` file SHALL document each Research_Core_Settings variable with a reference value.
7. THE Research_Core SHALL expose the Scope_Limits to the Research_Engine through a read-only `ScopeLimitsProvider` Port and SHALL enforce no Scope_Limit itself, because enforcement belongs to the pipeline of Spec 04.

### Requirement 7: Ownership and Anonymous Sessions

**User Story:** As a visitor, I want to research without registering and keep exclusive access to my own research, so that nobody else can read or change it.

#### Acceptance Criteria

1. THE Research_Core SHALL give each Research_Session exactly one Owner, either a registered user or an Anonymous_Session.
2. WHEN an Anonymous_Principal without an Anonymous_Credential creates a Research_Session, THE `CreateResearchSession` Use_Case SHALL create an Anonymous_Session, return the new Anonymous_Credential once in the Use_Case result, and store only its Credential_Hash.
3. THE Research_Core SHALL generate each Anonymous_Credential through a `CredentialGenerator` Port with at least 256 bits of entropy, and SHALL compute each Credential_Hash through a `CredentialHasher` Port using a cryptographic hash.
4. WHEN a Use_Case receives an Anonymous_Credential, THE Application_Layer SHALL resolve the Anonymous_Session by Credential_Hash and SHALL grant access only to Research_Sessions owned by that Anonymous_Session.
5. IF an Anonymous_Credential is unknown, malformed, or belongs to an expired Anonymous_Session, THEN THE Application_Layer SHALL raise an `AUTHENTICATION_REQUIRED` Application_Error.
6. THE Application_Layer SHALL set the expiration of each new Anonymous_Session to the creation time plus `ANONYMOUS_SESSION_TTL_SECONDS`.
7. THE Application_Layer SHALL resolve the Owner from the Principal and SHALL ignore any owner identifier supplied in Use_Case input.
8. THE Research_Core SHALL NOT include an Anonymous_Credential or Credential_Hash in any Session_View, Application_Error, log message, or `ApiError`.

### Requirement 8: Authorization

**User Story:** As a registered user or visitor, I want every operation to verify that I own the research session, so that authentication alone never grants access to unrelated research.

#### Acceptance Criteria

1. WHEN a Use_Case reads or changes a Research_Session, THE Application_Layer SHALL verify that the Principal owns the Research_Session before returning data or changing state.
2. IF a Principal requests a Research_Session that exists but is owned by another Owner, THEN THE Application_Layer SHALL raise the same `NOT_FOUND` Application_Error as for a Research_Session that does not exist.
3. IF a User_Principal or Anonymous_Principal invokes `AdvanceResearchSession` or `FailResearchSession`, THEN THE Application_Layer SHALL raise a `FORBIDDEN` Application_Error and SHALL change no state.
4. THE Research_Core SHALL define the Principal as a discriminated union that the presentation boundary constructs, AND THE Application_Layer SHALL NOT construct a System_Principal from Use_Case input.
5. THE Research_Core tests SHALL cover, for each Use_Case, access by the owner, by another registered user, by another Anonymous_Session, by an expired Anonymous_Session, and by a Principal of the wrong type.

### Requirement 9: Active-Session Limits

**User Story:** As an operator, I want a bounded number of simultaneous research sessions per Owner, so that unpaid provider spend stays bounded.

#### Acceptance Criteria

1. THE Research_Core SHALL read `ANONYMOUS_MAX_ACTIVE_SESSIONS` and `USER_MAX_ACTIVE_SESSIONS` as Research_Core_Settings, together with `ANONYMOUS_SESSION_TTL_SECONDS` and the five `SCOPE_STANDARD_MAX_*` Scope_Limits.
2. WHEN a Use_Case creates a Research_Session, THE `ResearchSessionRepository` Port SHALL insert the Research_Session only if the Owner has fewer Research_Sessions in an Active_Status than the maximum for that Owner type, in one atomic operation.
3. IF the Owner already has the maximum number of Research_Sessions in an Active_Status, THEN THE `CreateResearchSession` Use_Case SHALL raise a `LIMIT_EXCEEDED` Application_Error and SHALL create no Research_Session.
4. WHEN concurrent `CreateResearchSession` calls for one Owner reach the maximum, THE Research_Core In_Memory_Double SHALL insert exactly the number of Research_Sessions the maximum permits.
5. WHEN a Research_Session reaches a Terminal_Status, THE Application_Layer SHALL stop counting that Research_Session against the maximum.
6. THE Research_Core SHALL leave request rate limiting and export quotas to Spec 07 and SHALL define no `UsageLimiter` Port.

### Requirement 10: Create and Read Use Cases

**User Story:** As a visitor, I want to start research and check its status, so that I can follow the progress of my own research.

#### Acceptance Criteria

1. WHEN `CreateResearchSession` receives a valid Configuration_Input from a Principal that is a User_Principal or an Anonymous_Principal, THE Application_Layer SHALL persist a Research_Session with Session_Status `pending`, the normalized Research_Configuration, the `standard` Research_Scope, the resolved Owner, and `isSaved` false.
2. WHEN `CreateResearchSession` persists a Research_Session, THE Application_Layer SHALL request the `audience_research` stage from the Stage_Scheduler exactly once for that Research_Session.
3. IF `CreateResearchSession` receives a Configuration_Input that fails the Configuration_Schema, THEN THE Application_Layer SHALL raise a `VALIDATION_FAILED` Application_Error and SHALL persist nothing.
4. IF the Stage_Scheduler fails after the Research_Session is persisted, THEN THE `CreateResearchSession` Use_Case SHALL mark the Research_Session `failed` with the Failure_Code `internal_error` and SHALL raise an `INTERNAL_ERROR` Application_Error.
5. WHEN `GetResearchStatus` receives a Research_Session identifier owned by the Principal, THE Application_Layer SHALL return a Session_View with the identifier, Session_Status, Research_Configuration, Research_Scope name, Failure_Code when present, saved flag, and timestamps.
6. IF a Research_Session identifier is not a valid UUID, THEN THE Application_Layer SHALL raise a `VALIDATION_FAILED` Application_Error.
7. THE Session_View schema in the Contracts_Package SHALL contain no owner identifier, no Anonymous_Credential, no Credential_Hash, and no internal cause.

### Requirement 11: Save Use Case

**User Story:** As a visitor who registers, I want my existing research attached to my account, so that I can keep it permanently.

#### Acceptance Criteria

1. WHEN a User_Principal invokes `SaveResearchSession` for a Research_Session owned by that user, THE Application_Layer SHALL set the saved flag to true and SHALL return the Session_View.
2. WHEN a User_Principal presents a valid, unexpired Anonymous_Credential and the identifier of a Research_Session owned by the matching Anonymous_Session, THE `SaveResearchSession` Use_Case SHALL change the Owner of that Research_Session to the user and set the saved flag to true.
3. IF the Anonymous_Credential in a `SaveResearchSession` request does not own the Research_Session, or the Anonymous_Session has expired, THEN THE Application_Layer SHALL raise a `NOT_FOUND` Application_Error for an unowned Research_Session or an `AUTHENTICATION_REQUIRED` Application_Error for an unknown or expired credential, and SHALL change no ownership.
4. IF an Anonymous_Principal invokes `SaveResearchSession`, THEN THE Application_Layer SHALL raise an `AUTHENTICATION_REQUIRED` Application_Error.
5. THE `ResearchSessionRepository` Port SHALL change ownership in one atomic, conditional operation, so that two concurrent associations of one Research_Session apply exactly one association.
6. WHEN `SaveResearchSession` repeats a completed save with the same User_Principal, THE Application_Layer SHALL return the same Session_View and SHALL change no further state (idempotence). This criterion does not apply to a repeat made through the Anonymous_Credential; criterion 7 governs that case.
7. IF `SaveResearchSession` is repeated with an Anonymous_Credential after that Anonymous_Credential already transferred ownership of the Research_Session to a user, THEN THE Application_Layer SHALL raise a `NOT_FOUND` Application_Error, or an `AUTHENTICATION_REQUIRED` Application_Error where the Anonymous_Credential is unknown or expired (criterion 3), and SHALL change no state, because the Anonymous_Credential no longer owns the Research_Session.

### Requirement 12: Research Engine Boundary and Engine Use Cases

**User Story:** As a pipeline developer, I want a defined boundary through which the trusted engine advances or fails a session, so that Spec 04 can drive the stages without redefining the lifecycle rules.

#### Acceptance Criteria

1. WHEN a System_Principal invokes `AdvanceResearchSession` with a Research_Session identifier and an expected Session_Status that equals the current Session_Status, THE Application_Layer SHALL transition the Research_Session to the next Session_Status of the Session_Lifecycle.
2. WHEN `AdvanceResearchSession` moves a Research_Session to a Research_Stage, THE Application_Layer SHALL request that stage from the Stage_Scheduler exactly once.
3. WHEN `AdvanceResearchSession` moves a Research_Session to `completed`, THE Application_Layer SHALL request no stage from the Stage_Scheduler.
4. IF `AdvanceResearchSession` receives an expected Session_Status that differs from the current Session_Status, THEN THE Application_Layer SHALL change nothing, request no stage, and return an `already_advanced` outcome that contains the current Session_View (duplicate delivery tolerance).
5. WHEN `FailResearchSession` receives a valid Failure_Code for a Research_Session in an Active_Status, THE Application_Layer SHALL transition the Research_Session to `failed` with a Failure_Record.
6. IF `FailResearchSession` targets a Research_Session already in a Terminal_Status, THEN THE Application_Layer SHALL change nothing and return an outcome that contains the existing Session_View.
7. THE `ResearchSessionRepository` Port SHALL apply each status change as a conditional update on the expected current Session_Status, so that of two concurrent changes from one status exactly one is applied.
8. WHEN `AdvanceResearchSession` and `FailResearchSession` run concurrently on one Research_Session, THE Research_Core SHALL end in a Session_Status that the Session_Lifecycle permits and SHALL record at most one Failure_Record.
9. THE Research_Core SHALL define no stage execution, job state, queue message, retry policy, or recovery logic, because those belong to Spec 04.
10. THE Research_Core SHALL define the Stage_Scheduler Port as accepting a Research_Session identifier and a Research_Stage and returning no provider-specific value.
11. WHEN `AdvanceResearchSession` and `FailResearchSession` run concurrently on one Research_Session from the same expected current Session_Status, THE Research_Core SHALL give failure precedence: the Research_Session SHALL end in `failed`, `AdvanceResearchSession` SHALL NOT leave the Research_Session in a non-failed Session_Status, and `AdvanceResearchSession` SHALL request no stage once the failure is applied. This criterion refines criterion 8 and stays within criteria 7 and 8: each status change remains a conditional update, at most one Failure_Record exists, and the final Session_Status is one the Session_Lifecycle permits.
12. IF the conditional update of `AdvanceResearchSession` is applied before the failure, THEN THE `FailResearchSession` Use_Case SHALL apply the failure from the new Session_Status, retrying its conditional update against the re-read Session_Status (bounded by the number of Active_Status values), so that the final Session_Status is `failed` with `failed_at_status` equal to the new Session_Status. In that interleaving the stage request already made by `AdvanceResearchSession` MAY exist for a Research_Session that is now `failed`, and Spec 04 SHALL read the stored Session_Status before executing any requested stage. IF the failure is applied first, THEN the conditional update of `AdvanceResearchSession` SHALL be not applied, and `AdvanceResearchSession` SHALL request no stage and return the `already_advanced` outcome of criterion 4.

### Requirement 13: Application Errors and Error Mapping

**User Story:** As a client developer, I want every failure returned in the shared `ApiError` shape without internal details, so that clients can handle errors uniformly and nothing sensitive leaks.

#### Acceptance Criteria

1. THE Application_Layer SHALL signal expected failures only through Application_Errors with one of the Error_Code values.
2. THE Error_Mapper SHALL convert each Application_Error into an `ApiError` whose `code` equals the Error_Code and whose `message` equals the fixed user-safe message of that Error_Code.
3. WHEN the Error_Mapper receives a value that is not an Application_Error, THE Error_Mapper SHALL return an `ApiError` with the code `INTERNAL_ERROR` and a fixed message.
4. THE Error_Mapper SHALL exclude stack traces, causes, owner identifiers, credentials, rejected input values, and database details from every `ApiError`.
5. THE Error_Mapper SHALL return a value that passes the existing `ApiErrorSchema` for every input.
6. THE Application_Layer SHALL preserve the original cause of an unexpected failure on the Application_Error for internal diagnostics, AND SHALL NOT serialize the cause.

### Requirement 14: Application Ports

**User Story:** As a developer of later specs, I want all infrastructure needs defined as small ports, so that persistence, time, and scheduling can be replaced without changing business logic.

#### Acceptance Criteria

1. THE Application_Layer SHALL define the Ports `ResearchSessionRepository`, `AnonymousSessionRepository`, `Clock`, `IdGenerator`, `CredentialGenerator`, `CredentialHasher`, `StageScheduler`, and `ScopeLimitsProvider`, and SHALL define no Port without a Use_Case that needs it.
2. THE Port definitions SHALL use only Domain_Layer types, Contracts_Package types, and standard TypeScript types.
3. THE Research_Core SHALL provide default implementations of `Clock`, `IdGenerator`, `CredentialGenerator`, and `CredentialHasher` using Web-standard APIs available in both Node.js and Deno (`crypto.randomUUID`, `crypto.getRandomValues`, `crypto.subtle`), outside the Domain_Layer and the Application_Layer.
4. THE Research_Core SHALL NOT provide Supabase-backed implementations of `ResearchSessionRepository`, `AnonymousSessionRepository`, or `StageScheduler` (Decision D2).
5. WHEN the `ResearchSessionRepository` Port reports a conditional update that matched no row, THE Port SHALL return an explicit not-applied result and SHALL NOT throw.

### Requirement 15: In-Memory Doubles and Port Contract Suites

**User Story:** As a developer, I want deterministic in-memory doubles and reusable contract tests for every port, so that Use_Cases are tested without infrastructure and later implementations are proven equivalent.

#### Acceptance Criteria

1. THE Research_Core SHALL provide an In_Memory_Double for each Port of Requirement 14 criterion 1, with a controllable clock, deterministic identifiers, deterministic credentials, and failure injection for each repository and scheduler operation.
2. THE Research_Core SHALL provide a Port_Contract_Suite for `ResearchSessionRepository`, `AnonymousSessionRepository`, `StageScheduler`, `Clock`, `IdGenerator`, `CredentialGenerator`, and `CredentialHasher`, each parameterized by a factory.
3. THE In_Memory_Doubles and the default implementations of Requirement 14 criterion 3 SHALL each pass the Port_Contract_Suite of their Port.
4. THE `ResearchSessionRepository` Port_Contract_Suite SHALL assert the atomic insert under the active-session maximum, the conditional status update, the conditional ownership change, and owner-scoped lookup.
5. WHEN a later spec implements a Port, THE implementation SHALL be verifiable by running the same Port_Contract_Suite.
6. THE In_Memory_Doubles SHALL be located outside the production entry `mod.ts` exports used by Edge Functions, so that test code is not shipped in an Edge Function bundle.
7. THE `ResearchSessionRepository` In_Memory_Double SHALL execute each Conditional_Operation as a single synchronous compare-and-swap step that reads the current state and writes the new state with no Interleaving_Point between them.
8. IF a Conditional_Operation of the `ResearchSessionRepository` In_Memory_Double cannot be written without an Interleaving_Point, THEN THE In_Memory_Double SHALL guard the read and the write of that Conditional_Operation with one explicit in-memory lock that is released on success and on failure.

### Requirement 16: Testing of the Research Core

**User Story:** As a maintainer, I want business rules, failures, and authorization boundaries covered by deterministic tests, so that the core stays reliable when providers and infrastructure change.

#### Acceptance Criteria

1. THE Research_Core SHALL include unit tests for the Configuration_Schema covering each rule of Requirements 3 and 4, including the idempotence and round-trip properties as parametrized tests over a fixed list of representative and boundary inputs.
2. THE Research_Core SHALL include unit tests for the Session_Lifecycle covering the 121-pair evaluation of Requirement 5 criterion 9 and the Failure_Record invariants.
3. THE Research_Core SHALL include Use_Case tests, using the In_Memory_Doubles, for every acceptance criterion of Requirements 7, 8, 9, 10, 11, and 12, including the negative cases that reject unauthorized, expired, malformed, and duplicate requests.
4. THE Research_Core SHALL include tests that inject failures into each Port operation used by a Use_Case and assert that the Use_Case fails safely, raises an `INTERNAL_ERROR` or the specified Application_Error, and leaves previously committed valid state unchanged.
5. THE Research_Core SHALL include concurrency tests, run through `Promise.all` over the In_Memory_Doubles, for duplicate `AdvanceResearchSession` delivery, concurrent advance and fail, concurrent association of one Research_Session, and concurrent creation at the active-session maximum, asserting the outcomes of Requirements 9, 11, and 12. For concurrent advance and fail, the test SHALL cover every interleaving of the two conditional updates and SHALL assert that the final Session_Status is `failed`, that exactly one Failure_Record exists, and that zero stage requests exist for any `AdvanceResearchSession` call that lost its conditional update (Requirement 12 criteria 11 and 12).
6. THE Research_Core SHALL include tests that serialize Session_Views, Application_Errors, and `ApiError` values and assert the absence of Anonymous_Credentials, Credential_Hashes, owner identifiers, causes, and stack traces.
7. THE Research_Core SHALL include tests for the Error_Mapper (Requirement 13) and the `ResearchCoreEnvSchema` (Requirement 6) that cover each variable and each failure case.
8. THE Research_Core SHALL include one test that type checks and imports `mod.ts` under Deno, WHEN Deno is available, so that Node.js and Deno portability stays verified; IF Deno is absent, THEN THE Deno step SHALL be skipped with an explicit log line, consistent with the existing `scripts/run-deno.mjs` behavior.
9. THE Research_Core SHALL NOT add a property-based testing dependency, because the tested domains are small and enumerable, and property-based testing is reserved by `.kiro/steering/testing.md` section 12 for evidence relationship integrity and job state transitions (Decision D3).
10. THE default automated test suite of Research_Core SHALL pass without Gemini, Tavily, or other provider credentials and without network access.
11. THE Research_Core SHALL include a deterministic test for each Conditional_Operation of the `ResearchSessionRepository` In_Memory_Double that starts N concurrent calls (N greater than the permitted number of successes) through `Promise.all` and asserts exactly the permitted outcomes: as many applied results as the active-session maximum permits for the capped insert, and exactly one applied result for each conditional status update and each conditional ownership change, with all other calls returning the not-applied result.
12. THE Research_Core SHALL include a test that proves the absence of an Interleaving_Point in each Conditional_Operation of the `ResearchSessionRepository` In_Memory_Double, by asserting that the Failure_Hook runs only before the read or after the write of that Conditional_Operation and never between the read and the write, including when the Failure_Hook injects a delay or a failure.

### Requirement 17: Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Research Core, so that Specs 03 and 04 can build on it.

#### Acceptance Criteria

1. WHEN the aggregate `pnpm check` command runs on the committed Research_Core, THE Monorepo SHALL report zero failures in type checking, linting, format verification, tests, and the existing guard checks.
2. THE Research_Core SHALL satisfy the structure, boundaries, and restrictions of `.kiro/steering/architecture.md`, `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, `.kiro/steering/security.md`, and `.kiro/steering/testing.md`.
3. THE Contributor_Guide SHALL describe the Research_Core location, the layer rules, how to run its tests, and the scope boundary of this spec.
4. THE Monorepo SHALL contain no unused dependency and no unused code introduced by this spec.

## Decisions

**D1. Location of the Domain_Layer and Application_Layer. Proposed: pure TypeScript modules under `supabase/functions/research/`.** The directory has a `mod.ts` entry and no `index.ts`, because this spec delivers no Edge Function (Decision D2), and `scripts/run-deno.mjs` runs only functions that have an `index.ts`. Rationale: `.kiro/steering/project-structure.md` places the Research Engine there, the Contracts_Package receives schemas only, and no new package is needed. Alternatives considered: a new `packages/research-core` workspace package (rejected: adds a package without a second consumer; the web app must not use the engine) and `supabase/functions/_shared/` (rejected: the directory is reserved for code shared by at least two functions and `run-deno.mjs` skips underscore directories). Consequence: the root Vitest `include` list and the TypeScript project list gain the Research_Core directory.

**D2. Infrastructure and endpoints. Proposed: ports and in-memory doubles only.** Supabase repositories, Edge Function routes, and migrations (including a column for the Failure_Record) belong to Spec 04 and later. Rationale: the roadmap requires the core to be independent of infrastructure. Consequence: the Failure_Record exists in the domain and the Port contract now, and Spec 04 adds its persistence by migration.

**D3. Property-based testing. Proposed: no dependency.** The lifecycle has 121 ordered pairs, and configuration idempotence and round-trip are verified over a fixed input list. Job state transition property tests belong to Spec 04, where a dependency can be justified.

**D4. Reference values for Research_Core_Settings. Proposed, to be tuned in Specs 04 and 05.**

| Variable | Reference value |
| --- | --- |
| `ANONYMOUS_SESSION_TTL_SECONDS` | 86400 |
| `SCOPE_STANDARD_MAX_SOURCES` | 40 |
| `SCOPE_STANDARD_MAX_QUERIES` | 24 |
| `SCOPE_STANDARD_MAX_EXTRACTIONS` | 20 |
| `SCOPE_STANDARD_MAX_ANALYSES` | 16 |
| `SCOPE_STANDARD_MAX_CONCURRENCY` | 3 |
| `ANONYMOUS_MAX_ACTIVE_SESSIONS` | 1 |
| `USER_MAX_ACTIVE_SESSIONS` | 3 |

A Research_Session stuck in an Active_Status counts against the maximum until Spec 04 recovery marks it `failed`.
