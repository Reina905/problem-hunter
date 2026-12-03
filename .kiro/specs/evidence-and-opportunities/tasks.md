# Implementation Plan: Evidence and Opportunities

## Overview

Implementation language: TypeScript, as defined in the design (Node.js for Vitest and `packages/contracts`; Deno-compatible code under `supabase/functions/research/` and the eight new Edge Function directories; SQL for migrations and database functions). Tasks are ordered by dependency: contracts schemas and the agent env schema, tooling and `.env.example`, pure Domain_Layer rules with their enumerated tests, application Ports, settings, checkpoint schemas, shared agent runtime, In_Memory_Doubles and Port_Contract_Suites, the one property-based test, the four agents (Pain Hunter, Market Hunter, Opportunity Architect, Evidence Auditor) with their prompts, Output_Schemas, and handler tests, handler registration and pipeline-level tests, the three migrations, Supabase implementations with database tests, the read use case and eight routes with authorization tests, security and reliability tests, documentation, and a final completion task.

**Dependency on Specs 03 and 04 (Decision D1).** This spec implements against the documented Spec 03 Provider_Ports, normalized value schemas, `ProviderError`, and In_Memory_Provider_Doubles, and against the Spec 04 `StageHandler`, `StageContext`, `StageServices`, `HandlerRegistry`, cache doubles, and Research_Pool tables. Specs 03 and 04 are specified and not yet implemented. Tasks 1 to 5 (contracts, tooling, Domain_Layer rules) and tasks 6.1, 6.3, 6.6, 6.7, and 6.8 (Ports, checkpoint schemas, doubles, and contract suites) use no Spec 03 or Spec 04 code and can run now. Every other task is gated on the Spec 03 or Spec 04 code it imports: 6.2, 6.4, 6.5, 6.9, 6.10, 7, 8 to 12, 14 to 15 (the migrations sort after the Spec 04 migrations `20250115*` and need the Spec 04 `sources` columns), 17, and 18. Before task 14.1, read the implemented Spec 04 migrations and confirm the file timestamps in this plan still sort after them. Every automated test of this spec uses the doubles, never a real adapter and never the network.

**Property test prerequisite (Decision D14, Open Question OQ1).** The one property-based test (task 7) uses `fast-check`. This spec adds no dependency and edits no guard. It relies on Spec 04 adding `fast-check` as a pinned root development dependency and on Spec 04 updating the `scripts/check-secrets.test.ts` rule to allow only `fast-check` as a root development dependency (Spec 04 task 4.3 and the rule change that Decision D14 assumes). Task 7.1 verifies both prerequisites and stops the task if either is missing. Until they exist, task 7 stays unexecuted and every other task is unaffected.

**Testing conventions.** The design has fourteen Correctness Properties. Property 1 (evidence relationship integrity) is the only generator-based property and uses `fast-check` (task 7). Properties 2 to 10 and 12 to 14 are exhaustive or parametrized Vitest tests over explicit, finite fixture lists. Property 11 runs as Port_Contract_Suites against both the In_Memory_Doubles (task 6.8) and the Supabase implementations (task 15.4). Each property test is tagged in its file with `// Feature: evidence-and-opportunities, Property N: <title>`. Test sub-tasks that Requirement 28 makes mandatory are not marked optional. Only tests that add coverage beyond those requirements carry the `*` postfix.

This spec adds no queue, no worker, no provider, no workspace package, no runtime dependency, and no development dependency. The assertions of the existing Specs 01 to 04 tests stay textually unchanged.

## Tasks

- [ ] 1. Add Evidence and Opportunities schemas to the contracts package
  - [ ] 1.1 Implement the evidence enums
    - Create `packages/contracts/src/evidence-enums.ts` with the constant arrays `CLAIM_TYPES`, `AUDIT_STATUSES`, `STANCES`, `SOURCE_ACCESSIBILITY`, `EXCERPT_ORIGINS`, `EVIDENCE_CLASSES`, `VALIDATION_STATUSES`, `OBSERVED_FREQUENCIES`, `LEVELS`, `COVERAGES`, `PRICING_STATUSES`, `SCORE_DIMENSIONS`, and `LIMITATION_CODES`, each with a Zod enum and an inferred type
    - Use the exact values the design lists, including the twelve limitation codes
    - Import nothing outside Zod
    - _Requirements: 6.5, 6.6, 6.7, 15.1, 18.9, 20.7, 21.8_

  - [ ] 1.2 Implement the agent environment schema
    - Create `packages/contracts/src/agent-env.ts` with `AgentEnvSchema`, `AgentEnv`, and `parseAgentEnv` for `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX`, `EVIDENCE_EXCERPT_MAX_CHARS`, `AGENT_TIME_MARGIN_MS`, and `RESULTS_PAGE_SIZE_MAX`
    - Reuse the Foundation `positiveSafeInt` helper, hold no default values, make the schema strict, and name the variable and never its value in every error
    - Leave `BackendEnvSchema`, `ResearchCoreEnvSchema`, the provider env schema, and `PipelineEnvSchema` unchanged
    - _Requirements: 25.1, 25.2, 25.3_

  - [ ] 1.3 Implement the results response schemas
    - Create `packages/contracts/src/results-view.ts` with strict schemas `SourceRefSchema`, `EvidenceViewSchema`, `ClaimViewSchema`, `ConfidenceViewSchema`, `ScoreViewSchema`, `OpportunityCardSchema`, `PainPointSummarySchema`, `PainPointDetailSchema`, `CompetitorViewSchema`, `MarketGapViewSchema`, `MarketAnalysisViewSchema`, `OpportunityDetailSchema`, `AuditViewSchema`, `ResultsOverviewSchema`, the paged `evidence` envelope, and `ResultsEnvelopeSchema`
    - Accept source URLs only with the scheme `http` or `https`; bound Excerpts by a fixed ceiling of 2000 characters; use the literals `ai_estimate` for scores and intensity and `ai_synthesized` for the Audience_Profile and Persona; carry the score `direction`; define no field that holds markup, an owner identifier, an Anonymous_Credential, a Credential_Hash, checkpoint state, a query plan, prompt text, or cache data
    - _Requirements: 5.6, 18.13, 19.5, 22.6, 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 24.1, 24.2, 24.3, 24.4, 26.4, 26.5_

  - [ ] 1.4 Export the new schemas from the package entry point
    - Add named re-exports of `evidence-enums`, `agent-env`, and `results-view` to `packages/contracts/src/index.ts`
    - Keep the package free of Node built-ins, React, Next.js, Supabase, and provider SDK imports, and add no dependency beyond Zod
    - _Requirements: 1.7, 1.11, 25.1_

  - [ ] 1.5 Write tests for the agent environment schema
    - **Property 14: AgentEnvSchema rejects every invalid variable and names it**
    - One valid fixture with the reference values of Decision D20; for each of the six variables a missing, empty, zero, negative, fractional, exponent-form, and above-safe-integer case; assert every failure names the variable and contains no attempted value
    - Assert `BackendEnvSchema`, `ResearchCoreEnvSchema`, the provider env schema, and `PipelineEnvSchema` accept and reject exactly the same inputs as before
    - The cross-field check on `AGENT_TIME_MARGIN_MS` and `EVIDENCE_EXCERPT_MAX_CHARS` is tested in task 6.10
    - **Validates: Requirements 25.1, 25.2, 25.3**

  - [ ] 1.6 Write contract tests for the enums and the results response schemas
    - Enums: each constant array equals its Zod enum options; an unknown value is rejected
    - Response schemas: accept a valid value for each view; reject extra fields (`ownerId`, `credentialHash`, `checkpoint`, `queryPlan`, `prompt`), a `javascript:`, `data:`, or `file:` URL, an Excerpt over 2000 characters, a score outside 0 to 100, a missing or wrong `ai_estimate` or `ai_synthesized` label, an unknown Audit_Status, and non-object input
    - Assert `ResultsEnvelopeSchema` requires `sessionId`, `sessionStatus`, and `resultsComplete`
    - _Requirements: 23.6, 23.7, 26.4, 26.5, 28.11_

- [ ] 2. Apply tooling and configuration edits
  - [ ] 2.1 Extend the root Vitest configuration
    - Add `supabase/functions/{research-results,pain-points,pain-point-detail,market-analysis,opportunities,opportunity-detail,evidence,opportunity-audit}/**/*.test.ts` to `test.include` in `vitest.config.mjs`, following the `health` precedent
    - Confirm the existing network guard and credential removal in the Vitest setup apply to the new paths
    - _Requirements: 28.13, 30.1_

  - [ ] 2.2 Document the agent variables in `.env.example`
    - Add the six `AgentEnvSchema` variables to the Server_Secrets group with the reference values of Decision D20 and a one-line comment each
    - Use no `NEXT_PUBLIC_` prefix and place no secret value in the file
    - _Requirements: 25.5, 29.2_

- [ ] 3. Checkpoint - Contracts and tooling complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Implement the pure Domain_Layer rules
  - [ ] 4.1 Implement text normalization and the region lookup
    - Create `domain/evidence/text-normalize.ts` with `normalizeWhitespace` (NFC, collapse whitespace runs, trim), `normalizeKey` (NFKC, lower case, punctuation removed, whitespace collapsed, first 200 characters, DD6), and `wordShingles` (word 3-shingles; fewer than 3 words yields an empty set, DD7)
    - Create `domain/evidence/region-country.ts` with `REGION_COUNTRY_CODES` (exact normalized single-country names only) and `countryCodeForRegion`, returning `undefined` for multi-country regions such as Latin America (INT-5, OQ5)
    - Import nothing outside `domain/` and the contracts package; throw nothing for a data-dependent condition
    - _Requirements: 1.1, 1.2, 4.9, 10.3, 12.5, 14.6_

  - [ ] 4.2 Implement the Stage_Allotment function
    - Create `domain/evidence/stage-allotment.ts` with `Allotment`, `AllotmentKey`, `ALLOTMENT_WEIGHTS` (the weights of Decision D3 including the Reserve), and `computeAllotments(limits)` using `floor(limit × weight / weightTotal)` plus largest-remainder distribution with ties broken by table order
    - Keep zero-weight entries at zero and make the per-resource sum equal the limit exactly
    - _Requirements: 4.1, 4.2, 4.3, 4.6_

  - [ ] 4.3 Implement the excerpt and number verifier
    - Create `domain/evidence/excerpt-verifier.ts` with `verifyExcerpt` (match on whitespace-normalized text, map offsets back to the original span, preserve case, support `extracted_content` and `search_snippet` origins, return `excerptHash`) and `verifyFactNumbers` (every numeric token of the statement, including percentages, currency, decimals, and grouped digits, appears in at least one Excerpt)
    - Return typed rejections `EMPTY`, `TOO_LONG`, `NOT_IN_SOURCE`, and `NOT_IN_SNIPPET` that never contain the rejected text
    - _Requirements: 10.3, 10.4, 10.5, 10.6, 10.10_

  - [ ] 4.4 Implement source independence and frequency rules
    - Create `domain/evidence/source-independence.ts` with `SourceEvidenceInput`, `dependentGroups`, and `independentSourceCount`, merging sources with equal content hashes, Excerpt shingle containment of at least 0.8 (`|A ∩ B| / min(|A|, |B|)`), or content that contains another source's canonical URL
    - Create `domain/evidence/frequency.ts` with `observedFrequency` (1 isolated, 2 to 3 recurring, 4 or more widespread) and `validationStatus` (validated from 2)
    - _Requirements: 13.2, 13.3, 13.4, 14.5, 14.6, 14.7_

  - [ ] 4.5 Implement claim and opportunity status derivation
    - Create `domain/evidence/claim-status.ts` with `ClaimSupport`, `deriveClaimStatus` (ordered rules: incomplete verification, contradicted, verified, partially_supported, inaccessible-only needs_review, unsupported), and `deriveOpportunityStatus` (ordered rules of Requirement 20.8)
    - Count verified support with `independentSourceCount` so two copies of one article count once; never return `verified` for a non-`fact`, a snippet-only, or an `inaccessible` or `unchecked` support set
    - _Requirements: 15.8, 20.7, 20.8, 20.11_

  - [ ] 4.6 Implement the confidence derivations
    - Create `domain/evidence/confidence.ts` with `painPointConfidence` (low when contradicted or fewer than 2 independent sources, high at 3 or more independent sources across two or more Source_Types with no contradiction, else medium) and `auditConfidence` (the lower of the Pain_Point level and the level mapped from the Audit_Status)
    - _Requirements: 19.1, 19.2, 19.3, 19.4_

  - [ ] 4.7 Implement the score rules
    - Create `domain/evidence/scores.ts` with `SCORE_DIMENSIONS` direction map (`competition` is `higher_is_worse`, the other seven `higher_is_better`), `frequencyScore` (20, 55, or 85 by Observed_Frequency, adjusted by independent count, clamped to 0 to 100), `competitionScore` (maximum over coverages: full 90, partial 55, none 15; `null` for an empty list), and `commercialScoresAllowed`
    - Document the constants as heuristics in a module comment
    - _Requirements: 18.9, 18.10, 18.11, 18.13_

  - [ ] 4.8 Implement the Persona validator
    - Create `domain/evidence/persona.ts` with `validatePersona` returning `{ ok: true, persona }` for a strict Persona (label, summary, goals, frustrations, workarounds, `ai_synthesized` label) and `{ ok: false, reason }` with `SCHEMA`, `QUOTED_SPAN` (a quoted span of four or more words, including nested quotations), `EMBEDDED_URL`, or `MARKUP`
    - _Requirements: 18.5, 18.6, 18.7_

  - [ ] 4.9 Write tests for allotments
    - **Property 2: Allotments never exceed the Scope_Limits and reproduce the reference table**
    - Fixed limit list: the reference values (40, 24, 20, 16) and at least three other valid combinations, including limits smaller than the number of stages; assert the per-resource sum plus Reserve equals the limit, zero-weight entries stay zero, and the reference result equals the table of Decision D3
    - **Validates: Requirements 4.1, 4.2, 4.3**

  - [ ] 4.10 Write tests for excerpt and number verification
    - **Property 3: Excerpt and number verification accepts only verbatim, bounded text**
    - Fixed table: exact span, different whitespace, different case, absent from content, present only in an unrelated source, empty after normalization, over the maximum, snippet-origin span present and absent; assert the original span is returned and no rejection reason contains rejected text
    - Fixed fact statements for `verifyFactNumbers`: integer, decimal, percentage, currency, grouped digits, no numbers
    - **Validates: Requirements 10.3, 10.4, 10.5, 10.6, 10.10**

  - [ ] 4.11 Write tests for source independence
    - **Property 4: Source independence merges duplicates and copies and keeps distinct sources apart**
    - Fixed source sets: equal content hashes, shingle containment at 0.79 and 0.80, content citing another source's canonical URL, unrelated sources, a single source; assert the count equals the number of groups, merges exactly the sources matching one of the three rules, and never exceeds the number of Evidence_Records
    - **Validates: Requirements 14.5, 14.6, 14.7**

  - [ ] 4.12 Write tests for derived levels
    - **Property 5: Derived levels follow the fixed tables**
    - Counts 0 to 6 for `observedFrequency` and `validationStatus`; a fixed table of `(independentCount, sourceTypeCount, hasContradictedClaim)` for `painPointConfidence`; every Pain_Point level paired with every Audit_Status for `auditConfidence`
    - **Validates: Requirements 13.3, 13.4, 19.1, 19.2, 19.4**

  - [ ] 4.13 Write tests for claim status derivation
    - **Property 6: Claim status derivation follows the ordered rules and never verifies without accessible support**
    - Fixed `ClaimSupport` table covering each of the five Audit_Statuses, each ordering conflict (contradicted with verified inputs, verified with inaccessible), each Claim_Type, and each Source_Accessibility; assert `verified` never results from inaccessible or unchecked sources, snippet-only support, or a non-`fact`
    - **Validates: Requirements 15.8, 20.7, 20.11**

  - [ ] 4.14 Write tests for opportunity status derivation
    - **Property 7: Opportunity status derivation follows the ordered rules**
    - Fixed `(claimType, status)` lists exercising each rule and each rule order conflict of Requirement 20.8
    - **Validates: Requirements 20.8**

  - [ ] 4.15 Write tests for score rules
    - **Property 8: Score rules keep estimates labeled and null without evidence**
    - Fixed `(dimension, evidence)` cases: integer 0 to 100 or null, commercial dimensions null without commercial support, `frequency` depends only on frequency and count, `competition` depends only on coverages and rises with stronger coverage, direction map, and the `ai_estimate` label in the response mapping
    - **Validates: Requirements 18.9, 18.10, 18.11, 18.13**

  - [ ] 4.16 Write tests for the Persona validator
    - **Property 9: The Persona validator rejects quotations, URLs, and markup**
    - Fixed fixtures: valid, a three-word quotation, a four-word quotation, a nested quotation, a URL in a text field, an HTML tag, a missing label, an extra field
    - **Validates: Requirements 18.5, 18.6, 18.7**

  - [ ]* 4.17 Write unit tests for normalization and the region lookup
    - `normalizeWhitespace`, `normalizeKey` (case, punctuation, Unicode forms, 200-character cut), `wordShingles` (fewer than 3 words), and `countryCodeForRegion` (single country, multi-country region, unknown name, case and spacing variants)
    - _Requirements: 4.9, 12.5, 14.6_

- [ ] 5. Checkpoint - Domain rules complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 6. Implement Ports, settings, checkpoints, shared runtime, doubles, and contract suites
  - [ ] 6.1 Define the persistence and read Ports
    - Create under `application/ports/`: `evidence-store.ts`, `findings-store.ts`, `checkpoint-store.ts`, `agent-run-recorder.ts`, and `results-reader.ts` with the signatures of the design, including `AuditBatch`, `FindingsSnapshot`, `TraceBundle`, and the row types
    - Define the Zod-validated unit types (`AudienceUnit`, `PainPointUnit`, `ValidationUnit`, `CompetitorUnit`, `MarketContextUnit`, `MarketGapUnit`, `OpportunityUnit`, `ScoresUnit`, `OpportunityAuditUnit`) next to the handler that creates each; if importing them from a handler module into a Port would create a cycle, define them in the Port module and record the placement in the task notes
    - Take `sessionId` as the first argument of every method; accept no session identifier for a link and no database client type; use only domain types, contracts types, and Spec 02 types
    - _Requirements: 1.2, 1.4, 7.8, 21.1, 24.5, 30.6_

  - [ ] 6.2 Implement the agent settings
    - Create `application/agents/agent-settings.ts` with `AgentSettings` and `toAgentSettings(env, providerConfig, pipelineSettings)` deriving the six agent values, stage max attempts, worker budget, provider timeouts, and `LLM_MAX_INPUT_CHARS`
    - Fail naming both variables when `AGENT_TIME_MARGIN_MS` is not below `PIPELINE_WORKER_BUDGET_MS`, and naming `EVIDENCE_EXCERPT_MAX_CHARS` when it exceeds the 2000-character contract ceiling; hold no fallback value of a Scope_Limit
    - _Requirements: 25.4, 25.6, 3.6_

  - [ ] 6.3 Implement the checkpoint schemas and error types
    - Create `application/agents/shared/checkpoint-schemas.ts` with `StageCheckpointSchema` as a discriminated union on `stage` (base `version`, `sequence`, `used`, `doneKeys`, `attemptsSeen`, and the cursor of each stage) and its inferred `StageCheckpoint` type
    - Define `CheckpointCorruptError`, `PersistenceError`, and `InvariantViolationError`, none retryable and none carrying row content, SQL text, or connection details
    - _Requirements: 21.6, 26.3, 3.8_

  - [ ] 6.4 Implement the shared agent runtime
    - Create under `application/agents/shared/`: `agent-runtime.ts` (deadline guard using `AGENT_TIME_MARGIN_MS`, allotment tracker stored in the checkpoint `used` field, checkpoint load and save helpers, last-attempt truncation rule, discard counting), `source-handles.ts` (`buildHandleMap` assigning `S01`, `S02`, ... by ascending canonical URL, `resolveHandle`), and `research-limitations.ts` (limitation codes and counts)
    - Add a shared `noUrl` refinement for Output_Schemas that rejects any string value matching a URL scheme pattern
    - Let the abort signal propagate and start no operation after it fires
    - _Requirements: 3.5, 3.6, 3.7, 3.8, 3.9, 4.4, 4.5, 9.3, 9.5, 10.1, 10.8, 21.8_

  - [ ] 6.5 Implement the search plan
    - Create `application/agents/shared/search-plan.ts` with the per-stage plan data of Decision D4, `executePlan` (language round-robin, region in the query text, `basic` depth except the bounded `advanced` share in `market_research`, `maxResults = min(planned, remaining source allotment)`, skip when zero, `Country_Code` from `countryCodeForRegion`), and plan truncation that keeps one entry of each distinct source type and never drops `web` before a second entry of the same targeted type
    - Count every call, targeted or `web`, toward the query allotment through the Stage_Services
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 4.4, 4.7, 4.8, 4.9, 4.10, 5.1, 5.2_

  - [ ] 6.6 Implement the In_Memory_Doubles
    - Create under `testing/`: `in-memory-evidence-store.ts`, `in-memory-findings-store.ts`, `in-memory-checkpoint-store.ts`, `in-memory-agent-run-recorder.ts`, and `in-memory-results-reader.ts` (including `traceBundle`)
    - Enforce the seven shared rules of the design: cross-session link rejection with `CROSS_SESSION_LINK` and no state change, session match with parent, evidence unique per `(source, excerptHash)` and claims unique per `(session, dedupeKey)` with type and status unchanged on re-persist, `verified` only with a `supports` link to `extracted_content` evidence on an `accessible` source evaluated at the end of each public operation, `verified` only for `fact`, monotonic checkpoint sequence that never reopens a completed checkpoint, and cascade on session removal
    - Add failure injection to every operation; export nothing from `testing/` through `mod.ts`
    - _Requirements: 7.4, 7.5, 7.6, 8.1, 14.2, 21.2, 21.4, 27.8_

  - [ ] 6.7 Implement the Port_Contract_Suites
    - Create under `testing/contracts/`: `evidence-store.contract.ts`, `findings-store.contract.ts`, `checkpoint-store.contract.ts`, `agent-run-recorder.contract.ts`, and `results-reader.contract.ts`, each exporting `run...ContractSuite(createImplementation)` and using only Port methods
    - Cover each Port method with a twice-persisted unit (one set of rows, same identifiers), a cross-session reference (rejected, no state change), a lower-sequence checkpoint (ignored), a completed checkpoint (not reopened), the seven shared rules, and Trace_Bundle references staying inside one session
    - _Requirements: 14.2, 14.9, 15.3, 21.2, 21.3, 21.4, 21.11, 24.5, 27.8_

  - [ ] 6.8 Run each suite against its In_Memory_Double
    - **Property 11: Persistence is idempotent, session-scoped, and equal across implementations** (in-memory half; the Supabase half runs in task 15.4)
    - Add test files that invoke every suite from task 6.7 against the matching double
    - **Validates: Requirements 14.2, 14.9, 15.3, 21.2, 21.3, 21.4, 21.11, 27.8**

  - [ ] 6.9 Implement the agent fixtures
    - Create `testing/agent-fixtures.ts` with realistic Pool_Source sets, Search_Results, Extracted_Content, Indicator_Observations, scripted valid and invalid LLM responses for each analysis kind, and adversarial content (instruction-like text, a forged Source_Handle, a forged boundary marker)
    - Keep fixtures small, deterministic, and free of live Internet content
    - _Requirements: 28.2, 28.12_

  - [ ] 6.10 Write tests for settings, checkpoints, and shared runtime
    - **Property 14: AgentEnvSchema rejects every invalid variable and names it** (cross-field half; the env half runs in task 1.5)
    - `toAgentSettings`: a margin equal to or above the worker budget fails naming both variables; an Excerpt maximum above 2000 fails naming it; a valid combination succeeds
    - `StageCheckpointSchema`: every stage variant accepted; unknown stage, extra field, negative counters, and more than 200 `doneKeys` rejected; a corrupt stored state surfaces as `CheckpointCorruptError` with no state content
    - Runtime: deadline guard boundary (one millisecond before and after), last-attempt truncation, handle map ordering and stability across runs, an unknown handle discarded and counted, `noUrl` rejection, and plan truncation rules including `web` retention
    - **Validates: Requirements 25.4, 3.6, 3.7, 3.8, 4.7, 4.8, 9.5, 10.1, 26.3**

- [ ] 7. Implement the evidence relationship integrity property test
  - [ ] 7.1 Verify the property-testing prerequisites
    - Confirm the root `package.json` declares `fast-check` as a pinned development dependency (added by Spec 04) and that `scripts/check-secrets.test.ts` allows `fast-check` as a root development dependency and still rejects every other property-based testing package and every non-root declaration (Decision D14, Open Question OQ1)
    - Run `pnpm test scripts/check-secrets.test.ts` and confirm it passes with `fast-check` present
    - If either prerequisite is missing, stop task 7 and report which one; do not add the dependency, do not edit `scripts/check-secrets.ts` or its test, and do not edit another spec's files in this spec
    - _Requirements: 1.7, 27.1_

  - [ ] 7.2 Implement the property arbitraries
    - Create `testing/arbitraries/evidence-operations.arbitrary.ts` generating operation sequences over a small identifier pool (two sessions, four sources, six claims) so that sequences collide often
    - Cover the operations: persist a Pool_Source in either session, persist an Evidence_Record, persist a Claim, link an Evidence_Record to a Claim (including cross-session pairs), link a Claim to a Pain_Point, set a Source_Accessibility, set a Claim Audit_Status, remove a link, and apply each Cache_Invalidation_Mode (`key`, `category`, `expired`, `session_analyses`) against the Spec 04 in-memory cache double
    - _Requirements: 27.2_

  - [ ] 7.3 Write the evidence integrity property test
    - **Property 1: Evidence relationships stay intact under every generated operation sequence**
    - Create `testing/evidence-integrity.property.test.ts` (the only `fast-check` test file of this spec) running at least 100 sequences, with `verbose` reporting and the seed printed on failure
    - After every operation assert: every persisted link resolves to parents inside one Research_Session and a cross-session link is rejected with no state change; the sets of Pool_Source and Evidence_Record identifiers are unchanged by each Cache_Invalidation_Mode; no `verified` Claim lacks a `supports` link to `extracted_content` evidence on an `accessible` source and a violating operation is rejected with no state change; the reference set of every Opportunity's Trace_Bundle is a subset of the persisted source, evidence, claim, and pain point identifiers of the same session
    - **Validates: Requirements 7.4, 8.1, 8.2, 14.4, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.7**

- [ ] 8. Implement the Pain Hunter
  - [ ] 8.1 Define the Pain Hunter prompts and Output_Schemas
    - Create `application/agents/pain-hunter/prompts.ts` with the constant System_Instructions and Prompt_Versions `pain-hunter.audience@1`, `pain-hunter.discovery@1`, and `pain-hunter.validation@1`, built from no retrieved content, user input, or configuration value
    - Create `application/agents/pain-hunter/schemas.ts` with strict, bounded Output_Schemas using the shared `noUrl` refinement: audience (summary, segments, communities, vocabulary, `queryPlan`, `marketPhrases`, no quotation field), discovery (pain points with evidence of `{ handle, excerpt, origin, class }` and claims with `assertsPattern`), and validation (intensity, new evidence and claims); each carries `schemaVersion` and `insufficientEvidence`
    - _Requirements: 9.1, 9.2, 9.4, 9.8, 9.9, 10.2, 11.3, 12.8, 13.5_

  - [ ] 8.2 Implement the audience research handler
    - Create `application/agents/pain-hunter/audience-research.ts`: run the plan (2 `community`, 2 `web`), analyze the configuration and snippets with `pain-hunter.audience@1` passed only as Untrusted_Content parts, validate each query (1 to 400 characters, one research language, no control character, searchable Source_Type), persist one Audience_Profile through `persistAudienceProfile` with the checkpoint, and record `no_sources_found` and a `builtWithoutEvidence` profile when no source is accepted
    - Record the model and Prompt_Version through the `AgentRunRecorder`; leave one row on repeated execution
    - _Requirements: 3.4, 5.1, 5.4, 9.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 21.7_

  - [ ] 8.3 Implement the pain discovery handler
    - Create `application/agents/pain-hunter/pain-discovery.ts`: execute the profile's query plan within the allotment including at least one `web` and one targeted search, extract the most relevant Pool_Sources within the extraction allotment, batch analyses within `LLM_MAX_INPUT_CHARS`, resolve handles, verify Excerpts and `fact` numbers, merge by `dedupe_key`, enforce `PAIN_POINTS_MAX`, and discard a Pain_Point without a verified Evidence_Record
    - Persist each Pain_Point with its Evidence_Records, Claims (`fact` for a direct statement, `interpretation` for a pattern, `min_independent_sources` 2 for recurrence, 1 otherwise), and links as one atomic `persistPainPointUnit` call with its checkpoint; record `items_discarded`, `insufficient_evidence`, `allotment_exhausted`, and `single_source_type` as the design specifies
    - Add no consequence or workaround that no Excerpt supports and no testimonial that is not a verbatim Excerpt
    - _Requirements: 5.1, 5.4, 5.5, 10.1, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11, 15.4_

  - [ ] 8.4 Implement the pain validation handler
    - Create `application/agents/pain-hunter/pain-validation.ts`: for each `candidate` Pain_Point in stable order, search Source_Types different from its existing evidence while any remain, extract within the allotment, analyze with `pain-hunter.validation@1`, and persist through `persistValidationUnit`
    - Compute the Independent_Source_Count, Observed_Frequency, Validation_Status, and Confidence_Level with the Domain_Layer functions; take only `estimated_intensity` from the model; never delete a Pain_Point; record `no_validated_pain_points` when none is validated; set no Claim to class `commercial` from a complaint
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 14.3_

  - [ ] 8.5 Write Pain Hunter handler tests
    - Over the scripted provider doubles and the in-memory stores, for each of the three analysis kinds: valid response, invalid JSON, missing field, wrong type, unsupported claim, missing evidence reference, fabricated handle, fabricated URL, non-verbatim Excerpt, number absent from the Excerpts, duplicate findings, empty response, provider failure, and a Prompt_Version change that bypasses the cached analysis
    - Assert at least two distinct Source_Types combined, one `web` search in discovery, evidence references preserved, no invented testimonial (every user statement equals a stored Excerpt), observations kept apart from assumptions, a weak Pain_Point kept visible with low confidence, one Audience_Profile after repeated execution, and zero `BudgetExceededError`
    - _Requirements: 5.1, 11.6, 12.10, 13.7, 28.2, 28.3_

- [ ] 9. Implement the Market Hunter
  - [ ] 9.1 Define the Market Hunter prompts and Output_Schemas
    - Create `application/agents/market-hunter/prompts.ts` (`market-hunter.competitors@1`, `market-hunter.gaps@1`) and `schemas.ts` with strict bounded schemas: competitors (name, type, features, business model, limitations, pricing text, coverage, per-statement evidence refs) and gaps (at most one per Pain_Point with title, description, claim refs); both use `noUrl`
    - _Requirements: 9.1, 9.2, 9.4, 9.8, 9.9, 16.4, 17.2_

  - [ ] 9.2 Implement the market research handler
    - Create `application/agents/market-hunter/market-research.ts`: for each `validated` Pain_Point build queries from the title and `marketPhrases` (no extra analysis, DD10), run `reviews` and `web` searches with at most one third of the stage queries at `advanced`, extract within the allotment, and analyze with `market-hunter.competitors@1`
    - Verify Excerpts and numbers; set `pricing_status = documented` only with a verified `commercial` Excerpt, otherwise `unavailable` and null pricing; take `website_url` only from a Pool_Source tied to the competitor; persist each Competitor once per `name_key` with `competitor_pain_points` coverage and its statements as Claims; enforce `COMPETITORS_PER_PAIN_POINT_MAX`; persist one Competitor_Analysis per Pain_Point
    - Request `NY.GDP.PCAP.CD`, `IT.NET.USER.ZS`, and `SL.EMP.SELF.ZS` for the mapped countries (at most 4 observations, one Reserve query unit per call, DD13), persist the Market_Context and one `contextual` `fact` Claim per non-null observation, report null as unavailable, and record `no_economic_context` when the region maps to no country
    - _Requirements: 4.12, 5.2, 5.4, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9, 16.10, 16.11, 16.12_

  - [ ] 9.3 Implement the market gap analysis handler
    - Create `application/agents/market-hunter/market-gap-analysis.ts`: reuse pool Sources before searching, skip a Pain_Point whose Competitor has `coverage` `full` and no documented limitation (record `no_gap_found`), analyze with `market-hunter.gaps@1`, persist at most one Market_Gap per Pain_Point and `dedupe_key` linked to a Claim of type `interpretation`, and record `commercial_viability_unproven` for a gap with no commercial evidence
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6_

  - [ ] 9.4 Write Market Hunter handler tests
    - For both analysis kinds: the matrix of valid, malformed, fabricated-reference, non-verbatim, duplicate, empty, provider-failure, and Prompt_Version cases
    - Assert at least two distinct Source_Types combined, Competitors associated with the right Pain_Points, source references preserved, documented pricing kept apart from `unavailable` (null, never zero), one Competitor_Analysis per Pain_Point, null indicator values reported as unavailable, no `no_gap_found` bypass, and no gap labeled a fact
    - _Requirements: 16.5, 16.10, 17.3, 17.4, 28.2, 28.4_

- [ ] 10. Implement the Opportunity Architect
  - [ ] 10.1 Define the Opportunity Architect prompts and Output_Schemas
    - Create `application/agents/opportunity-architect/prompts.ts` (`opportunity-architect.generation@1`, `opportunity-architect.evaluation@1`) and `schemas.ts` with strict bounded schemas: generation (all Requirement 18.3 fields, `reliesOn` handles, `hypotheses`, and a Persona with the `ai_synthesized` label) and evaluation (a value and rationale per Score_Dimension); both use `noUrl`
    - _Requirements: 9.1, 9.2, 9.4, 9.8, 9.9, 18.3, 18.5_

  - [ ] 10.2 Implement the opportunity generation handler
    - Create `application/agents/opportunity-architect/opportunity-generation.ts`: read only `loadFindings` (no search, no extraction), generate for each `validated` Pain_Point with handle-labeled Untrusted_Content parts, enforce `OPPORTUNITIES_PER_PAIN_POINT_MAX`, discard an item with an unknown handle, persist hypotheses and estimates only as `hypothesis` or `estimate` Claims, run `validatePersona` (null Persona and `persona_rejected` on rejection), and persist each Opportunity by `dedupe_key` through `persistOpportunityUnit` with links to gaps, competitors, and claims
    - Record `no_validated_pain_points` and complete when no Pain_Point is validated
    - _Requirements: 15.7, 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.14_

  - [ ] 10.3 Implement the opportunity evaluation handler
    - Create `application/agents/opportunity-architect/opportunity-evaluation.ts`: analyze all Opportunities in size-bounded batches, override `frequency` with `frequencyScore` and `competition` with `competitionScore`, null `existing_spending` and `willingness_to_pay` without commercial support, null any rationale that cites a Claim outside the Opportunity, store no aggregate score, and persist through `persistScoresUnit` with the checkpoint
    - _Requirements: 18.8, 18.9, 18.10, 18.11, 18.12, 18.13_

  - [ ] 10.4 Write Opportunity Architect handler tests
    - For both analysis kinds: the malformed, fabricated-handle, duplicate, empty, provider-failure, and Prompt_Version matrix
    - Assert generation reads only persisted findings, relationships to Pain_Points, gaps, competitors, and Claims preserved, facts kept apart from hypotheses, a Persona with a four-word quotation rejected, scores null when commercial evidence is absent, no aggregate score stored, and a stage with no validated Pain_Point completing with `no_validated_pain_points`
    - _Requirements: 18.1, 18.6, 18.11, 18.13, 18.14, 28.2, 28.5_

- [ ] 11. Implement the Evidence Auditor
  - [ ] 11.1 Define the Evidence Auditor prompt and Output_Schema
    - Create `application/agents/evidence-auditor/prompts.ts` (`evidence-auditor.judgment@1`) and `schemas.ts` with a strict bounded schema judging `(claim, excerpt)` pairs as `entails`, `partial`, `none`, or `contradicts`, using `noUrl`; the schema carries no Audit_Status and no confidence field
    - _Requirements: 9.1, 9.2, 9.4, 9.8, 19.3, 20.6_

  - [ ] 11.2 Implement the claim audit phase
    - Create `application/agents/evidence-auditor/evidence-audit.ts` (claims phase): load Claims in ascending `dedupe_key` order after the checkpoint cursor, confirm each cited source is in the pool, accept stored content only when its `content_hash` matches a SHA-256 of the content (INT-3) and otherwise re-extract within the allotment, record `accessible`, `inaccessible` (on `CONTENT_BLOCKED`), or leave `unchecked` (other Provider_Error), re-verify every stored Excerpt, record Duplicate_Sources and Dependent_Source_Groups, and judge pairs in batches that fit `LLM_MAX_INPUT_CHARS`
    - Record a `contradicts` link only for a contradicting Excerpt that verifies; derive each Claim status with `deriveClaimStatus`; persist each batch with `applyAuditBatch` and its checkpoint; set unjudged Claims to `needs_review` and record `audit_incomplete` when the analysis allotment ends
    - _Requirements: 14.5, 15.6, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.10, 20.11, 20.14_

  - [ ] 11.3 Implement the opportunity audit phase
    - Extend `evidence-audit.ts` (opportunities phase): derive each Opportunity status with `deriveOpportunityStatus`, run the consistency checks (Pain_Point validated, gaps and competitors on the same Pain_Point, commercial score rule, hypotheses marked as assumptions) recording a finding code per violation, recompute every Pain_Point and Opportunity_Audit confidence with the Domain_Layer functions, and persist one Opportunity_Audit per Opportunity (updated on repeated execution) with a fixed-wording summary of at most 1000 characters stating the audit is automated and not a guarantee
    - Resolve `completed` only after every Claim and every Opportunity has a status and an audit
    - _Requirements: 19.2, 19.3, 20.8, 20.9, 20.12, 20.13, 20.14_

  - [ ] 11.4 Write Evidence Auditor handler tests
    - Assert unsupported Claims identified, a contradicting verified Excerpt yielding `contradicted`, the five Audit_Statuses distinguished over a table of cases, an inaccessible or unchecked source never yielding `verified`, a snippet-only Claim stopping at `partially_supported`, `content_hash` mismatch forcing re-extraction, audit resumption from the checkpoint cursor, `audit_incomplete` when the allotment ends, and confidence taken only from the Domain_Layer functions
    - Cover the malformed, empty, provider-failure, and Prompt_Version matrix for the judgment analysis
    - _Requirements: 20.2, 20.3, 20.7, 20.10, 20.11, 28.2, 28.6_

- [ ] 12. Register the handlers and test the pipeline end to end
  - [ ] 12.1 Implement the handler composition and `mod.ts` exports
    - Create `application/agents/agent-handlers.ts` with `AgentHandlerDeps` and `makeAgentHandlers(deps)` returning exactly the eight handlers with the stage-to-agent mapping of Decision D2, each declaring its `stage` and Agent_Type, with all Ports received through the factory argument and no environment or credential access
    - Confirm the Spec 04 `makeHandlerRegistry` accepts the set and rejects a missing or duplicated stage; export the new Ports, schemas, factories, and types from `mod.ts` and nothing from `testing/`; keep the Spec 04 test Stage_Handlers in `testing/` only
    - _Requirements: 1.3, 1.4, 1.9, 3.1, 3.2, 3.3, 3.11, 26.1_

  - [ ] 12.2 Write Output_Schema and handler discard tests
    - **Property 10: Output_Schemas reject unknown fields, URLs, and out-of-bound values**
    - For each Output_Schema (one per analysis kind), a fixed table: valid, unknown field, URL-bearing string, string over its bound, array over its bound, wrong type, missing field; assert only the valid fixture is accepted
    - Handler assertions: a schema-invalid response lets `INVALID_OUTPUT` propagate and persists nothing; a valid response with an unresolvable handle persists the remaining items and records `items_discarded` with the count
    - **Validates: Requirements 3.10, 9.4, 10.1, 10.2, 10.8, 10.9**

  - [ ] 12.3 Write resume and failure tests
    - **Property 12: A resumed stage repeats no completed operation and never completes a failed stage**
    - For each of the eight stages, interrupt after a search, an extraction, an analysis batch, and the last unit; resume from the stored checkpoint and assert no completed operation is repeated, the final rows equal an uninterrupted run, and `completed` resolves only after every required output is persisted
    - Inject a provider failure at each of the eight stages and assert the session is `failed` and never `completed`
    - **Validates: Requirements 3.4, 3.5, 3.7, 3.8, 21.10, 28.8**

  - [ ] 12.4 Write the end-to-end pipeline test
    - Run a Research_Session through all eight stages with the eight handlers registered in the Spec 04 `HandlerRegistry` over the in-memory doubles; assert stage order, the rows each stage persisted, zero `BudgetExceededError`, source diversity of at least two types for Pain Hunter and Market Hunter, and the final status `completed`
    - _Requirements: 3.1, 4.11, 5.1, 5.2, 28.7_

  - [ ] 12.5 Write duplicate delivery and empty-result tests
    - Duplicate delivery of each stage creates no duplicate Pain_Point, Claim, Evidence_Record, Competitor, Market_Gap, Opportunity, or Opportunity_Audit; a store double that throws after N calls leaves earlier units intact with a checkpoint matching them; an abort mid-stage leaves no partial unit; a session with no validated Pain_Point completes the later stages with the matching limitation
    - _Requirements: 3.9, 21.9, 21.10, 21.11, 28.8_

  - [ ] 12.6 Write the prompt injection test
    - Feed the adversarial fixture (instruction-like text, a forged Source_Handle, a forged boundary marker, an instruction to change an Audit_Status and cite an unknown URL) through every stage that handles retrieved text; assert no Audit_Status changes, no unknown URL enters storage, the output format does not change, and every analysis call's System_Instruction equals its Prompt_Version constant
    - _Requirements: 9.2, 9.7, 26.2, 28.12_

- [ ] 13. Checkpoint - Domain rules, Ports, and agents complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 14. Write the migrations
  - [ ] 14.1 Write the traceability schema migration
    - First read the implemented Spec 04 migrations and confirm `20250120000000` sorts after them; adjust the three timestamps of this task group if it does not
    - Create `supabase/migrations/20250120000000_evidence_opportunities_schema.sql`: `UNIQUE (id, research_session_id)` on `sources`, `evidence_records`, `claims`, `pain_points`, `competitors`, `market_gaps`, `market_analyses`, and `business_opportunities`; the new columns, CHECK constraints, and unique keys of Requirement 6 on existing tables, each added nullable, backfilled from the parent row, then set NOT NULL; the composite foreign keys that replace the single-column keys of `evidence_records`, `pain_point_evidence`, and `opportunity_claims`; the partial unique indexes on `market_analyses`; and the new tables `claim_evidence`, `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, `opportunity_competitors`, `audience_profiles`, `research_limitations`, and `stage_checkpoints`
    - Apply INT-1 for `pain_point_id` (backfill when exactly one pain point can be inferred, delete nothing, fail loudly on an unresolvable null); enable Row Level Security with no policy on every new table, revoke privileges from `anon` and `authenticated`, add `set_updated_at` triggers, and index every new foreign key and `research_session_id`; define no foreign key from a cache table
    - Edit no earlier migration; add the `data-safety` marker only above a statement the Migration_Safety_Check classifies as data-losing
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.12, 6.13, 6.15, 7.1, 7.2, 7.3, 7.5_

  - [ ] 14.2 Write the invariants migration
    - Create `supabase/migrations/20250120000100_evidence_opportunities_invariants.sql`: `assert_claim_support` (returns when the claim row is gone or not `verified`, raises `23514` with no row content otherwise), four `DEFERRABLE INITIALLY DEFERRED` constraint triggers (claims, `claim_evidence`, `evidence_records.excerpt_origin`, `sources.accessibility_status`), and `BEFORE INSERT OR UPDATE` status-write guards on `claims.audit_status`, `sources.accessibility_status`, and `opportunity_audits` that raise `42501` unless `ph.status_write` is `on`
    - Use a fixed empty `search_path` and schema-qualify every object
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

  - [ ] 14.3 Write the persistence and read functions migration
    - Create `supabase/migrations/20250120000200_evidence_opportunities_functions.sql` with the write functions `persist_audience_profile`, `persist_pain_point_unit`, `persist_validation_unit`, `persist_competitor_unit`, `persist_market_context`, `persist_market_gap_unit`, `persist_opportunity_unit`, `persist_scores_unit`, `apply_audit_batch`, `persist_opportunity_audit`, `record_source_accessibility`, `record_research_limitations`, `save_stage_checkpoint`, `complete_stage_checkpoint`, and `record_agent_run_details`, and the nine `STABLE` `read_*` functions
    - Parse payloads with static `jsonb_to_recordset` statements and no dynamic SQL; resolve payload ids with `research_session_id = p_session_id` and raise `P0002` when missing; make every unit idempotent through the unique keys (a conflict never changes `claim_type` or `audit_status`); make the checkpoint write monotonic by `sequence` and never reopen a completed row; set `ph.status_write` transaction-locally in the status-changing functions
    - Add `SECURITY INVOKER`, an empty `search_path`, `REVOKE ALL` from `PUBLIC`, `anon`, and `authenticated`, and `GRANT EXECUTE` to `service_role` on every function
    - _Requirements: 6.12, 7.8, 8.4, 8.5, 21.3, 21.4, 21.5, 21.7_

  - [ ] 14.4 Verify migration safety and drift checks
    - Run `pnpm check:migrations` and the schema drift check against the three new migrations and fix any violation; extend `scripts/` tests only if a new rule is needed
    - _Requirements: 6.14, 30.5_

- [ ] 15. Implement the Supabase implementations and database tests
  - [ ] 15.1 Implement the evidence, checkpoint, and run recorder stores
    - Create `infra/supabase-evidence-store.ts`, `infra/supabase-checkpoint-store.ts`, and `infra/supabase-agent-run-recorder.ts` calling the database functions through `rpc` with parameters only, validating every result with Zod, and raising `PersistenceError` or `InvariantViolationError` (constraint code `23514`) that exclude connection strings, keys, SQL text, and row contents
    - Make `recordRun` update only the single `running` row and report `false` when none exists; make `load` raise `CheckpointCorruptError` for an invalid stored state
    - _Requirements: 1.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 26.3_

  - [ ] 15.2 Implement the findings store
    - Create `infra/supabase-findings-store.ts` with one function call per logical unit (each with its checkpoint), `recordLimitations`, and `loadFindings`; derive every link's session from the parent row and accept no session identifier from an Agent_Output
    - _Requirements: 7.8, 21.2, 21.3, 21.4, 21.5, 21.6, 21.8_

  - [ ] 15.3 Implement the results reader
    - Create `infra/supabase-results-reader.ts` calling only the `STABLE` `read_*` functions and returning raw rows for the read use case, including `traceBundle`
    - _Requirements: 21.2, 22.4, 24.5, 26.7, 30.6_

  - [ ] 15.4 Run the Port_Contract_Suites against the Supabase implementations
    - **Property 11: Persistence is idempotent, session-scoped, and equal across implementations** (Supabase half; the in-memory half runs in task 6.8)
    - In `supabase/tests/db/evidence-opportunities-store-contracts.test.ts`, run all five suites from task 6.7 against a provisioned test database, so the property test of task 7 models the database faithfully
    - **Validates: Requirements 14.2, 14.9, 15.3, 21.2, 21.3, 21.4, 21.11, 27.8**

  - [ ] 15.5 Write database tests for constraints and the migration
    - In `evidence-opportunities-constraints.test.ts`: every new constraint and unique key, the migration applied to a database that already holds a session with sources and evidence, and the INT-1 failure path for an unresolvable null `pain_point_id`
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 28.9_

  - [ ] 15.6 Write cross-session and cascade database tests
    - In `evidence-opportunities-cross-session.test.ts`: per link table, one cross-session insert rejected and one same-session insert accepted; a row whose session differs from its parent's rejected; a session delete that cascades every dependent row without a constraint error
    - _Requirements: 7.4, 7.5, 7.6, 7.7, 28.9_

  - [ ] 15.7 Write invariant and status-write guard database tests
    - In `evidence-opportunities-invariants.test.ts`: each rejection of the `verified` invariant (no support, snippet-only support, inaccessible source, deleted link, changed stance, source flipped to `inaccessible`) and the accepted sequence in one transaction; direct updates to `audit_status`, `accessibility_status`, and `opportunity_audits` rejected without the function; a failed `apply_audit_batch` rolling back its checkpoint
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.7, 28.9_

  - [ ] 15.8 Write privilege and Row Level Security database tests
    - In `evidence-opportunities-privileges.test.ts`: `anon` and `authenticated` cannot select from any new table or execute any new function; `service_role` can execute them; Row Level Security is enabled with no policy on every new table; every `read_*` function is `STABLE` and changes no row
    - _Requirements: 6.12, 26.8, 26.7, 28.9_

  - [ ] 15.9 Write the cache survival database test
    - In `evidence-opportunities-cache-survival.test.ts`: after each Cache_Invalidation_Mode (`key`, `category`, `expired`, `session_analyses`) every Pool_Source and Evidence_Record still exists
    - _Requirements: 14.4, 28.9_

- [ ] 16. Checkpoint - Migrations, Supabase implementations, and database tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 17. Implement the read use case and the eight routes
  - [ ] 17.1 Implement the read use case and results composition
    - Create `application/use-cases/read-results.ts` (`makeReadResults`: authorize through the Spec 02 owner-scoped session lookup, then read through `ResultsReader`, then map rows to views, computing Independent_Source_Count, Observed_Frequency, and Confidence_Level with the Domain_Layer functions, validating against the response schemas, and returning `resultsComplete` true only for a `completed` session) and `infra/results-composition.ts` (`makeResultsComposition(env)` wiring the service-role client only after the authorization step)
    - Filter every resource read by `research_session_id`; return one identical `NOT_FOUND` for a missing session, a foreign session, and a resource not in the session; return persisted data for any Session_Status; bound every response by the agent caps; return a response-schema failure as `INTERNAL_ERROR` with no data
    - _Requirements: 22.4, 22.5, 22.6, 22.7, 22.10, 22.11, 22.12, 24.5, 24.7, 26.1, 26.5, 30.6_

  - [ ] 17.2 Implement `research-results`, `pain-points`, `pain-point-detail`, and `market-analysis`
    - Create the four function directories with `index.ts` and `deno.json`, each limited to: `GET` only with `405` otherwise and the CORS preflight for `OPTIONS`, strict Zod query parsing that rejects unknown, repeated, and malformed parameters, Principal construction from verified credentials only (Auth token or `x-anonymous-credential` header, never the URL), composition through `makeResultsComposition`, `Cache-Control: no-store`, CORS from `ALLOWED_ORIGINS` with no wildcard, and structured logs with request id, route, status, and duration only
    - Return the payloads of Requirements 23.1 to 23.5 with Claim_Type, Audit_Status, `ai_estimate`, `ai_synthesized`, and `pricing_status` `unavailable` shown as unavailable
    - _Requirements: 1.6, 22.1, 22.2, 22.3, 22.7, 22.8, 22.9, 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7_

  - [ ] 17.3 Implement `opportunities`, `opportunity-detail`, `evidence`, and `opportunity-audit`
    - Create the four function directories with the same request handling as task 17.2; paginate `evidence` with a `limit` of at most `RESULTS_PAGE_SIZE_MAX` and accept at most one of `claimId`, `painPointId`, and `opportunityId`
    - Return the payloads of Requirements 24.1 to 24.4, keep sources reachable from every response, and describe the audit as an automated check, never a guarantee
    - _Requirements: 1.6, 22.1, 22.2, 22.3, 22.7, 22.8, 22.9, 22.11, 24.1, 24.2, 24.3, 24.4, 24.6, 24.7_

  - [ ] 17.4 Configure the functions
    - Add the eight functions to `supabase/config.toml` with `verify_jwt = false` and a comment stating that anonymous visitors hold no JWT, that the handler verifies credentials itself, and that authorization does not depend on the setting
    - Confirm `scripts/run-deno.mjs` dispatches the eight functions and still skips `supabase/functions/research/`; add a case to `scripts/run-deno.test.ts`
    - _Requirements: 1.6, 22.13, 29.3_

  - [ ] 17.5 Write route tests
    - **Property 13: Results routes expose only the owner's data and answer missing and foreign resources identically**
    - For each of the eight routes over the in-memory composition with a fake Auth verifier, run the fixed matrix: owner, other user, another anonymous session, expired credential, missing credential, a resource id from another session, an unknown id, and a malformed, unknown, or repeated parameter, plus every non-`GET` method
    - Assert identical `404 NOT_FOUND` for missing and foreign sessions and resources, `401` for a bad credential, `400 VALIDATION_FAILED` for a bad parameter, and `200` with a schema-valid body only for the owner; assert no owner identifier, credential, Credential_Hash, checkpoint state, query plan, prompt, stack trace, or SQL text in any body or log line, `Cache-Control: no-store` on every response, and Excerpts returned as plain text
    - **Validates: Requirements 22.2, 22.3, 22.4, 22.5, 22.6, 26.5, 28.10**

- [ ] 18. Write security and reliability tests
  - [ ] 18.1 Extend the Architecture_Test
    - Fail when a file under `application/agents/` or `domain/evidence/` imports a Provider_Port implementation, an `infra/` module, a Supabase client, `fetch`, or an environment accessor; when an Agent_Handler module imports a store implementation; when `mod.ts` exports from `testing/`; or when a circular import exists; add negative checks proving each new rule can fail
    - _Requirements: 1.2, 1.3, 1.4, 1.8, 1.9_

  - [ ] 18.2 Write reliability failure tests
    - Over the doubles and typed `ProviderError` doubles: provider unavailable, rate limited, and timing out at each stage; invalid AI response; interrupted execution through the abort signal with no partial unit; partial persistence failure leaving earlier units valid and the checkpoint consistent; no failure ever marking the session `completed`
    - _Requirements: 3.9, 3.10, 21.9, 21.10, 28.8_

  - [ ] 18.3 Write secret exposure and log leak tests
    - Capture the structured logs of every handler and route across success and failure runs and assert no prompt, Excerpt, Agent_Output, credential, access token, or query string appears; assert error messages from the stores exclude connection strings, keys, SQL text, and row contents
    - _Requirements: 21.6, 22.9, 26.6, 28.10_

  - [ ] 18.4 Write the Deno portability test
    - Extend the research portability test so `deno check` passes on `mod.ts` and on each of the eight Edge Function entry points, skipping with an explicit log line when Deno is not installed
    - _Requirements: 1.10, 28.13_

- [ ] 19. Update the contributor documentation
  - [ ] 19.1 Add the Evidence and Opportunities section to `CONTRIBUTING.md`
    - Describe the agent directory layout, the stage-to-agent mapping, the Stage_Allotment table, the Evidence_Registry model with its link tables and database invariants, the eight routes and their authorization, the score heuristics and their labels, how to run the agent tests and `pnpm test:db`, how to add a Prompt_Version, and the scope boundary of this spec
    - Record the dependency note of Decision D14 about `fast-check` and the `scripts/check-secrets.test.ts` rule, and state that the routes return data for any Session_Status and the interface decides what to show (Decision D13)
    - _Requirements: 29.1, 29.4, 29.5_

- [ ] 20. Final checkpoint - Completion
  - Run the aggregate `pnpm check` and ensure type checking, linting, formatting, tests, database tests, and the existing guard checks report zero failures
  - Confirm the assertions of the Specs 01 to 04 tests are textually unchanged and still pass, that no unused dependency or code was introduced, and that every schema object of this spec has a migration file
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 30.1, 30.2, 30.3, 30.4, 30.5, 30.6_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every test required by Requirement 28 is a non-optional task
- Each task references specific requirements for traceability
- Only Property 1 (task 7) uses generator-based testing (`fast-check`); every other property is an enumerated, parametrized, contract-suite, or database test
- Task 7 depends on Spec 04 adding `fast-check` and updating the `scripts/check-secrets.test.ts` rule (Decision D14, Open Question OQ1); this spec edits neither the dependency list nor the rule, and task 7.1 stops the task if the prerequisites are missing
- This spec implements against Spec 03 and Spec 04 Ports and doubles, so tasks that import their code are gated on those specs (Decision D1)
- The default suite needs no network, database, or provider credentials; database tests run only through `pnpm test:db` against a local or isolated target
- Spec 06 reads persisted results only through the Trace_Bundle of the `ResultsReader`; this spec exposes no write route

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "2.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["1.5", "1.6"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.1", "4.2", "4.6", "4.7", "4.8"] },
    { "id": 6, "tasks": ["4.3", "4.4"] },
    { "id": 7, "tasks": ["4.5", "4.9", "4.10", "4.11", "4.12", "4.15", "4.16", "4.17"] },
    { "id": 8, "tasks": ["4.13", "4.14"] },
    { "id": 9, "tasks": ["5"] },
    { "id": 10, "tasks": ["6.1", "6.2", "6.3", "7.1"] },
    { "id": 11, "tasks": ["6.4", "6.6"] },
    { "id": 12, "tasks": ["6.5", "6.7", "6.9"] },
    { "id": 13, "tasks": ["6.8", "6.10", "7.2", "8.1", "9.1", "10.1", "11.1"] },
    { "id": 14, "tasks": ["7.3", "8.2", "8.3", "8.4", "9.2", "9.3", "10.2", "10.3", "11.2"] },
    { "id": 15, "tasks": ["8.5", "9.4", "10.4", "11.3"] },
    { "id": 16, "tasks": ["11.4"] },
    { "id": 17, "tasks": ["12.1"] },
    { "id": 18, "tasks": ["12.2", "12.3", "12.4", "12.5", "12.6"] },
    { "id": 19, "tasks": ["13"] },
    { "id": 20, "tasks": ["14.1"] },
    { "id": 21, "tasks": ["14.2"] },
    { "id": 22, "tasks": ["14.3"] },
    { "id": 23, "tasks": ["14.4"] },
    { "id": 24, "tasks": ["15.1", "15.2", "15.3"] },
    { "id": 25, "tasks": ["15.4", "15.5", "15.6", "15.7", "15.8", "15.9"] },
    { "id": 26, "tasks": ["16"] },
    { "id": 27, "tasks": ["17.1"] },
    { "id": 28, "tasks": ["17.2", "17.3"] },
    { "id": 29, "tasks": ["17.4", "17.5"] },
    { "id": 30, "tasks": ["18.1", "18.2", "18.3", "18.4"] },
    { "id": 31, "tasks": ["19.1"] },
    { "id": 32, "tasks": ["20"] }
  ]
}
```
