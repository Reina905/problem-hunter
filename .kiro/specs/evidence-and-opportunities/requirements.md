# Requirements Document

## Introduction

This document defines Spec 05 (Evidence and Opportunities) of the Problem Hunter roadmap. Evidence and Opportunities is the intelligence layer that turns collected sources into evidence-backed problems, competitor and market-gap intelligence, business opportunities, and audited claims. It delivers:

- The four agents as Stage_Handlers for the eight Research_Stages: Pain Hunter, Market Hunter, Opportunity Architect, and Evidence Auditor, with versioned prompts, Zod-validated structured outputs, and an explicit stage-to-agent mapping (Decision D2).
- The allocation of the standard Scope_Limits across agents and stages, the split between targeted and `web` searches, the search depth, the Country_Code, and the region and language written into query text (Decisions D3 and D4).
- The Evidence Registry and the Claims System: evidence records with verbatim excerpts, claims with a claim type and an Audit_Status, claim-to-evidence links with a stance, source accessibility, duplicate and dependent-source detection, and contradiction detection.
- Problem identification and classification, competitor analysis per problem, Market Gap identification, opportunity generation (with a persona), opportunity evaluation with eight labeled AI-estimate dimensions, evidence auditing, and confidence assessment.
- A migration that adds the missing traceability links and enforces, at database level, that no link joins rows of two Research_Sessions and that no claim is `verified` without accessible supporting evidence.
- The application-defined persistence Ports that the agents use, with Supabase implementations, in-memory doubles, and Port_Contract_Suites.
- The eight read-only Edge Function routes `research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, and `opportunity-audit`, with server-side ownership checks and Zod-validated response contracts in the Contracts_Package.
- The only property-based test area of this spec: evidence relationship integrity.

Evidence and Opportunities builds on Foundation (Spec 01), Research Core (Spec 02), Provider Integration (Spec 03), and Research Pipeline (Spec 04). It reuses the Contracts_Package, the Research_Core layout at `supabase/functions/research/`, the Principal model, the Error_Mapper, the Port_Contract_Suite convention, the Architecture_Test, the database test setup (`pnpm test:db`), and the migration drift and safety checks.

**Dependency on Specs 03 and 04.** Specs 03 and 04 are documented and are not yet implemented. This spec depends only on their Port interfaces (`LLMProvider`, `SearchProvider`, `ExtractionProvider`, `EconomicDataProvider`, `StageHandler`, `StageContext`, `StageServices`, `StageOutcome`, `Handler_Registry`, the cache Ports), their normalized value schemas, `ProviderError`, and their In_Memory_Doubles. Every automated test of this spec uses those doubles, never a real adapter and never the network. Implementation tasks that need Spec 03 or Spec 04 code are gated on those specs (Decision D1).

**Out of scope (owned by other specs):**

- User interface, `research-save`, `generate-specification`, and `export-kiro-spec` (Spec 06). This spec exposes the persisted data and the Trace_Bundle that Spec 06 reads.
- Row Level Security policy hardening for client table access, API rate limiting, usage quotas, and verification of SSRF and prompt-injection hardening across the platform (Spec 07). This spec still enforces ownership on its eight routes and applies prompt-injection defenses inside the agents.
- Pipeline, queue, cache, Research_Pool, and provider code (Specs 03 and 04). This spec changes none of their Ports, schemas, or behavior.
- Any change to `.kiro/steering/`, `doc/`, or another spec.

Security, validation, and testing are part of this spec, as `.kiro/steering/spec-roadmap.md` requires. Decisions D1 to D20 at the end of this document record the choices that shape the requirements. Open questions for the user follow the decisions.

## Glossary

- **Evidence_Opportunities**: The agents, domain rules, Ports, repositories, migrations, routes, contracts, and tests delivered by this spec.
- **Research_Core**, **Research_Pipeline**, **Provider_Integration**: The code delivered by Specs 02, 04, and 03.
- **Domain_Layer**, **Application_Layer**, **Contracts_Package**, **Port**, **Principal**, **User_Principal**, **Anonymous_Principal**, **System_Principal**, **Anonymous_Credential**, **Session_Status**, **Research_Stage**, **Failure_Code**, **Error_Mapper**, **ApiError**, **Port_Contract_Suite**, **In_Memory_Double**, **Architecture_Test**, **Quality_Check**, **Use_Case**: As defined by Specs 01 to 04.
- **Research_Session**: The Research_Core aggregate that represents one research run. Every row of this spec belongs to exactly one Research_Session.
- **Research_Configuration**: The audience, region, optional industry, and languages of a Research_Session.
- **Scope_Limits**: The `standard` limits for maximum sources, queries, extractions, analyses, and concurrency, read through the `ScopeLimitsProvider`. Reference values for the allotment table (Decision D3): 40, 24, 20, 16, and 3. The configured `standard` values use 36 queries and 24 analyses.
- **Provider_Port**: One of `LLMProvider`, `SearchProvider`, `ExtractionProvider`, and `EconomicDataProvider`.
- **Provider_Error**: The normalized error of Spec 03 with a Provider_Error_Code and a retryable flag.
- **Source_Type**: One of `community`, `tech_community`, `developer_issues`, `reviews`, `web`, and `official_statistics`.
- **Search_Request**, **Search_Result**, **Country_Code**, **Extracted_Content**, **Indicator_Observation**, **Untrusted_Content**, **System_Instruction**, **Output_Schema**, **LLM_Response**: As defined by Spec 03.
- **Stage_Handler**, **Stage_Outcome**, **Stage_Context**, **Stage_Services**, **Handler_Registry**, **Facade**, **Research_Pool**, **Pool_Source**, **Analysis_Descriptor**, **Budget_Enforcer**, **BudgetExceededError**, **Concurrency_Limiter**: As defined by Spec 04. A Stage_Handler resolves with `completed` or `continue`.
- **Agent**: One of Pain_Hunter, Market_Hunter, Opportunity_Architect, and Evidence_Auditor.
- **Agent_Type**: One of `pain_hunter`, `market_hunter`, `opportunity_architect`, and `evidence_auditor`, the values of `agent_runs.agent_type`.
- **Agent_Handler**: The Stage_Handler of one Research_Stage that implements the work of one Agent. This spec delivers eight Agent_Handlers (Decision D2).
- **Stage_Allotment**: The numbers of queries, extractions, analyses, and sources that one Agent_Handler may use, computed from the Scope_Limits (Decision D3).
- **Reserve**: The part of each Scope_Limit that no Stage_Allotment includes.
- **Prompt_Version**: The identifier of one versioned System_Instruction and its generation parameters, for example `pain-hunter.discovery@1`.
- **Output_Schema_Version**: The integer version of one Agent_Output schema.
- **Agent_Output**: The structured value that one LLM analysis returns and that an Output_Schema validated.
- **Source_Handle**: A short opaque label, such as `S07`, that identifies one Pool_Source inside one LLM request. Agent_Outputs cite sources only by Source_Handle.
- **Evidence_Record**: A row of `evidence_records`: a verbatim excerpt of one Pool_Source with a content hash and an Excerpt_Origin.
- **Excerpt**: The text of an Evidence_Record, at most `EVIDENCE_EXCERPT_MAX_CHARS` characters.
- **Excerpt_Origin**: `extracted_content`, meaning the Excerpt is a verbatim substring of the stored extracted content of its Pool_Source, or `search_snippet`, meaning the Excerpt is a verbatim substring of a Search_Result snippet that was returned in the same attempt (Decision D5).
- **Evidence_Class**: `direct`, `commercial`, or `contextual`, the existing values of `evidence_records.evidence_class`.
- **Evidence_Registry**: The set of Pool_Sources, Evidence_Records, Claims, and their links, as stored in PostgreSQL.
- **Claim**: A row of `claims`: one verifiable statement with a Claim_Type, an Audit_Status, and a minimum number of independent sources.
- **Claim_Type**: `fact`, `interpretation`, `estimate`, or `hypothesis`.
- **Audit_Status**: `verified`, `partially_supported`, `unsupported`, `contradicted`, or `needs_review`.
- **Stance**: `supports` or `contradicts`, the relation of one Evidence_Record to one Claim.
- **Claim_Evidence_Link**: A row of `claim_evidence`.
- **Source_Accessibility**: `unchecked`, `accessible`, or `inaccessible`, recorded for each Pool_Source only by the Evidence_Auditor (Decision D5).
- **Duplicate_Source**: A Pool_Source whose content hash equals the content hash of another Pool_Source of the same Research_Session.
- **Dependent_Source_Group**: A set of Pool_Sources that Requirement 14 criterion 6 treats as one origin.
- **Independent_Source_Count**: The number of Dependent_Source_Groups among a set of Pool_Sources.
- **Pain_Point**: A row of `pain_points`: one recurring problem, with a Validation_Status.
- **Validation_Status**: `candidate`, `validated`, or `weak`.
- **Observed_Frequency**: `isolated`, `recurring`, or `widespread`, derived from the Independent_Source_Count (Requirement 13).
- **Confidence_Level**: `low`, `medium`, or `high`, derived by a Domain_Layer function (Requirement 19).
- **Audience_Profile**: The single row of `audience_profiles` of a Research_Session: the AI-synthesized description of the audience.
- **Competitor**: A row of `competitors`, unique by normalized name within a Research_Session.
- **Competitor_Analysis**: The row of `market_analyses` that belongs to one Pain_Point and summarizes its competition.
- **Market_Context**: The row of `market_analyses` with no Pain_Point that holds the economic context of the Research_Session.
- **Market_Gap**: A row of `market_gaps`: an identified need that existing solutions do not satisfy.
- **Opportunity**: A row of `business_opportunities`. One Pain_Point may have several Opportunities.
- **Persona**: The AI-synthesized profile of the target customer, stored on the Opportunity and labeled `ai_synthesized`.
- **Score_Dimension**: One of `frequency`, `pain_intensity`, `existing_spending`, `willingness_to_pay`, `market_size`, `competition`, `accessibility`, and `feasibility`.
- **Opportunity_Scores**: The row of `opportunity_scores` of one Opportunity.
- **Opportunity_Audit**: The single row of `opportunity_audits` of one Opportunity.
- **Research_Limitation**: A row of `research_limitations`: a fixed code and a count that record insufficient evidence, discarded items, or truncated work, with no free text from retrieved content.
- **Stage_Checkpoint**: A row of `stage_checkpoints`: the Zod-validated resumable state of one Agent_Handler for one Research_Session and stage.
- **Evidence_Store**, **Findings_Store**, **Checkpoint_Store**, **Agent_Run_Recorder**, **Results_Reader**: The Application_Layer Ports that this spec defines for persistence and reads (Requirement 21).
- **Trace_Bundle**: The read model that returns one Opportunity with its Pain_Point, Claims, Evidence_Records, and Pool_Sources, all from one Research_Session. Spec 06 reads it for the Kiro Spec Export.
- **Results_Route**: One of the eight routes of Requirement 22.
- **Session_Scope**: The rule that every row, link, and reference of this spec belongs to one Research_Session.
- **Agent_Env_Schema**: The Zod schema in the Contracts_Package that validates the variables of Requirement 25.
- **Evidence_Integrity_Property**: The property-based test of Requirement 27.
- **Cache_Invalidation_Mode**: One of the `cache-invalidate` modes of Spec 04: `key`, `category`, `expired`, and `session_analyses`.

## Requirements

### Requirement 1: Location, Layering, and Dependencies

**User Story:** As a maintainer, I want the agents, rules, and persistence placed inside the existing Research_Core structure with the same layer rules, so that the intelligence logic is testable without Supabase, Gemini, or Tavily.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL place pure rules (claim status derivation, confidence derivation, frequency derivation, source independence, score semantics, reference validation) in `supabase/functions/research/domain/`, the Agent_Handlers, prompts, Output_Schemas, Ports, and Read Use_Cases in `supabase/functions/research/application/`, and the Supabase implementations in `supabase/functions/research/infra/`.
2. THE Domain_Layer and THE Application_Layer SHALL import no module from `infra/`, `testing/`, a Supabase client library, a Node.js built-in module, or the `Deno` namespace.
3. THE Agent_Handlers SHALL reach provider operations only through the Stage_Services of the Stage_Context, AND SHALL import no Provider_Port implementation, no HTTP client, and no database client.
4. THE Agent_Handlers SHALL persist results only through the Ports of Requirement 21, AND SHALL read no credential and no environment variable.
5. THE Evidence_Opportunities SHALL keep prompts in modules separate from persistence and derivation logic.
6. THE Evidence_Opportunities SHALL place the eight Edge Function entry points in sibling directories of `supabase/functions/`, each containing only request parsing, authentication, authorization, response serialization, and composition of Research_Core factories.
7. THE Evidence_Opportunities SHALL add no runtime dependency beyond Zod, no new workspace package, and no development dependency, AND SHALL use the `fast-check` dependency that Spec 04 adds (Decision D14).
8. THE Architecture_Test SHALL fail WHEN an Agent_Handler, a prompt module, or a Domain_Layer module imports a Provider_Port implementation, an `infra/` module, or a Supabase client, OR WHEN a circular import exists.
9. THE `mod.ts` entry SHALL export the new Ports, schemas, factories, Agent_Handler factories, and types needed by composition roots and SHALL export nothing from `testing/`.
10. THE Evidence_Opportunities SHALL use explicit `.ts` extensions in relative imports and SHALL pass `deno check` on `mod.ts` and on each Edge Function entry point.
11. THE Web_App SHALL import no module of the Evidence_Opportunities apart from Contracts_Package schemas.

### Requirement 2: Dependence on Specs 03 and 04 and the Spec 03 Hand-off

**User Story:** As a maintainer, I want this spec to rely only on the Port interfaces and doubles of Specs 03 and 04 and to honor the Spec 03 hand-off, so that the documents and the double-based tests proceed before those specs are implemented.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL depend on the Spec 03 Provider_Ports, normalized value schemas, `ProviderError`, and In_Memory_Provider_Doubles, and on the Spec 04 `StageHandler`, `StageContext`, `StageServices`, `StageOutcome`, `Handler_Registry`, cache Ports, and In_Memory_Doubles, AND SHALL change none of them.
2. THE automated tests of the Evidence_Opportunities SHALL use the In_Memory_Provider_Doubles and the Spec 04 In_Memory_Doubles, AND SHALL use no real adapter, no network access, and no provider credential.
3. THE Agent_Handlers SHALL NOT treat the `web` Source_Type as a last resort, AND SHALL issue a `web` search alongside a targeted search from the first attempt of a stage (Spec 03 Hand-off, point 1).
4. THE Agent_Handlers SHALL count each `SearchProvider` call, targeted or `web`, toward the query limit, AND SHALL allocate the queries between targeted and `web` searches under Requirement 4 (Spec 03 Hand-off, point 2).
5. THE Agent_Handlers SHALL choose the search depth and the optional Country_Code of each Search_Request, AND SHALL write the region and the language of the Research_Configuration into the query text (Spec 03 Hand-off, point 3).
6. THE Evidence_Opportunities SHALL show the Source_Type and the source of each finding, so that results of targeted and `web` searches remain distinguishable (Spec 03 Hand-off, point 4).
7. WHILE Spec 03 or Spec 04 is not implemented, THE tasks of this spec that need their real code SHALL remain unexecuted, AND THE tasks that need only their Ports and doubles SHALL be executable (Decision D1).

### Requirement 3: Stage-to-Agent Mapping and Handler Registration

**User Story:** As a pipeline developer, I want each of the eight stages served by one declared Agent_Handler, so that the Research_Pipeline runs the four agents without agent-specific logic of its own.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL provide exactly one Agent_Handler for each Research_Stage with this mapping: `audience_research`, `pain_discovery`, and `pain_validation` to `pain_hunter`; `market_research` and `market_gap_analysis` to `market_hunter`; `opportunity_generation` and `opportunity_evaluation` to `opportunity_architect`; and `evidence_audit` to `evidence_auditor` (Decision D2).
2. THE Agent_Handler SHALL declare its `stage` and its Agent_Type, AND the Stage_Runner of Spec 04 SHALL record that Agent_Type in `agent_runs`.
3. THE Evidence_Opportunities SHALL provide one composition function that returns the eight Agent_Handlers for registration in the Handler_Registry at composition time, AND the Handler_Registry factory of Spec 04 SHALL accept that set without modification.
4. THE Agent_Handlers SHALL resolve with the Stage_Outcome `completed` only after every required output of the stage is persisted and the Stage_Checkpoint of the stage is marked complete.
5. WHEN the work of a stage cannot finish within the worker invocation budget, THE Agent_Handler SHALL persist its progress, update its Stage_Checkpoint, and resolve with the Stage_Outcome `continue` (Spec 04 Decision D26).
6. THE Agent_Handler SHALL NOT start a search, extraction, or analysis WHEN the time elapsed since the start of the attempt, plus the timeout of that operation kind from the Provider_Configuration, plus `AGENT_TIME_MARGIN_MS` exceeds `PIPELINE_WORKER_BUDGET_MS`, AND SHALL then apply criterion 5.
7. WHEN the attempt number of the Stage_Context equals `STAGE_MAX_ATTEMPTS` and work remains, THE Agent_Handler SHALL persist the best available subset, record the Research_Limitation `stage_truncated`, and resolve with `completed`, so that an exhausted attempt budget does not fail the Research_Session.
8. WHEN an Agent_Handler is executed again after an interrupted or `continue` attempt, THE Agent_Handler SHALL read its Stage_Checkpoint and SHALL NOT repeat a search, extraction, or analysis that the Stage_Checkpoint records as complete.
9. WHEN the abort signal of the Stage_Context fires, THE Agent_Handler SHALL start no further operation and SHALL let the abort propagate, AND the Agent_Handler SHALL leave no partial atomic unit persisted (Requirement 21 criterion 3).
10. IF a typed error (a Provider_Error or a `BudgetExceededError`) occurs, THEN THE Agent_Handler SHALL let it propagate unchanged, AND THE Agent_Handler SHALL NOT retry a Provider_Error with the code `INVALID_OUTPUT` (Decision D16).
11. THE production composition roots SHALL register the eight Agent_Handlers, AND the test Stage_Handlers of Spec 04 SHALL remain in `testing/` only.

### Requirement 4: Allocation of the Scope_Limits

**User Story:** As an operator, I want the session limits divided across agents and stages, so that an early stage cannot starve a later one and the Budget_Enforcer never refuses a planned operation.

#### Acceptance Criteria

1. THE Domain_Layer SHALL provide a pure function that computes the Stage_Allotment of each Agent_Handler and the Reserve from the Scope_Limits, using fixed shares (Decision D3).
2. FOR ALL tested Scope_Limits combinations, THE sum of the Stage_Allotments plus the Reserve SHALL NOT exceed the limit of each of maximum queries, maximum extractions, maximum analyses, and maximum sources, verified over a fixed list that includes the standard reference values and at least three other valid combinations.
3. FOR the reference values (40 sources, 24 queries, 20 extractions, 16 analyses), THE function SHALL return exactly the Stage_Allotments and the Reserve of Decision D3.
4. THE Agent_Handler SHALL perform no search, extraction, or analysis beyond its Stage_Allotment, AND SHALL track its own use in the Stage_Checkpoint.
5. WHEN a Stage_Allotment is exhausted, THE Agent_Handler SHALL proceed with the persisted results, record the Research_Limitation `allotment_exhausted`, and SHALL NOT call a Provider_Port.
6. THE Agent_Handlers SHALL use the Reserve only for the single repair or follow-up operations that Decision D3 names, AND SHALL leave at least one unit of each Reserve unused unless Decision D3 names the operation.
7. WHEN an Agent_Handler issues a Search_Request, THE Agent_Handler SHALL set its maximum result count to at most the remaining source allotment of the stage, AND SHALL skip the search WHEN the remaining source allotment is zero.
8. THE Agent_Handlers SHALL use the search depth `basic` for every Search_Request, except that (a) the Pain_Hunter SHALL use `advanced` for the `community` queries of the stage `pain_discovery`, because `basic` depth returns snippets of about 140 characters for Reddit and Quora, which are too short to quote, and (b) the Market_Hunter MAY use `advanced` for pricing and limitation queries of the stage `market_research`, up to one third of that stage's query allotment rounded down (Decision D4). An `advanced` search costs 2 Tavily credits and a `basic` search costs 1.
9. WHEN the region of the Research_Configuration equals, after normalization, the name of one country in the fixed region-to-Country_Code table, THE Agent_Handler SHALL send that Country_Code, AND OTHERWISE THE Agent_Handler SHALL send no Country_Code (Decision D4).
10. THE Agent_Handler SHALL write the region of the Research_Configuration into the text of every Search_Request, AND SHALL write each query in one language of the Research_Configuration, distributing the queries of a stage over all languages in round-robin order.
11. THE Agent_Handlers SHALL NOT cause a `BudgetExceededError` WHEN the Stage_Allotments are respected, AND a test over the In_Memory_Doubles SHALL assert zero `BudgetExceededError` for a complete run of all eight stages.
12. THE Agent_Handlers SHALL treat an Economic_Data_Facade call as consuming one query unit of the Reserve of maximum queries until Open Question OQ2 is resolved.

### Requirement 5: Source Diversity and Source Display

**User Story:** As a researcher, I want the Pain Hunter and Market Hunter to combine distinct source types and every finding to show its source, so that no conclusion rests on one kind of source.

#### Acceptance Criteria

1. THE Pain_Hunter SHALL issue, across its searches, queries for at least two distinct Source_Types of `community`, `tech_community`, `developer_issues`, `reviews`, and `web`, AND SHALL include at least one `web` search in the stage `pain_discovery` (Decision D4).
2. THE Market_Hunter SHALL issue, across its searches, queries for at least two distinct Source_Types of `reviews`, `web`, and `official_statistics`, where the `official_statistics` Source_Type is served by the `EconomicDataProvider`.
3. THE Evidence_Opportunities SHALL record on each Pain_Point and each Competitor the number of distinct Source_Types of its supporting Evidence_Records, derived by the Results_Reader and not stored.
4. IF fewer than two distinct Source_Types of an Agent yield at least one accepted Pool_Source, THEN THE Agent_Handler SHALL record the Research_Limitation `single_source_type` and SHALL NOT claim source diversity.
5. THE Agent_Handler SHALL persist every Evidence_Record with a reference to its Pool_Source, AND each Pool_Source SHALL carry its Source_Type, so that every finding displays its Source_Type.
6. THE Results_Routes SHALL return, for each Pain_Point, Competitor, Market_Gap, Claim, and Opportunity, the references to its Pool_Sources with the Source_Type, the URL, the title, and the collection date.
7. THE Evidence_Opportunities SHALL NOT interpret the number of posts, sources, or search results as the number of potential customers, AND SHALL NOT present the Observed_Frequency as a market size.

### Requirement 6: Traceability Schema Migration

**User Story:** As a maintainer, I want the missing links and columns added through a version-controlled migration, so that every finding is traceable to its evidence and the repository stays the source of truth for the hosted project.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL deliver schema changes only as new timestamped files in `supabase/migrations/` that sort after the migrations of Spec 04, AND SHALL NOT edit `20250101000000_initial_schema.sql` or a migration of another spec.
2. THE migrations SHALL create `claim_evidence` with `research_session_id`, `claim_id`, `evidence_record_id`, and `stance` (`supports` or `contradicts`), unique per claim and evidence record.
3. THE migrations SHALL create the link tables `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, and `opportunity_competitors`, each with a `research_session_id` and unique per pair, AND `competitor_pain_points` SHALL carry `coverage` (`none`, `partial`, `full`) and a limitation note.
4. THE migrations SHALL add to `business_opportunities` a nullable `persona` jsonb column, a `dedupe_key`, and a NOT NULL `pain_point_id`, AND SHALL add to `market_gaps` a `title`, a `dedupe_key`, and a NOT NULL `pain_point_id`.
5. THE migrations SHALL add to `sources` the columns `accessibility_status` (`unchecked`, `accessible`, `inaccessible`, default `unchecked`), `accessibility_checked_at`, and `duplicate_of_source_id`, AND SHALL add to `evidence_records` the columns `research_session_id`, `excerpt_origin` (`extracted_content` or `search_snippet`), and `excerpt_hash`, unique per source and `excerpt_hash`.
6. THE migrations SHALL add to `claims` the columns `dedupe_key` (unique per Research_Session) and `min_independent_sources` (a positive smallint, default 1), AND to `pain_points` the columns `dedupe_key` (unique per Research_Session), `validation_status`, and CHECK constraints that restrict `observed_frequency` to `isolated`, `recurring`, or `widespread`, and `estimated_intensity` and `confidence_level` to `low`, `medium`, or `high`.
7. THE migrations SHALL add to `competitors` the columns `pricing_status` (`documented` or `unavailable`, default `unavailable`) and `name_key` (unique per Research_Session), with a CHECK constraint that `pricing_status` is `documented` only when `pricing` is not null.
8. THE migrations SHALL add to `opportunity_audits` the columns `confidence_level` and `finding_codes` (text array), AND a UNIQUE constraint on `business_opportunity_id`, AND to `business_opportunities` a unique constraint on the Research_Session, `pain_point_id`, and `dedupe_key`.
9. THE migrations SHALL create `audience_profiles` (one row per Research_Session), `research_limitations` (unique per Research_Session, stage, and code), and `stage_checkpoints` (unique per Research_Session and stage, with a version and a jsonb state).
10. THE migrations SHALL add a CHECK constraint on `claims` that permits the `audit_status` `verified` only WHEN `claim_type` is `fact` (Decision D5).
11. THE migrations SHALL add each column to an existing table in a way that succeeds on a database that already holds rows, by backfilling from the parent row and then setting NOT NULL, AND SHALL contain no statement that the Migration_Safety_Check classifies as data-losing, OR SHALL carry the `data-safety` marker above each such statement.
12. THE migrations SHALL enable Row Level Security on every new table, SHALL define no policy on any table of this spec, SHALL revoke all privileges on the new tables from `anon` and `authenticated`, AND SHALL implement each atomic operation as a database function with a fixed empty `search_path`, `EXECUTE` revoked from `PUBLIC`, `anon`, and `authenticated`, and granted to `service_role` only.
13. THE migrations SHALL add `updated_at` triggers to each new table that has an `updated_at` column, following the Initial_Schema convention.
14. WHEN the aggregate `pnpm check` command runs, THE schema drift check and the Migration_Safety_Check SHALL report zero violations for the new migrations.
15. THE migrations SHALL define no foreign key between a cache table and a table of this spec.

### Requirement 7: Cross-Session Integrity Enforced by the Database

**User Story:** As a security reviewer, I want the database to reject every link that joins rows of two Research_Sessions, so that a bug or a forged request cannot connect session A to evidence of session B.

#### Acceptance Criteria

1. THE migrations SHALL enforce the Session_Scope with composite keys: each parent table that a link references SHALL have a UNIQUE constraint on `(id, research_session_id)`, AND each link table SHALL reference each parent through a composite foreign key on `(parent_id, research_session_id)` (Decision D6).
2. THE composite keys SHALL cover: `evidence_records` to `sources`; `claim_evidence`, `pain_point_evidence`, `pain_point_claims`, `competitor_pain_points`, `competitor_claims`, `market_gap_claims`, `opportunity_market_gaps`, `opportunity_competitors`, and `opportunity_claims` to both of their parents; `business_opportunities`, `market_gaps`, and `market_analyses` to `pain_points`; and `sources.duplicate_of_source_id` to `sources`.
3. THE migrations SHALL replace the single-column foreign keys of the Initial_Schema link tables `pain_point_evidence` and `opportunity_claims` with composite foreign keys after adding and backfilling `research_session_id`.
4. IF a statement inserts or updates a link row whose two parents belong to different Research_Sessions, THEN THE database SHALL reject the statement with a constraint violation.
5. IF a statement inserts a row whose `research_session_id` differs from the `research_session_id` of its parent, THEN THE database SHALL reject the statement.
6. WHEN a Research_Session is deleted, THE database SHALL delete all rows of this spec of that session through the existing cascading foreign keys, without a constraint error.
7. THE Evidence_Opportunities SHALL include a database test per link table that attempts a cross-session link and asserts rejection, a database test that asserts the acceptance of the same link inside one session, and a database test that deletes a Research_Session holding complete evidence and asserts that all dependent rows are deleted (Requirement 28 criterion 9).
8. THE Supabase repositories SHALL derive `research_session_id` of every link from the parent row that the Application_Layer loaded for the authorized session, AND SHALL NOT accept a session identifier for a link from an Agent_Output.

### Requirement 8: Database Invariants for Claims, Accessibility, and Audits

**User Story:** As a security reviewer, I want the database to refuse a `verified` claim without accessible supporting evidence, so that no code path can present an inaccessible source as verified.

#### Acceptance Criteria

1. THE migrations SHALL enforce, with deferrable constraint triggers evaluated at commit, that a claim with `audit_status` `verified` has at least one Claim_Evidence_Link with the stance `supports` whose Evidence_Record belongs to a Pool_Source with `accessibility_status` `accessible` and whose `excerpt_origin` is `extracted_content` (Decision D7).
2. IF a statement would leave a `verified` claim without the support of criterion 1, including a deletion of a Claim_Evidence_Link, a change of the stance, and a change of `accessibility_status` to a value other than `accessible`, THEN THE database SHALL reject the statement at commit.
3. THE constraint triggers of criterion 1 SHALL NOT raise an error WHEN a Research_Session and its dependent rows are deleted by cascade (Requirement 7 criterion 6).
4. THE migrations SHALL enforce that `accessibility_status` changes only through the database function `record_source_accessibility`, which sets `accessibility_checked_at` in the same statement.
5. THE migrations SHALL enforce that `opportunity_audits` and the Audit_Status of each claim change only through database functions granted to `service_role`.
6. THE migrations SHALL enforce that `opportunity_scores` values lie in 0 to 100 or are null, as the Initial_Schema does, AND SHALL leave a Score_Dimension null WHEN the evidence is insufficient (Requirement 18).
7. THE Evidence_Opportunities SHALL include database tests that assert each rejection of criteria 1 and 2 and the acceptance of a valid sequence (attach supporting evidence, mark the source accessible, then mark the claim `verified` in one transaction).

### Requirement 9: Prompts, Output Contracts, and Untrusted Content

**User Story:** As a security reviewer, I want every AI call to use a versioned prompt, a strict output schema, and a strict separation of instructions from retrieved content, so that text found on the Internet cannot change an agent's objective.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL define one Prompt_Version and one Output_Schema_Version for each analysis kind, AND SHALL pass both, with the Agent_Type, in the Analysis_Descriptor of every `analyze` call.
2. THE Evidence_Opportunities SHALL keep each System_Instruction a constant of its Prompt_Version, built from no retrieved content, no user input, and no Research_Configuration value.
3. THE Agent_Handlers SHALL pass the Research_Configuration values, search snippets, extracted text, and previously persisted AI output only as Untrusted_Content parts, each labeled by Source_Handle or by a fixed field name.
4. THE Output_Schema of each analysis kind SHALL be a strict Zod object that rejects unknown fields, bounds every string length and array size, and contains no field that carries a URL, a hyperlink target, or an executable instruction.
5. THE Agent_Handlers SHALL cite Pool_Sources only by Source_Handle, AND the mapping from Source_Handle to Pool_Source SHALL be built by the Agent_Handler for each request and SHALL be discarded after the response is validated.
6. WHEN the Analysis_Facade or the LLMProvider raises a Provider_Error, THE Agent_Handler SHALL let it propagate (Requirement 3 criterion 10).
7. THE Evidence_Opportunities SHALL NOT execute, follow, or store any instruction, tool call, or URL found in Untrusted_Content or in an Agent_Output.
8. THE Evidence_Opportunities SHALL change the Prompt_Version WHEN a System_Instruction or its generation parameters change, so that the AI Analysis Cache key of Spec 04 separates results of different prompt versions.
9. THE Agent_Outputs SHALL distinguish, for each statement, the Claim_Type `fact`, `interpretation`, `estimate`, or `hypothesis`, AND SHALL contain an explicit `insufficient_evidence` indicator WHEN the supplied sources do not support an answer.

### Requirement 10: Reference Integrity of AI Outputs

**User Story:** As a researcher, I want every citation, excerpt, number, and quotation in an AI output checked against the retrieved sources before persistence, so that fabricated evidence never enters the registry.

#### Acceptance Criteria

1. WHEN an Agent_Output cites a Source_Handle that the request did not supply, THE Agent_Handler SHALL discard the citing item, AND SHALL count it under the Research_Limitation `items_discarded`.
2. WHEN an Agent_Output carries a URL string anywhere in its fields, THE Output_Schema SHALL reject the Agent_Output, so that no URL enters the registry from an AI output (Requirement 9 criterion 4).
3. WHEN an Excerpt is proposed with an Excerpt_Origin of `extracted_content`, THE Domain_Layer verifier SHALL accept it only if the whitespace-normalized Excerpt is a substring of the whitespace-normalized extracted content of the cited Pool_Source, AND THE Evidence_Registry SHALL store the original text span from the source content.
4. WHEN an Excerpt is proposed with an Excerpt_Origin of `search_snippet`, THE Domain_Layer verifier SHALL accept it only if the whitespace-normalized Excerpt is a substring of the snippet of a Search_Result returned in the same attempt for the cited Pool_Source.
5. IF an Excerpt exceeds `EVIDENCE_EXCERPT_MAX_CHARS` or is empty after normalization, THEN THE Domain_Layer verifier SHALL reject it.
6. WHEN a Claim of the Claim_Type `fact` contains a numeric token (a number, percentage, or currency amount) that none of its cited Excerpts contains, THE Agent_Handler SHALL discard the Claim, AND SHALL count it under `items_discarded` (Decision D19).
7. THE Agent_Handlers SHALL NOT persist a testimonial, a quotation, or a statistic that is not a verbatim Excerpt of a persisted Evidence_Record.
8. WHEN an item is discarded under this requirement, THE Agent_Handler SHALL persist the remaining valid items of the same Agent_Output, AND SHALL record the count of discarded items as a Research_Limitation without storing the discarded text.
9. IF every item of a required output is discarded, THEN THE Agent_Handler SHALL record the Research_Limitation `insufficient_evidence` for the stage and SHALL complete the stage with no invented replacement (Decision D16).
10. THE Domain_Layer SHALL provide the verifier of criteria 3 to 6 as pure functions, AND the verifier SHALL return a typed rejection reason that never contains the rejected text.

### Requirement 11: Pain Hunter, Audience Research Stage

**User Story:** As an entrepreneur, I want the audience understood before problems are searched, so that the searches use the vocabulary, communities, and languages of the audience.

#### Acceptance Criteria

1. WHEN the stage `audience_research` runs, THE Pain_Hunter SHALL run the searches of its Stage_Allotment over at least two distinct Source_Types, including `web`, with the region and a research language in each query text.
2. WHEN the stage `audience_research` runs, THE Pain_Hunter SHALL analyze the Research_Configuration and the search results with one analysis and persist one Audience_Profile with a summary, audience segments, communities, vocabulary, and a bounded query plan for the later stages.
3. THE Audience_Profile SHALL be labeled as an interpretation, AND SHALL carry no Claim_Type `fact` statement and no quotation.
4. THE Pain_Hunter SHALL validate each query of the query plan: a length of 1 to 400 characters after trimming, one research language of the Research_Configuration, and no Unicode control character.
5. THE Pain_Hunter SHALL persist the Pool_Sources of the stage with their Source_Types through the Research_Pool of Spec 04, AND the Results_Routes SHALL present them as the sources consulted for the Audience_Profile through the discovering-stage provenance.
6. THE Pain_Hunter SHALL persist exactly one Audience_Profile per Research_Session, AND repeated execution of the stage SHALL leave exactly one row.
7. IF the searches return no accepted Pool_Source, THEN THE Pain_Hunter SHALL persist the Audience_Profile from the Research_Configuration alone, labeled as built without evidence, AND SHALL record the Research_Limitation `no_sources_found`.

### Requirement 12: Pain Hunter, Pain Discovery Stage

**User Story:** As an entrepreneur, I want recurring problems identified from real discussions, with the evidence behind each one, so that I see problems before solutions.

#### Acceptance Criteria

1. WHEN the stage `pain_discovery` runs, THE Pain_Hunter SHALL execute the queries of its Stage_Allotment from the query plan across the Source_Types of Decision D4, including at least one `web` search and at least one targeted search.
2. THE Pain_Hunter SHALL extract content only from Pool_Sources of the stage within its extraction allotment, AND SHALL prefer Pool_Sources with the largest relevance score of the Search_Result.
3. THE Pain_Hunter SHALL analyze the extracted content and the snippets within its analysis allotment, AND SHALL batch the analyses so that each analysis stays within `LLM_MAX_INPUT_CHARS`.
4. THE Pain_Hunter SHALL persist each identified problem as a Pain_Point with a title, description, affected audience, category, consequences, current solutions, and a Validation_Status of `candidate`.
5. THE Pain_Hunter SHALL persist at most `PAIN_POINTS_MAX` Pain_Points, AND SHALL merge Pain_Points whose normalized titles produce the same `dedupe_key`.
6. THE Pain_Hunter SHALL persist for each Pain_Point at least one Evidence_Record linked through `pain_point_evidence`, AND SHALL discard a Pain_Point without a verified Evidence_Record.
7. THE Pain_Hunter SHALL persist, for each Pain_Point, the Claims that describe the problem, linked through `pain_point_claims`, with the Claim_Type `fact` for a statement that one Excerpt states directly and `interpretation` for a pattern that the Pain_Hunter infers from several Excerpts.
8. THE Pain_Hunter SHALL set `min_independent_sources` to 2 for each Claim that asserts recurrence or a pattern, AND to 1 for each Claim that one Excerpt states directly.
9. THE Pain_Hunter SHALL record the improvised solutions and consequences stated in the evidence as part of the Pain_Point, AND SHALL NOT add a consequence or workaround that no Excerpt supports.
10. THE Pain_Hunter SHALL NOT invent testimonials, AND SHALL present each user statement only as a verbatim Excerpt of an Evidence_Record.
11. THE Pain_Hunter SHALL persist the output of each completed analysis batch in one atomic unit and update the Stage_Checkpoint in the same unit (Requirement 21 criterion 3).

### Requirement 13: Pain Hunter, Pain Validation Stage and Problem Classification

**User Story:** As an entrepreneur, I want each problem corroborated by independent sources and classified by frequency, intensity, and confidence, so that weak signals are visible as weak.

#### Acceptance Criteria

1. WHEN the stage `pain_validation` runs, THE Pain_Hunter SHALL search for corroboration of each `candidate` Pain_Point within its Stage_Allotment in this order: the first query SHALL always use a first-person Source_Type (`community`, else `tech_community`), even when the Pain_Point's existing evidence already has that Source_Type, because a query phrased with the Pain_Point title finds other threads than the one that produced it; the remaining queries SHALL prefer the Source_Types the Pain_Point's existing evidence does not have yet (`web`, `reviews`), then the others. The validation plan order is `community`, `tech_community`, `web`, `reviews` (Decision D4). THE Pain_Hunter SHALL NOT link a Pool_Source that is already linked to the Pain_Point again, AND the Independent_Source_Count rule of Requirement 14 criterion 6 SHALL still prevent counting the same origin twice. The threshold of 2 independent sources for `validated` (criterion 4) is unchanged.
2. THE Domain_Layer SHALL compute the Independent_Source_Count of each Pain_Point from its linked Evidence_Records under Requirement 14 criterion 6.
3. THE Domain_Layer SHALL derive the Observed_Frequency as `isolated` for an Independent_Source_Count of 1, `recurring` for 2 or 3, and `widespread` for 4 or more, AND the Pain_Hunter SHALL NOT take the Observed_Frequency from an AI output.
4. THE Pain_Hunter SHALL set the Validation_Status to `validated` WHEN the Independent_Source_Count is at least 2, AND to `weak` otherwise.
5. THE Pain_Hunter SHALL set `estimated_intensity` to `low`, `medium`, or `high` from an AI analysis of the Excerpts, AND the Results_Routes SHALL label it as an AI estimate.
6. THE Domain_Layer SHALL derive the Confidence_Level of a Pain_Point under Requirement 19 criterion 1.
7. THE Pain_Hunter SHALL keep a `weak` Pain_Point visible with its low Confidence_Level, AND SHALL NOT delete a Pain_Point during validation. THE Results_Dashboard and the Pain_Point_Explorer SHALL list `weak` Pain_Points (a single Independent_Source, not confirmed, no Opportunity generated) in a separate section labeled "Weak signals", apart from the `validated` ones, AND `candidate` Pain_Points SHALL stay hidden (Application Requirement 14 criterion 12 and Requirement 15 criterion 8).
8. THE Pain_Hunter SHALL classify each Pain_Point into one category from a normalized string of at most 60 characters, AND SHALL keep the category label in the language of the first research language.
9. IF no Pain_Point reaches the Validation_Status `validated`, THEN THE Pain_Hunter SHALL record the Research_Limitation `no_validated_pain_points` and SHALL complete the stage.
10. THE Pain_Hunter SHALL NOT infer willingness to pay from complaints, AND SHALL NOT set a Claim to the Evidence_Class `commercial` from a complaint.

### Requirement 14: Evidence Registry

**User Story:** As a researcher, I want sources, excerpts, and their relationships preserved independently of the cache, so that I can inspect the basis of every conclusion.

#### Acceptance Criteria

1. THE Evidence_Registry SHALL store each Evidence_Record with its Pool_Source reference, Excerpt, `excerpt_hash`, content hash, Evidence_Class, Excerpt_Origin, and collection date.
2. THE Evidence_Store SHALL persist an Evidence_Record idempotently: persisting the same Excerpt for the same Pool_Source twice SHALL leave one row and SHALL return the existing identifier.
3. THE Evidence_Registry SHALL set the Evidence_Class `direct` for an Excerpt of a person describing an experience, `commercial` for an Excerpt of a price, plan, or paid product of a Competitor, and `contextual` for an Excerpt of an official statistic or background article.
4. THE Evidence_Registry SHALL keep every Evidence_Record, Pool_Source, and link independent of the cache tables, AND no cache expiry, eviction, or Cache_Invalidation_Mode SHALL delete or modify one of them (Requirement 27).
5. THE Domain_Layer SHALL detect a Duplicate_Source by an equal content hash, AND the Evidence_Auditor SHALL record `duplicate_of_source_id` on the later Pool_Source.
6. THE Domain_Layer SHALL treat two Pool_Sources as one Dependent_Source_Group WHEN they are Duplicate_Sources, OR WHEN the normalized Excerpts they support have a shingle overlap of at least 0.8, OR WHEN the extracted content of one contains the canonical URL of the other (Decision D10).
7. THE Evidence_Registry SHALL expose the Independent_Source_Count of any set of Evidence_Records, AND SHALL NOT present the count of Evidence_Records as the number of independent sources.
8. THE Evidence_Registry SHALL preserve the original URL, the canonical URL, the Source_Type, the publication date when available, and the collection date of each Pool_Source, AND SHALL NOT alter them.
9. THE Evidence_Store SHALL reject an Evidence_Record whose Pool_Source belongs to another Research_Session than the authorized session (Requirement 7).

### Requirement 15: Claims System

**User Story:** As a researcher, I want each verifiable statement stored as its own claim with its type and evidence, so that facts, interpretations, estimates, and hypotheses stay distinct and checkable.

#### Acceptance Criteria

1. THE Claims System SHALL store each Claim with a statement of at most 500 characters, a Claim_Type, an Audit_Status, and `min_independent_sources`.
2. THE Claims System SHALL create each new Claim with the Audit_Status `needs_review`, AND only the Evidence_Auditor SHALL change an Audit_Status (Requirement 20).
3. THE Claims System SHALL persist a Claim idempotently by `dedupe_key`, AND linking further evidence to an existing Claim SHALL add Claim_Evidence_Links and SHALL NOT create a second Claim.
4. THE Claims System SHALL assign the Claim_Type `fact` only to a statement that the cited Excerpts state directly, `interpretation` to a conclusion that the Agent draws from evidence, `estimate` to a quantity or rating that the Agent judges, and `hypothesis` to a statement about a future product, price, or market response.
5. THE Claims System SHALL link a Claim to its Evidence_Records through Claim_Evidence_Links with the Stance `supports` WHEN created by the Pain_Hunter, Market_Hunter, or Opportunity_Architect.
6. THE Claims System SHALL accept the Stance `contradicts` only from the Evidence_Auditor.
7. THE Opportunity_Architect SHALL create Claims of the Claim_Type `hypothesis` or `estimate` only, AND SHALL link them to existing Claims and Evidence_Records of the Opportunity's Pain_Point where it relies on them.
8. THE Claims System SHALL NOT allow a Claim_Type `hypothesis` or `estimate` to reach the Audit_Status `verified` (Requirement 6 criterion 10).
9. THE Results_Routes SHALL return the Claim_Type and the Audit_Status of each Claim, so that the interface can distinguish facts, interpretations, estimates, and hypotheses.

### Requirement 16: Market Hunter, Competitor Analysis

**User Story:** As an entrepreneur, I want a separate competitive analysis for each validated problem, with documented pricing kept apart from unavailable pricing, so that I see how well the market already serves each problem.

#### Acceptance Criteria

1. WHEN the stage `market_research` runs, THE Market_Hunter SHALL process each Pain_Point with the Validation_Status `validated`, AND SHALL persist one Competitor_Analysis for each of them.
2. THE Market_Hunter SHALL search for existing solutions over at least two distinct Source_Types of `reviews`, `web`, and `official_statistics` within its Stage_Allotment, including at least one `web` search, and SHALL use the `reviews` Source_Type for reviews and complaints.
3. THE Market_Hunter SHALL persist at most `COMPETITORS_PER_PAIN_POINT_MAX` Competitors for each Pain_Point, AND SHALL persist each Competitor once per Research_Session by `name_key`, linking it to every Pain_Point it addresses through `competitor_pain_points` with the `coverage` and the limitation note.
4. THE Market_Hunter SHALL record the Competitor type as `direct` or `indirect`, the website URL taken from a Pool_Source, the features, the business model, and the documented limitations stated in the evidence.
5. THE Market_Hunter SHALL set `pricing_status` to `documented` and fill `pricing` only WHEN a verified Excerpt of the Evidence_Class `commercial` states the price, AND SHALL otherwise set `pricing_status` to `unavailable` with `pricing` null.
6. THE Market_Hunter SHALL persist each statement about a Competitor (pricing, features, limitations) as a Claim linked through `competitor_claims` with at least one Evidence_Record.
7. THE Market_Hunter SHALL take the website URL of a Competitor only from a Pool_Source of the Research_Session, AND SHALL leave it null WHEN no Pool_Source supports it.
8. WHEN the Economic_Data_Facade is available, THE Market_Hunter SHALL request the Indicator_Codes `NY.GDP.PCAP.CD`, `IT.NET.USER.ZS`, and `SL.EMP.SELF.ZS` for the countries that the region maps to under Requirement 4 criterion 9, bounded to at most 4 Pool_Sources of the Source_Type `official_statistics`.
9. THE Market_Hunter SHALL persist the Market_Context as one session-level row of `market_analyses` with no Pain_Point, built from the Indicator_Observations, AND SHALL record each indicator statement as a `fact` Claim of the Evidence_Class `contextual`.
10. THE Market_Hunter SHALL report an Indicator_Observation with a null value as unavailable, AND SHALL NOT substitute zero or an estimate.
11. IF the region maps to no country, THEN THE Market_Hunter SHALL skip the economic data request and SHALL record the Research_Limitation `no_economic_context`.
12. THE Market_Hunter SHALL persist the output of each completed batch in one atomic unit with its Stage_Checkpoint update (Requirement 21 criterion 3).

### Requirement 17: Market Hunter, Market Gap Identification

**User Story:** As an entrepreneur, I want underserved needs identified from documented competitor limitations, so that opportunities start from a real gap.

#### Acceptance Criteria

1. WHEN the stage `market_gap_analysis` runs, THE Market_Hunter SHALL analyze, for each validated Pain_Point, the persisted Competitors, their limitation Claims, and the review Excerpts, AND SHALL reuse the Pool_Sources of the Research_Pool before it issues a new search.
2. THE Market_Hunter SHALL persist each Market_Gap with a title, a description, and the Pain_Point it belongs to, AND SHALL link it through `market_gap_claims` to at least one Claim.
3. THE Market_Hunter SHALL persist a Market_Gap as a Claim of the Claim_Type `interpretation`, AND SHALL NOT label a Market_Gap as a documented fact.
4. THE Market_Hunter SHALL NOT identify a Market_Gap for a Pain_Point whose Competitor_Analysis shows a Competitor with the `coverage` `full` and no documented limitation, AND SHALL record the Research_Limitation `no_gap_found` for that Pain_Point.
5. THE Market_Hunter SHALL persist at most one Market_Gap per Pain_Point and `dedupe_key`, so that repeated execution creates no duplicate.
6. THE Market_Hunter SHALL record that effective existing solutions, established competition, or a lack of evidence of willingness to pay may reduce commercial attractiveness, as a Research_Limitation code `commercial_viability_unproven` for each Market_Gap that lacks commercial evidence.

### Requirement 18: Opportunity Architect, Generation and Evaluation

**User Story:** As an entrepreneur, I want several differentiated opportunities per validated problem, each with a labeled persona and honestly labeled scores, so that I can compare options without mistaking estimates for facts.

#### Acceptance Criteria

1. WHEN the stage `opportunity_generation` runs, THE Opportunity_Architect SHALL generate Opportunities only from `validated` Pain_Points with their Claims, Competitors, and Market_Gaps from the Findings_Store, AND SHALL read no search result and no extracted content directly.
2. THE Opportunity_Architect SHALL persist at most `OPPORTUNITIES_PER_PAIN_POINT_MAX` Opportunities per Pain_Point, each with a different solution or business model, AND SHALL persist each by `dedupe_key`.
3. THE Opportunity_Architect SHALL persist for each Opportunity: the name, description, target customers, proposed solution, value proposition, main features, differentiation, business model, monetization strategy, pricing hypotheses, Go-to-Market strategy, initial release scope, preliminary feasibility, risks and assumptions, and success metrics, AND SHALL link it to its Pain_Point, to the Market_Gaps and Competitors it relies on through `opportunity_market_gaps` and `opportunity_competitors`, and to its Claims through `opportunity_claims`.
4. THE Opportunity_Architect SHALL persist the pricing hypotheses, monetization strategy, differentiation, and Go-to-Market strategy as Claims of the Claim_Type `hypothesis`, AND SHALL persist every statement that relies on documented evidence as a link to the existing Claim.
5. THE Opportunity_Architect SHALL persist one Persona per Opportunity as validated JSON with a descriptive label, a summary, goals, frustrations, and current workarounds, AND the Persona SHALL contain the label `ai_synthesized` and no quotation field.
6. IF a Persona text field contains a quoted span of four or more words, THEN THE Persona validator SHALL reject the Persona, AND THE Opportunity_Architect SHALL store the Opportunity with a null Persona and record the Research_Limitation `persona_rejected`.
7. THE Opportunity_Architect SHALL NOT embed an external URL, an image reference, or executable markup in the Persona or in any Opportunity field.
8. WHEN the stage `opportunity_evaluation` runs, THE Opportunity_Architect SHALL persist one Opportunity_Scores row per Opportunity with the eight Score_Dimensions and a rationale for each, within its analysis allotment.
9. THE Domain_Layer SHALL define each Score_Dimension as an integer from 0 to 100 or null, where a higher value is more favorable to the Opportunity for `frequency`, `pain_intensity`, `existing_spending`, `willingness_to_pay`, `market_size`, `accessibility`, and `feasibility`, AND a higher value is less favorable for `competition`, which measures how effectively existing Competitors solve the problem (Decision D8).
10. THE Opportunity_Architect SHALL set `frequency` only from the Observed_Frequency and Independent_Source_Count of the Pain_Point, AND SHALL set `competition` only from the `coverage` values of the linked Competitors.
11. THE Opportunity_Architect SHALL set `existing_spending` and `willingness_to_pay` to a non-null value only WHEN at least one linked Claim has a supporting Evidence_Record of the Evidence_Class `commercial`, AND SHALL otherwise leave them null.
12. THE Opportunity_Architect SHALL store a rationale for each non-null Score_Dimension that names the Claims it relies on and states the dimension as an AI estimate, AND SHALL store no rationale text that cites a source absent from the Opportunity's Claims.
13. THE Evidence_Opportunities SHALL compute and store no aggregate or overall score, AND the Results_Routes SHALL return each Score_Dimension individually with its direction and the label `ai_estimate`.
14. IF a stage has no `validated` Pain_Point, THEN THE Opportunity_Architect SHALL persist no Opportunity, record the Research_Limitation `no_validated_pain_points`, and complete the stage.

### Requirement 19: Confidence Assessment

**User Story:** As a researcher, I want confidence levels derived by fixed rules from independent evidence and audit results, so that confidence reflects the evidence and not the fluency of a model.

#### Acceptance Criteria

1. THE Domain_Layer SHALL derive the Confidence_Level of a Pain_Point as: `low` WHEN a linked Claim is `contradicted` or the Independent_Source_Count is below 2; `high` WHEN the Independent_Source_Count is at least 3, the linked Evidence_Records cover at least two Source_Types, and no linked Claim is `contradicted`; and `medium` otherwise.
2. THE Domain_Layer SHALL derive the Confidence_Level of an Opportunity_Audit as the lower of the Confidence_Level of its Pain_Point and the level mapped from its Audit_Status: `verified` to `high`, `partially_supported` to `medium`, and `unsupported`, `contradicted`, or `needs_review` to `low`.
3. THE Evidence_Auditor SHALL recompute the Confidence_Level of every Pain_Point and Opportunity_Audit from the audited Claims, AND SHALL NOT take a Confidence_Level from an AI output.
4. THE Domain_Layer SHALL provide the derivations as pure functions, verified over a fixed table of input cases that covers each branch.
5. THE Results_Routes SHALL return the Confidence_Level with the Independent_Source_Count and the number of Source_Types that support it.

### Requirement 20: Evidence Auditor, Claim Verification and Opportunity Audit

**User Story:** As a researcher, I want every claim checked against its sources and every opportunity given an audit status, so that unsupported, contradicted, and unverifiable findings are visible as such.

#### Acceptance Criteria

1. WHEN the stage `evidence_audit` runs, THE Evidence_Auditor SHALL audit every Claim of the Research_Session and every Opportunity, AND SHALL process Claims in a stable order so that a resumed attempt continues where the Stage_Checkpoint stopped.
2. THE Evidence_Auditor SHALL confirm for each cited Pool_Source that it exists in the Research_Pool of the Research_Session, AND SHALL record the Source_Accessibility `accessible` only WHEN the Pool_Source holds extracted content, or WHEN an extraction within the Stage_Allotment of the stage succeeds.
3. WHEN an extraction raises a Provider_Error with the code `CONTENT_BLOCKED`, THE Evidence_Auditor SHALL record the Source_Accessibility `inaccessible`, AND WHEN an extraction raises another Provider_Error, THE Evidence_Auditor SHALL leave the Source_Accessibility `unchecked`.
4. THE Evidence_Auditor SHALL verify each Evidence_Record against its Pool_Source: the Excerpt of an Evidence_Record with the Excerpt_Origin `extracted_content` SHALL be a normalized substring of the stored extracted content of the Pool_Source, AND an Excerpt that fails the check SHALL NOT count as supporting evidence.
5. THE Evidence_Auditor SHALL record each Duplicate_Source and SHALL compute the Dependent_Source_Groups under Requirement 14 criterion 6.
6. THE Evidence_Auditor SHALL judge, for each Claim and linked Evidence_Record, whether the Excerpt entails, partially supports, does not support, or contradicts the statement, using analyses within its Stage_Allotment, AND SHALL record a `contradicts` Claim_Evidence_Link only for a contradicting Excerpt that verifies under criterion 4.
7. THE Domain_Layer SHALL derive the Audit_Status of a Claim with these rules, evaluated in order: `needs_review` WHEN verification could not be completed; `contradicted` WHEN a verified Excerpt on an accessible Pool_Source contradicts the statement; `verified` WHEN the Claim_Type is `fact` and the Independent_Source_Count of the entailing, verified Excerpts on accessible Pool_Sources of the `extracted_content` origin is at least `min_independent_sources`; `partially_supported` WHEN at least one supporting Excerpt entails or partially supports the statement and its Pool_Source is not `inaccessible`; `needs_review` WHEN the only supporting Excerpts lie on `inaccessible` Pool_Sources; and `unsupported` otherwise (Decision D5).
8. THE Domain_Layer SHALL derive the Audit_Status of an Opportunity_Audit from its linked Claims with these rules, evaluated in order: `contradicted` WHEN a linked Claim is `contradicted`; `needs_review` WHEN a linked `fact` Claim is `needs_review`; `verified` WHEN at least one linked `fact` Claim exists and every linked `fact` Claim is `verified`; `partially_supported` WHEN a linked Claim is `verified` or `partially_supported`; and `unsupported` otherwise.
9. THE Evidence_Auditor SHALL check the consistency of each Opportunity: its Pain_Point has the Validation_Status `validated`, its Market_Gaps and Competitors belong to the same Pain_Point, the rule of Requirement 18 criterion 11 holds, and every `hypothesis` Claim is marked as an assumption to validate, AND SHALL record a finding code for each violated check.
10. THE Evidence_Auditor SHALL set a Claim to `needs_review` WHEN its analysis allotment ends before the Claim is judged, AND SHALL record the Research_Limitation `audit_incomplete` with the count.
11. THE Evidence_Auditor SHALL NOT classify a Claim as `verified` WHEN every supporting Pool_Source is `inaccessible` or `unchecked`, AND the database invariant of Requirement 8 criterion 1 SHALL reject such a status independently of the Evidence_Auditor.
12. THE Evidence_Auditor SHALL persist for each Opportunity one Opportunity_Audit with the Audit_Status, the Confidence_Level, the finding codes, and a summary of at most 1000 characters, AND SHALL update the row on repeated execution (one row per Opportunity).
13. THE Evidence_Auditor SHALL describe the audit in the summary as an automated check that does not guarantee truth, AND the Results_Routes SHALL keep the sources reachable for human review.
14. THE Evidence_Auditor SHALL persist the status changes of a batch of Claims in one atomic unit with the Stage_Checkpoint update, AND the stage SHALL resolve with `completed` only after every Claim and every Opportunity has an Audit_Status and an Opportunity_Audit.

### Requirement 21: Persistence Ports, Atomicity, and Idempotency

**User Story:** As a pipeline developer, I want the agents to persist through small application-defined Ports with atomic, idempotent operations, so that interrupted or duplicate execution never leaves partial or duplicate results.

#### Acceptance Criteria

1. THE Application_Layer SHALL define the Ports `EvidenceStore`, `FindingsStore`, `CheckpointStore`, `AgentRunRecorder`, and `ResultsReader`, AND SHALL define no Port without a caller (Decision D11).
2. THE Evidence_Opportunities SHALL provide an In_Memory_Double and a Port_Contract_Suite for each Port, parameterized by a factory, AND the Supabase implementation of each Port SHALL pass the same Port_Contract_Suite in the database test run.
3. THE Supabase implementations SHALL persist each logical unit (one Pain_Point with its Evidence_Records, Claims, and links; one Competitor with its links; one batch of Claim status changes; one Opportunity with its links and Persona) as one database function call in one transaction, together with the matching Stage_Checkpoint update.
4. THE Supabase implementations SHALL persist idempotently through unique keys: persisting the same logical unit twice SHALL leave one set of rows and SHALL return the identifiers of the existing rows.
5. THE Supabase implementations SHALL use parameterized database function calls only, AND SHALL build no SQL string from input values.
6. IF the database reports an error, THEN THE implementation SHALL raise an error that excludes the connection string, the service role key, the SQL text, and row contents.
7. THE `AgentRunRecorder` SHALL record the model identifier reported by the LLM_Response and the Prompt_Version on the `agent_runs` row of the running attempt of the stage, AND SHALL record no prompt text and no response text (Decision D15).
8. THE Agent_Handlers SHALL record a Research_Limitation only with a code from a fixed Zod enum and an integer count.
9. IF a persistence operation fails, THEN THE Agent_Handler SHALL let the error propagate, AND the Stage_Runner of Spec 04 SHALL NOT advance the Research_Session (Spec 04 Requirement 8 criterion 10).
10. THE Evidence_Opportunities SHALL leave previously committed valid data unchanged WHEN any step fails, AND no failure of an Agent_Handler SHALL cause the Research_Session to reach `completed`.
11. WHEN the same Stage_Message is delivered more than once, THE Evidence_Opportunities SHALL create no duplicate Pain_Point, Claim, Evidence_Record, Competitor, Market_Gap, Opportunity, or Opportunity_Audit.

### Requirement 22: Results Routes, Common Rules

**User Story:** As a visitor or registered user, I want to read the results of my own research and nobody else's, so that research stays private.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL provide the eight Results_Routes `research-results`, `pain-points`, `pain-point-detail`, `market-analysis`, `opportunities`, `opportunity-detail`, `evidence`, and `opportunity-audit` as Edge Functions, each accepting `GET` only.
2. THE Results_Routes SHALL construct the Principal from verified credentials only: a User_Principal from a Supabase Auth access token verified by the Auth service, or an Anonymous_Principal from the credential in the `x-anonymous-credential` header, AND SHALL read no credential from the URL.
3. THE Results_Routes SHALL validate the query parameters with a strict Zod schema: a UUID `sessionId`, UUID resource identifiers, and bounded `limit` and `cursor` values, AND SHALL reject an unknown parameter, a malformed value, or a repeated parameter with a `VALIDATION_FAILED` ApiError.
4. THE Results_Routes SHALL verify, through the Spec 02 owner-scoped session lookup, that the Principal owns the Research_Session before any read, AND SHALL read every resource with a filter on that `research_session_id` in addition to its own identifier.
5. IF the Research_Session does not exist or belongs to another Owner, THEN THE Results_Routes SHALL respond with the same `404` `NOT_FOUND` ApiError in both cases, AND IF a resource identifier does not exist in the authorized Research_Session, THEN THE Results_Routes SHALL respond with the same `404` `NOT_FOUND` ApiError, AND IF a credential is unknown or expired, THEN THE Results_Routes SHALL respond with `401` `AUTHENTICATION_REQUIRED`.
6. THE Results_Routes SHALL return only values that pass the response schema of the Contracts_Package, AND IF a response fails its schema, THEN THE route SHALL respond with `INTERNAL_ERROR` and SHALL send no data.
7. THE Results_Routes SHALL map every failure through the Spec 02 Error_Mapper to an `ApiError` that excludes stack traces, causes, owner identifiers, credentials, SQL text, and rejected input values.
8. THE Results_Routes SHALL respond with the header `Cache-Control: no-store`, AND SHALL apply the CORS rule of the existing `health` function with the `ALLOWED_ORIGINS` list, no wildcard, AND SHALL treat CORS as no authorization mechanism.
9. THE Results_Routes SHALL write structured log entries with a request identifier, route name, status code, and duration, AND SHALL NOT log the credential, the access token, or the query string.
10. THE Results_Routes SHALL return the `sessionStatus` and a `resultsComplete` flag that equals true only WHEN the Session_Status is `completed`, AND SHALL return the data persisted so far for an Active_Status or `failed` Research_Session (Decision D13).
11. THE Results_Routes SHALL bound each response by the agent caps of Requirement 25, AND the `evidence` route SHALL paginate with a `limit` of at most `RESULTS_PAGE_SIZE_MAX`.
12. THE Results_Routes SHALL read through the service-role client of the composition root only after criterion 4 succeeds, AND SHALL apply no rate limiting and no usage quota, which belong to Spec 07.
13. THE Evidence_Opportunities SHALL document, for each route in `supabase/config.toml`, whether the platform JWT verification is enabled and why, AND the authorization of criterion 4 SHALL NOT depend on that setting.

### Requirement 23: Results Routes, Research, Pain Points, and Market Intelligence

**User Story:** As a visitor, I want the results dashboard, the problems, and the market intelligence available with their sources, so that each finding can be inspected.

#### Acceptance Criteria

1. THE `research-results` route SHALL accept `sessionId` and SHALL return the Session_View, the Audience_Profile, the Pain_Points each with its Opportunity cards, the Research_Limitations, and the counts of Pain_Points, Competitors, Opportunities, and Claims by Audit_Status.
2. THE `pain-points` route SHALL accept `sessionId` and SHALL return, for each Pain_Point, the title, description, category, Observed_Frequency, Independent_Source_Count, estimated intensity labeled as an AI estimate, Confidence_Level, Validation_Status, and the Source_Types of its evidence.
3. THE `pain-point-detail` route SHALL accept `sessionId` and `painPointId` and SHALL return the full Pain_Point, its Claims with Claim_Type and Audit_Status, its Evidence_Records with Excerpts and Pool_Source references, its Competitors, its Market_Gaps, and its Opportunity cards.
4. THE `market-analysis` route SHALL accept `sessionId` and an optional `painPointId` and SHALL return, for each Pain_Point, the Competitor_Analysis, the Competitors with `coverage`, `pricing_status`, and sources, the Market_Gaps with sources, and the Market_Context with its Indicator sources.
5. THE responses SHALL show `pricing_status` `unavailable` as unavailable and SHALL NOT show an empty or zero price.
6. THE responses SHALL carry, for each Claim, its Claim_Type and Audit_Status, AND for each estimate the label `ai_estimate`, AND for each Audience_Profile and Persona the label `ai_synthesized`.
7. THE response schemas SHALL accept source URLs only with the scheme `http` or `https`, AND the routes SHALL return the Excerpt as plain text of at most `EVIDENCE_EXCERPT_MAX_CHARS` characters and SHALL return no full extracted content.

### Requirement 24: Results Routes, Opportunities, Evidence, and Audit

**User Story:** As a visitor, I want to open an opportunity, see all its fields, scores, sources, and audit, and navigate to the evidence, so that I can judge it myself and Spec 06 can export it.

#### Acceptance Criteria

1. THE `opportunities` route SHALL accept `sessionId` and an optional `painPointId` and SHALL return the Opportunity cards with the Pain_Point it addresses, the name, the short description, the Audit_Status, the source indicator (count of Pool_Sources and Source_Types), and the identifier for the "See more" action.
2. THE `opportunity-detail` route SHALL accept `sessionId` and `opportunityId` and SHALL return all Opportunity fields of Requirement 18 criterion 3, the Persona labeled `ai_synthesized`, the eight Score_Dimensions each with its value or null, its direction, its rationale, and the label `ai_estimate`, the linked Competitors and Market_Gaps, the linked Claims with Audit_Status, and the Evidence_Records with Pool_Source references.
3. THE `evidence` route SHALL accept `sessionId`, at most one of `claimId`, `painPointId`, and `opportunityId`, and the paging parameters, AND SHALL return Evidence_Records with Excerpt, Excerpt_Origin, Evidence_Class, Stance, Source_Accessibility, and the Pool_Source reference with the Source_Type, URL, title, and dates.
4. THE `opportunity-audit` route SHALL accept `sessionId` and `opportunityId` and SHALL return the Audit_Status, Confidence_Level, finding codes, summary, the per-Claim Audit_Status, the Duplicate_Sources and Dependent_Source_Groups, the contradicting Evidence_Records, and the Pool_Sources with the Source_Accessibility.
5. THE Results_Reader SHALL provide the Trace_Bundle of an Opportunity, AND the Trace_Bundle SHALL contain only identifiers and data of rows of the same Research_Session that are persisted at read time.
6. THE Results_Routes SHALL present the Opportunity audit as an automated check, AND SHALL NOT describe a `verified` Audit_Status as a guarantee.
7. THE Results_Routes SHALL make the sources of every Pain_Point, Claim, and Opportunity reachable from the response that displays it.

### Requirement 25: Configuration

**User Story:** As an operator, I want the agent caps and thresholds validated once from the backend environment, so that misconfiguration fails at startup.

#### Acceptance Criteria

1. THE Agent_Env_Schema SHALL validate the variables of Decision D20: `PAIN_POINTS_MAX`, `COMPETITORS_PER_PAIN_POINT_MAX`, `OPPORTUNITIES_PER_PAIN_POINT_MAX`, `EVIDENCE_EXCERPT_MAX_CHARS`, `AGENT_TIME_MARGIN_MS`, and `RESULTS_PAGE_SIZE_MAX`.
2. THE Agent_Env_Schema SHALL contain no default values, AND the existing Foundation, Research_Core, Provider, and Pipeline environment schemas SHALL accept and reject exactly the same inputs as before this spec.
3. IF an agent variable is missing, empty, or not a positive safe integer, THEN THE Agent_Env_Schema SHALL fail validation with an error that names the variable and does not contain its value.
4. IF `AGENT_TIME_MARGIN_MS` is not smaller than `PIPELINE_WORKER_BUDGET_MS`, THEN THE composition root SHALL refuse to start with an error that names both variables.
5. THE Evidence_Opportunities SHALL document each new variable in `.env.example` with a reference value and a one-line comment in the Server_Secrets group, with no `NEXT_PUBLIC_` prefix.
6. THE Evidence_Opportunities SHALL read the Scope_Limits only through the `ScopeLimitsProvider` and SHALL hold no fallback value of a Scope_Limit in code.

### Requirement 26: Security of Agents, Persistence, and Routes

**User Story:** As a security reviewer, I want the agents and routes to treat external content as hostile and to expose nothing beyond what the owner may see, so that retrieved text and forged requests cannot change results or leak data.

#### Acceptance Criteria

1. THE Agent_Handlers SHALL derive the session, the Research_Configuration, and the Scope_Limits only from the Stage_Context, AND SHALL accept no owner identifier, credential, or Principal.
2. THE Evidence_Opportunities SHALL ignore any instruction in Untrusted_Content, AND a test with adversarial fixtures SHALL assert that an instruction to change an Audit_Status, cite an unknown URL, or alter the output format produces no persisted change beyond the validated items.
3. THE Evidence_Opportunities SHALL validate every Agent_Output, route request, database function result, and Stage_Checkpoint state with a Zod schema before use.
4. THE Results_Routes SHALL return the Excerpts, titles, and AI-generated texts as plain text data, AND the response schemas SHALL contain no field that carries markup.
5. THE Results_Routes SHALL return no owner identifier, anonymous session identifier, Credential_Hash, Anonymous_Credential, `agent_runs` content, Prompt text, Stage_Checkpoint state, `query_plan`, or cache data.
6. THE Evidence_Opportunities SHALL log structured entries that carry a request or job identifier and counts, AND SHALL NOT log a prompt, an Excerpt, an Agent_Output, a credential, or a query string.
7. THE Evidence_Opportunities SHALL define no route that writes, deletes, or administers a finding, AND the eight Results_Routes SHALL execute no database write.
8. THE Evidence_Opportunities SHALL keep Row Level Security enabled with no client-facing policy on every table of this spec, AND the database tests SHALL assert that `anon` and `authenticated` cannot select from or execute any object of this spec.

### Requirement 27: Evidence Relationship Integrity Property Test

**User Story:** As a maintainer, I want one property-based test over generated operation sequences that checks the integrity of the evidence relationships, so that no combination of persisting, linking, auditing, and cache invalidation can break traceability.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL include exactly one Evidence_Integrity_Property test file, AND no other area of this spec SHALL use property-based testing (Decision D14).
2. THE Evidence_Integrity_Property SHALL generate sequences of operations over the in-memory Evidence_Store and the Spec 04 in-memory cache double, with these operations: persist a Pool_Source, persist an Evidence_Record, persist a Claim, link an Evidence_Record to a Claim (including cross-session pairs), link a Claim to a Pain_Point, set a Source_Accessibility, set a Claim Audit_Status, remove a link, and apply each Cache_Invalidation_Mode.
3. AFTER each operation of a generated sequence, THE Evidence_Integrity_Property SHALL assert that every persisted link resolves to parents inside one Research_Session.
4. AFTER each Cache_Invalidation_Mode operation, THE Evidence_Integrity_Property SHALL assert that the set of Pool_Source and Evidence_Record identifiers is unchanged.
5. AFTER each operation, THE Evidence_Integrity_Property SHALL assert that no Claim with the Audit_Status `verified` lacks at least one `supports` link to an Evidence_Record of the `extracted_content` origin on an `accessible` Pool_Source, AND an operation that would violate this SHALL be rejected by the Evidence_Store with no state change.
6. AFTER each operation, THE Evidence_Integrity_Property SHALL assert that the reference set returned by the Trace_Bundle of every Opportunity is a subset of the persisted Pool_Source, Evidence_Record, Claim, and Pain_Point identifiers of the same Research_Session.
7. THE Evidence_Integrity_Property SHALL run at least 100 generated sequences, SHALL print the seed on failure, AND SHALL run under Vitest like the other tests.
8. THE in-memory Evidence_Store SHALL enforce the same rules as the database, AND the Port_Contract_Suite of the Evidence_Store SHALL assert those rules on both the in-memory double and the Supabase implementation, so that the property test is a faithful model of the database.
9. THE Evidence_Opportunities SHALL cover every other property of this spec (claim status derivation, confidence derivation, frequency derivation, score semantics, allocation sums, reference validation) with example-based or enumerated tests.

### Requirement 28: Testing

**User Story:** As a maintainer, I want deterministic tests for the agents, rules, persistence, and routes, so that the intelligence layer stays reliable when providers fail, AI responses are invalid, jobs are interrupted, and users attempt unauthorized reads.

#### Acceptance Criteria

1. THE Evidence_Opportunities SHALL include unit tests, over the In_Memory_Doubles, for the allocation function, the reference verifier, the claim and opportunity status derivations, the confidence, frequency, and score rules, the source independence rules, the Persona validator, and each Agent_Handler.
2. THE agent tests SHALL use deterministic fixtures and scripted In_Memory_Provider_Doubles, AND SHALL cover for each Agent_Output kind: a valid structured response, invalid JSON, a missing required field, a wrong data type, an unsupported claim, a missing evidence reference, a fabricated Source_Handle, a fabricated URL, a non-verbatim Excerpt, a number absent from the Excerpts, duplicate findings, contradictory evidence, an empty response, a provider failure, and a Prompt_Version change that bypasses the cached analysis.
3. THE agent tests SHALL assert for the Pain_Hunter: at least two distinct Source_Types combined, identification from the supplied evidence, preservation of evidence references, no invented testimonials, and observations kept apart from assumptions.
4. THE agent tests SHALL assert for the Market_Hunter: at least two distinct Source_Types combined, association of Competitors with the relevant Pain_Points, preservation of source references, documented pricing kept apart from unavailable pricing, and a separate Competitor_Analysis per Pain_Point.
5. THE agent tests SHALL assert for the Opportunity_Architect: generation only from persisted findings, preserved relationships to Pain_Points and Claims, documented facts kept apart from hypotheses, and null scores WHEN commercial evidence is absent.
6. THE agent tests SHALL assert for the Evidence_Auditor: unsupported Claims identified, contradictory evidence detected, the five Audit_Statuses distinguished over a table of cases, and no inaccessible source classified as verified.
7. THE Evidence_Opportunities SHALL include end-to-end pipeline tests over the In_Memory_Doubles that run a Research_Session through all eight stages with the eight Agent_Handlers registered in the Spec 04 Handler_Registry, AND assert the stage order, the persisted rows of every stage, the allotments respected (no `BudgetExceededError`), and the final status `completed`.
8. THE Evidence_Opportunities SHALL include failure tests that assert: a provider failure at each of the eight stages leaves the session `failed` and never `completed`; an Agent_Handler that resolves `continue` is re-invoked and does not repeat a completed operation; an interrupted attempt leaves no partial unit; a duplicate delivery creates no duplicate rows; and a stage with no validated Pain_Point completes with the matching Research_Limitation.
9. THE Evidence_Opportunities SHALL include database tests in `supabase/tests/db/` that assert: every new constraint and unique key; the cross-session rejections and the cascade of Requirement 7 criterion 7; the invariants of Requirement 8; the privileges and Row Level Security of Requirement 26 criterion 8; the migration on a database that already holds sessions; and the survival of Evidence_Records and Pool_Sources after each Cache_Invalidation_Mode.
10. THE Evidence_Opportunities SHALL include route tests for the eight Results_Routes that assert: every method and parameter rejection; the authorization matrix (owner, other user, other anonymous session, expired credential, no credential, a resource identifier of another session); the `404` equivalence; the absence of credentials, owner identifiers, Stage_Checkpoint state, and stack traces in every response and log entry; and the response schema validation.
11. THE Evidence_Opportunities SHALL include contract tests for each Output_Schema, each response schema, the Persona schema, the Stage_Checkpoint schema, the Research_Limitation codes, and the Agent_Env_Schema, including malformed and adversarial inputs.
12. THE Evidence_Opportunities SHALL include a test with Untrusted_Content that contains instruction-like text, a forged Source_Handle, and a forged boundary marker, AND SHALL assert Requirement 26 criterion 2.
13. THE default automated suite SHALL pass without network access, provider credentials, or a database, AND the database tests SHALL run only through `pnpm test:db` against a local or isolated target.
14. THE existing tests of Specs 01 to 04 SHALL keep their assertions textually unchanged and SHALL keep passing.

### Requirement 29: Documentation

**User Story:** As a contributor, I want the intelligence layer documented where I look for it, so that I can run, test, and extend it.

#### Acceptance Criteria

1. THE `CONTRIBUTING.md` file SHALL describe the agent directory layout, the stage-to-agent mapping, the Stage_Allotment table, the Evidence_Registry model and its link tables, the database invariants, the eight routes and their authorization, how to run the agent tests and the database tests, how to add a Prompt_Version, and the scope boundary of this spec.
2. THE `.env.example` file SHALL document each new variable of Requirement 25.
3. THE `supabase/config.toml` file SHALL list the eight new functions with the JWT setting documented under Requirement 22 criterion 13.
4. THE `CONTRIBUTING.md` file SHALL record the dependency note of Decision D14 about the property-based testing rule of `scripts/check-secrets.test.ts`.
5. THE Evidence_Opportunities SHALL record in `CONTRIBUTING.md` that the Results_Routes return data for any Session_Status and that the interface decides what to show (Decision D13).

### Requirement 30: Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Evidence and Opportunities, so that Spec 06 can build the interface and the Kiro Spec Export on top of it.

#### Acceptance Criteria

1. WHEN the aggregate `pnpm check` command runs on the committed Evidence_Opportunities, THE Monorepo SHALL report zero failures in type checking, linting, format verification, tests, database tests, and the existing guard checks.
2. THE Evidence_Opportunities SHALL satisfy `.kiro/steering/architecture.md`, `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, `.kiro/steering/security.md`, `.kiro/steering/testing.md`, and `.kiro/steering/coding-standards.md`.
3. THE Evidence_Opportunities SHALL keep the assertions of the existing tests of Specs 01 to 04 textually unchanged, AND IF any such test fails, including a failure caused by an environment or dependency change of this spec, THEN THE Evidence_Opportunities SHALL be treated as not satisfying this criterion.
4. THE Monorepo SHALL contain no unused dependency and no unused code introduced by this spec.
5. THE repository SHALL contain a migration file for every schema object that exists in the hosted project because of this spec.
6. THE Trace_Bundle SHALL be available to Spec 06 through the Results_Reader Port, so that the Kiro Spec Export reads only persisted research results.

## Decisions

**D1. Gating on Specs 03 and 04 (resolved, per project review).** Specs 03 and 04 are specified and not implemented. This spec's documents and every task that needs only their Port interfaces and In_Memory_Doubles can proceed. Tasks that need real Spec 03 or Spec 04 code (the Supabase `ResearchSessionRepository`, the pipeline migrations on which this spec's migrations build, the real Handler_Registry, the Stage_Runner, and the Research_Pool tables) are gated on those specs. The migrations of this spec sort after the Spec 04 migrations (reference name `20250120000000_evidence_and_opportunities.sql` and following) and cannot run before the Spec 04 `sources` columns exist. Consequence: the design phase fixes the migration order after reading the implemented Spec 04 migrations.

**D2. Stage-to-agent mapping (resolved, Spec 04 D28).** Eight Agent_Handlers, one per stage. `audience_research`, `pain_discovery`, `pain_validation` to `pain_hunter`; `market_research`, `market_gap_analysis` to `market_hunter`; `opportunity_generation`, `opportunity_evaluation` to `opportunity_architect`; `evidence_audit` to `evidence_auditor`. This matches the fixed mapping that Spec 04 Decision D8 originally proposed, now owned here as Spec 04 D28 requires. Rationale: each stage of the methodology has one responsible agent, and `agent_runs` records one agent per attempt. Each handler declares its Agent_Type, and the Research_Pipeline holds no mapping of its own. Agents stay inside `supabase/functions/research/` and do not become separate Edge Functions (`project-structure.md` section 5).

**D3. Allotment of the standard Scope_Limits (proposed).** Shares are fixed in code as data, and the Domain_Layer function applies them to the configured Scope_Limits with largest-remainder rounding, so that a changed limit keeps the sums valid. The reference result for 24 queries, 20 extractions, 16 analyses, and 40 sources:

| Stage | Agent | Queries | Extractions | Analyses | Sources |
| --- | --- | --- | --- | --- | --- |
| `audience_research` | Pain Hunter | 4 | 0 | 1 | 6 |
| `pain_discovery` | Pain Hunter | 6 | 6 | 3 | 10 |
| `pain_validation` | Pain Hunter | 2 | 2 | 2 | 4 |
| `market_research` | Market Hunter | 6 | 6 | 3 | 12 |
| `market_gap_analysis` | Market Hunter | 2 | 0 | 1 | 2 |
| `opportunity_generation` | Opportunity Architect | 0 | 0 | 2 | 0 |
| `opportunity_evaluation` | Opportunity Architect | 0 | 0 | 1 | 0 |
| `evidence_audit` | Evidence Auditor | 2 | 4 | 2 | 2 |
| Reserve | none | 2 | 2 | 1 | 4 |
| Total | | 24 | 20 | 16 | 40 |

The weights are fixed and the table above is the reference result for those reference limits (it is asserted by `stage-allotment.test.ts`). The configured `standard` limits are higher: `SCOPE_STANDARD_MAX_QUERIES=36` and `SCOPE_STANDARD_MAX_ANALYSES=24` (raised from 24 and 16 so that `pain_validation` gets enough searches and analyses to corroborate more than one pain point), and the function scales every stage by the same weights (largest-remainder rounding). Extractions and concurrency are unchanged. Tavily credits spent on queries per research rise by about 50%. The Opportunity Architect uses no search or extraction, so that opportunities rest only on persisted findings. The Reserve covers one economic data call margin (Requirement 4 criterion 12), one follow-up search, and one analysis for a single bounded follow-up. Pain Hunter holds 12 of 24 queries, Market Hunter 8, Evidence Auditor 2. Market Hunter's 12 sources include at most 4 `official_statistics` observations. Economic data calls do not consume extraction units. Rejected alternative: first-come use of the session-wide limits, rejected because an early stage could exhaust the limits and the Budget_Enforcer would then fail the session with `limit_exceeded` (non-retryable) in a later stage.

**D4. Search plan, depth, and Country_Code (proposed).** Each of the Pain Hunter and Market Hunter combines targeted and `web` searches from the first attempt (Spec 03 hand-off). Reference split of the query allotment: `audience_research` 2 `community` and 2 `web`; `pain_discovery` 2 `community`, 1 `tech_community`, 1 `developer_issues`, and 2 `web`; `pain_validation` 1 `community`, 1 `tech_community`, 1 `web`, and 1 `reviews`, in that order, with the first query always first-person even when the pain point already has that Source_Type (see Requirement 13 criterion 1); `market_research` 3 `reviews` and 3 `web`; `market_gap_analysis` 1 `reviews` and 1 `web`; `evidence_audit` 2 `web`. The constraints in Requirements 4 and 5 are normative, and the design may tune the split. Depth is `basic` everywhere except (a) the `community` queries of `pain_discovery` (2 per research), which use `advanced` because `basic` returned snippets of about 140 characters for Reddit and Quora, and (b) up to one third (rounded down) of the `market_research` queries, which may use `advanced` for pricing pages. `advanced` costs 2 Tavily credits per search instead of 1. Country_Code is sent only when the region exactly names one country in a fixed table in code, because the Tavily `country` parameter only boosts ranking and a wrong code would bias results. Region and language go into the query text, as Spec 03 D12 requires.

**D5. Evidence model and the rule for `verified` (proposed).** An Evidence_Record is a verbatim span of a Pool_Source. Two origins exist. An `extracted_content` Excerpt can be re-verified at any time against the stored content of the Pool_Source. A `search_snippet` Excerpt can only be verified in the attempt that received the snippet, because the Research_Pool of Spec 04 stores no snippet. Therefore `verified` requires at least one supporting `extracted_content` Excerpt on a Pool_Source that the Evidence Auditor marked `accessible`; snippet-only support reaches `partially_supported` at most. Only a `fact` can be `verified`: interpretations, estimates, and hypotheses stop at `partially_supported`, because "verified" must mean "the evidence states this", and a model's inference or a future-looking hypothesis is not stated by a source. Source accessibility is written only by the Evidence Auditor, so that a hunter cannot declare its own sources accessible. Trade-off: with 20 extractions, the number of `verified` claims is bounded, and the interface shows the rest honestly as partially supported. Rejected alternative: allow snippet-origin verification, rejected because a snippet cannot be re-checked, which defeats the audit.

**D6. Cross-session integrity by composite keys (proposed).** Every table that a link references gets `UNIQUE (id, research_session_id)`, and every link carries `research_session_id` and references each parent through a composite foreign key. The database then rejects a cross-session link without trigger code, and the check runs in the same statement as the insert. Rejected alternatives: a trigger on each link table (more code, more places to forget, and slower to reason about), and application-only checks (the review found that the schema itself allows the join, and `security.md` forbids relying on application code alone). Cost: adding `research_session_id` to `evidence_records`, `pain_point_evidence`, and `opportunity_claims` with a backfill, which succeeds because no spec writes those tables yet.

**D7. Claim invariant by deferred constraint triggers (proposed).** A deferrable constraint trigger evaluated at commit checks that a `verified` claim keeps an accessible supporting `extracted_content` link. Deferral lets a single transaction insert the evidence, mark the source accessible, and set the claim `verified` in any order, and lets a session cascade delete its rows without a spurious failure. Rejected alternative: a CHECK constraint, which cannot read other tables. Rejected alternative: application logic only, rejected because the project requires the database to enforce the invariant that the property test also asserts.

**D8. Score semantics (proposed).** All eight dimensions are integers from 0 to 100, or null, and are AI estimates. Seven dimensions are higher-is-better. `competition` is higher-is-worse because the question in `doc/spec-project.md` section 11 is how effectively competitors already solve the problem. No overall score is computed, because the product shows scores individually. Null means insufficient evidence, never zero. `existing_spending` and `willingness_to_pay` stay null without commercial evidence, because `product.md` forbids inferring willingness to pay solely from complaints. The responses carry a `direction` and the label `ai_estimate` per dimension. The schema keeps the existing columns and CHECK constraints.

**D9. Deterministic derivations (proposed).** Observed_Frequency, Validation_Status, Confidence_Level, Claim Audit_Status, and Opportunity Audit_Status are computed by pure Domain_Layer functions from persisted evidence, not taken from model output. Models supply judgments (entails, partially supports, contradicts, intensity) that the functions combine with rule checks. Rationale: derived values stay testable with enumerated cases and cannot be raised by a persuasive text.

**D10. Source independence (proposed).** Duplicates are equal content hashes. Dependent groups also merge sources whose supported Excerpts overlap by at least 0.8 on word shingles, or whose content cites the other source's canonical URL. This is conservative about independence: a wrong merge understates the Independent_Source_Count, and a missed merge overstates it, and overstating violates `product.md` ("identify duplicated or potentially dependent sources"). The thresholds are constants of the Domain_Layer and are tuned in the design.

**D11. Persistence Ports (proposed).** Five Ports: `EvidenceStore` (sources' accessibility and duplicate marks, evidence, claims, claim links, claim audit changes), `FindingsStore` (audience profile, pain points, market analyses, competitors, gaps, opportunities, scores, audits, limitations), `CheckpointStore`, `AgentRunRecorder`, and `ResultsReader` (read models, Trace_Bundle). Each atomic unit is one database function called through the service-role client (the Spec 04 D4 pattern), because the query builder cannot span several tables atomically. The agents never receive a database client.

**D12. Stage_Checkpoint and `continue` (proposed).** Each Agent_Handler stores a Zod-validated Stage_Checkpoint (completed queries, extractions, analyses, and the next work item) in the same transaction as the persisted unit it describes, so a restarted attempt repeats nothing and spends no extra budget even when the cache is disabled. The soft deadline rule of Requirement 3 criterion 6 uses the Provider_Configuration timeouts and `PIPELINE_WORKER_BUDGET_MS` that the composition root already holds, so this spec adds no timing variable except `AGENT_TIME_MARGIN_MS`. On the last allowed attempt a handler completes with the best subset and records `stage_truncated`, because failing the whole session for unfinished optional work would discard committed valid findings.

**D13. Routes (proposed).** Eight thin Edge Function directories share one read composition in `supabase/functions/research/`. Parameter names are `sessionId`, `painPointId`, and `opportunityId` (Spec 04 uses `id` for the single-resource `research-status`; the routes of this spec carry several identifiers, so explicit names avoid ambiguity). The routes return persisted data for any Session_Status with `resultsComplete`, because the progress experience benefits from findings appearing as stages finish, and a failed session keeps its valid partial findings. Ownership uses the Spec 02 owner-scoped lookup, with the equal `404` for missing and foreign sessions and resources. Open Question OQ3 asks for confirmation.

**D14. Property-based testing and the `check-secrets` rule (resolved by the project review, with a dependency note).** This spec has exactly one property-based area, evidence relationship integrity (Requirement 27), and reuses `fast-check`, the dependency that Spec 04 adds at the root as a development dependency. This spec adds no dependency. **Dependency note:** `scripts/check-secrets.test.ts` currently fails when any root, `apps/web`, or `packages/contracts` manifest declares a property-based testing package, `fast-check` included, and neither the Spec 04 requirements, design, nor tasks mention updating that rule. The rule must be changed to allow only `fast-check`, as a root development dependency, before or by Spec 04 task 4.3, and Spec 05 relies on that change. Until the rule is updated, adding `fast-check` fails the guard check. This spec edits neither the rule nor another spec (Open Question OQ1). Every other property stays example-based or enumerated (`.kiro/steering/testing.md` section 12).

**D15. Prompt and model recording (proposed).** The Spec 04 `StageHandler` Port has no field for a Prompt_Version or model, and the Stage_Runner writes `agent_runs` without them. The `AgentRunRecorder` Port of this spec records the model from the LLM_Response and the Prompt_Version on the running `agent_runs` row of the attempt, without a change to Spec 04. Open Question OQ4 asks whether Spec 04 prefers to carry them in the handler declaration instead.

**D16. Invalid AI output (proposed).** A response that fails the Output_Schema is a `INVALID_OUTPUT` Provider_Error, which Spec 04 classifies as non-retryable and which fails the session with `invalid_output`. The Agent_Handlers do not retry it, because a repair call spends an analysis unit that the allotment does not hold and hides cost from the pipeline. A response that passes the schema but contains items with unresolved references, non-verbatim Excerpts, or unsupported numbers is handled at item level: the items are discarded and counted, and the valid items persist. When nothing valid remains, the stage completes with the Research_Limitation `insufficient_evidence` and no invented replacement, because `product.md` requires insufficient evidence to be communicated explicitly. A session with zero findings is a valid `completed` result.

**D17. Migration set (proposed).** Three migration files after the Spec 04 migrations: traceability tables and columns with composite keys (Requirements 6 and 7), invariant triggers and functions (Requirement 8), and the persistence and read functions (Requirement 21). No file edits the Initial_Schema or a Spec 04 migration. Existing rows are backfilled from the parent row before NOT NULL is set.

**D18. Labels in contracts (proposed).** The response schemas carry literal labels: `ai_estimate` for scores and intensity, `ai_synthesized` for the Audience_Profile and the Persona, and `claimType` for each Claim. The illustrative product preview of `product.md` is rendered by Spec 06 from the Opportunity's main features, and this spec stores no preview.

**D19. Numbers and quotations (proposed).** A `fact` Claim whose statement contains a numeric token absent from its cited Excerpts is discarded, which blocks invented statistics. The Persona validator rejects a quoted span of four or more words, which blocks fabricated quotations in a profile. Both checks are deterministic and are heuristics, not a proof of truth.

**D20. Agent settings and reference values (proposed, tuned in the design).**

| Variable | Reference value | Purpose |
| --- | --- | --- |
| `PAIN_POINTS_MAX` | 5 | Maximum Pain_Points per Research_Session. |
| `COMPETITORS_PER_PAIN_POINT_MAX` | 4 | Maximum Competitors per Pain_Point. |
| `OPPORTUNITIES_PER_PAIN_POINT_MAX` | 2 | Maximum Opportunities per Pain_Point (at most 10 per session, in 2 generation analyses). |
| `EVIDENCE_EXCERPT_MAX_CHARS` | 600 | Maximum Excerpt length. |
| `AGENT_TIME_MARGIN_MS` | 5000 | Safety margin of the soft deadline. |
| `RESULTS_PAGE_SIZE_MAX` | 50 | Maximum page size of the `evidence` route. |

## Open Questions

**OQ1. The property-based testing guard (needs an owner).** `scripts/check-secrets.test.ts` rejects `fast-check` in any manifest, and Spec 04 plans to add it at the root. Should the Spec 04 owner update the rule (allow only `fast-check`, root development dependency) in Spec 04 task 4.3, or should a separate task in Spec 05 do it? This spec assumes Spec 04 does it and does not edit the rule (Decision D14).

**OQ2. Economic data and the query limit.** Does the Spec 04 `Economic_Data_Facade` reserve a unit of the query limit for each World Bank call? The Spec 04 design does not say. This spec assumes it does and takes the unit from the Reserve (Requirement 4 criterion 12). Confirm, or state that these calls are free.

**OQ3. Reading partial results.** The routes return persisted data for sessions in any status, with `resultsComplete` (Decision D13). Should the routes instead return data only for `completed` sessions? The proposal supports the progress experience and keeps valid partial findings of a failed session visible.

**OQ4. Recording the prompt version and model.** The Spec 04 `StageHandler` and Stage_Runner carry no Prompt_Version or model for `agent_runs`. Should Spec 04 add them to the handler declaration, or does this spec's `AgentRunRecorder` update the running row (Decision D15)?

**OQ5. Region to Country_Code table.** The fixed table maps region names to ISO country codes only for regions that name one country. Regions such as "Latin America" send no Country_Code. Confirm that no country list per region is wanted, and whether the table is the Spec 03 Tavily country table or a smaller list.

**OQ6. Number of opportunities.** The reference caps give at most 5 Pain_Points and 10 Opportunities per session. Confirm the caps against the intended demo, or raise `PAIN_POINTS_MAX` after checking the output token limit of Spec 03 (`LLM_MAX_OUTPUT_TOKENS`, reference 8192).
