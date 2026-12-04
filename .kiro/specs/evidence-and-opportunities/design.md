# Design Document

## Overview

Evidence and Opportunities (Spec 05) is the intelligence layer. It turns the sources that the Research Pipeline collects into evidence-backed problems, competitor and market-gap intelligence, opportunities, and audited claims. It adds, inside the existing Research_Core at `supabase/functions/research/`:

- Eight Agent_Handlers, one per Research_Stage, implementing the four agents (Pain Hunter, Market Hunter, Opportunity Architect, Evidence Auditor) against the Spec 04 `StageHandler` Port, with versioned prompts and strict Zod Output_Schemas (Requirements 3, 9, 11 to 20).
- Pure Domain_Layer rules: allocation of the Scope_Limits, excerpt and reference verification, source independence, claim and opportunity status derivation, confidence, frequency, score semantics, and the Persona validator (Requirements 4, 10, 13, 14, 18, 19, 20).
- Five persistence and read Ports (`EvidenceStore`, `FindingsStore`, `CheckpointStore`, `AgentRunRecorder`, `ResultsReader`), each with a Supabase implementation, an In_Memory_Double, and a Port_Contract_Suite (Requirement 21).
- Three migrations that add the traceability tables, enforce cross-session integrity with composite keys, enforce the `verified` claim invariant with deferred constraint triggers, and define the atomic persistence and read functions (Requirements 6, 7, 8).
- Eight read-only Edge Function routes that serve the persisted results to the owner of a Research_Session (Requirements 22 to 24).
- An `AgentEnvSchema` and response contracts in `packages/contracts` (Requirements 23, 24, 25).
- The one property-based test of this spec: evidence relationship integrity, written with the `fast-check` dependency that Spec 04 adds (Requirement 27, Decision D14).

It adds no runtime dependency, no development dependency, no workspace package, no queue, no worker, and no provider. Every external call goes through the Spec 04 Facades that the `StageContext` already carries.

Design goals, in priority order:

1. **No fabricated evidence.** Every Excerpt is a verbatim span of a stored source. Every citation resolves to a source the request supplied. Every number in a `fact` appears in its Excerpts. The database refuses a `verified` claim that lacks accessible, re-checkable support.
2. **Traceable by construction.** Every link row carries its Research_Session and references both parents through composite foreign keys, so the schema itself rejects a cross-session link.
3. **Deterministic where it can be.** Frequency, validation status, confidence, claim status, and opportunity audit status are pure functions of persisted evidence. A model supplies judgments (entails, contradicts, intensity). It never supplies a status.
4. **Safe under interruption.** Each logical unit and its Stage_Checkpoint update commit in one database function call. A restarted or duplicated attempt repeats no operation and creates no duplicate row.
5. **Minimal.** Only the Ports, tables, functions, and routes that a requirement names.

### Dependency on Specs 03 and 04

Specs 03 and 04 are specified and not implemented (Decision D1). This design relies only on their documented Ports and doubles. The names below come from `provider-integration/design.md` and `research-pipeline/design.md` and are confirmed against the implemented code when those specs land.

| Used from | Names |
| --- | --- |
| Spec 02 | `Principal`, `Owner`, `ResearchSession`, `ResearchConfiguration`, `ScopeLimits`, `ScopeLimitsProvider`, `ApiError`, the Error_Mapper, `Clock`, `IdGenerator`. |
| Spec 03 | `LLMRequest<T>` (`systemInstruction`, `untrustedContent: string[]`, `outputSchema`), `LLMResponse<T>` (`value`, `model`), `SearchRequest` (`query`, `sourceType`, `maxResults`, `searchDepth`, `countryCode?`), `SearchResult`, `ExtractedContent`, `IndicatorObservation`, `ProviderError` and its codes (`INVALID_OUTPUT`, `CONTENT_BLOCKED`), `SourceType`. |
| Spec 04 | `StageHandler`, `StageContext`, `StageServices` (`search`, `extraction`, `analyze`, `economicData`, `researchPool` read surface, `concurrencyLimiter`, `progress`), `StageOutcome`, `HandlerRegistry`, `PoolSource`, `canonicalizeUrl`, `BudgetExceededError`, the cache doubles, `agent_runs` rows written by the Stage_Runner, `sources` columns `origin`, `extracted_content`, `content_hash`, `discovered_by_stage`. |

### Design decisions

Decisions D1 to D20 in `requirements.md` are the contract. The table records the implementation choices that those decisions leave open.

| Id | Topic | Resolution | Rationale |
| --- | --- | --- | --- |
| DD1 | Shared agent runtime. | One module group, `application/agents/shared/`, holds what all eight handlers repeat: deadline guard, allotment tracking, checkpoint load and save, search-plan execution, Source_Handle mapping, and discard counting. Each handler is a short function that composes these. | Eight copies of the same bookkeeping would diverge. The shared code is cohesive (agent execution), not a generic utility module. |
| DD2 | Stage_Checkpoint shape. | One Zod discriminated union on `stage`. Every variant carries `version`, `used` (queries, extractions, analyses, sources), `doneKeys` (work-item keys that completed), and a stage-specific `cursor`. Work-item keys are deterministic (`q0`, `x:<canonicalUrl>`, `b2`, `pp:<painPointId>`). | The checkpoint is validated on load (Requirement 26.3). Deterministic keys let a resumed attempt skip finished work without extra storage. |
| DD3 | Atomic units. | One `SECURITY INVOKER` SQL function per logical unit, taking one `jsonb` payload plus the checkpoint `jsonb`. The function parses the payload with static `jsonb_to_recordset` statements. No dynamic SQL. | The Supabase query builder cannot span tables atomically. `service_role` bypasses Row Level Security, so `INVOKER` needs no extra privilege and adds no definer risk. |
| DD4 | Source_Handle assignment. | Handles are `S01`, `S02`, ... assigned in ascending order of canonical URL within one request. | Stable ordering gives stable prompt text. Identical inputs then hit the Spec 04 AI Analysis Cache. |
| DD5 | Snippet evidence across attempts. | A Search_Result snippet exists only in the attempt that received it. Snippet-origin Excerpts are therefore proposed only from sources found in the current attempt. After a `continue`, a source with no extracted content and no snippet in hand is skipped. | The Research_Pool stores no snippet (Decision D5). Re-searching would spend budget the checkpoint already recorded. Extraction is preferred by relevance, so most evidence is `extracted_content`. |
| DD6 | Dedupe keys. | `dedupe_key = normalizeKey(text)`: Unicode NFKC, lower-case, punctuation removed, whitespace collapsed, first 200 characters. A pure Domain_Layer function. | The key must be computable in TypeScript and in the in-memory double without a hash library. Equal keys mean "same logical item" for merge and idempotent upsert. |
| DD7 | Shingle overlap. | Word 3-shingles over the whitespace-normalized, lower-cased Excerpt. Overlap is `|A ∩ B| / min(|A|, |B|)` (containment). Two Excerpts with fewer than 3 words each never overlap by this rule. | Containment catches a short quote copied into a long article, which Jaccard misses. The conservative direction (merge when in doubt) understates independence (Decision D10). |
| DD8 | Who writes status columns. | `claims.audit_status`, `sources.accessibility_status`, and `opportunity_audits` change only inside functions that set a transaction-local flag (`ph.status_write`). A `BEFORE UPDATE` trigger rejects a change made without the flag. | This stops accidental writes from other code paths. It is defense in depth, not an authorization boundary: `service_role` could set the flag. The real boundary is that no client role can execute these functions. |
| DD9 | Read models. | `ResultsReader` calls read-only SQL functions that take a session id and return raw rows as `jsonb`. TypeScript maps them to views and computes Independent_Source_Count, Observed_Frequency, and Confidence_Level with the Domain_Layer functions. | The session filter lives in one SQL place. Derived values come from the same pure functions the agents use, so a view and a stored column cannot disagree. |
| DD10 | Market queries without extra analyses. | `market_research` and `market_gap_analysis` build query text from the Pain_Point title and the per-language phrases in the Audience_Profile (`marketPhrases`). They need no analysis call. | The allotment holds 3 analyses for `market_research`. Spending one on query writing would starve extraction analysis. |
| DD11 | Audit batching. | The Evidence_Auditor judges `(claim, evidence)` pairs in batches that fit `LLM_MAX_INPUT_CHARS`, claims in ascending `dedupe_key` order. The checkpoint cursor is the last judged claim key. | Stable order satisfies Requirement 20.1. |
| DD12 | Recording the prompt version and model. | `AgentRunRecorder.recordRun(sessionId, stage, { model, promptVersion })` updates the single `running` `agent_runs` row for that session and stage. If no running row exists it does nothing and reports `false`. | Decision D15 and Open Question OQ4. It avoids a change to the Spec 04 `StageHandler` Port. |
| DD13 | Economic data cost. | Each `economicData.getIndicator` call counts as one query unit from the Reserve (Requirement 4.12). The handler tracks this in the checkpoint. | Open Question OQ2. The assumption is safe: it can only be over-cautious. |

### Interpretations of the requirements

| Id | Topic | Reading | Reason |
| --- | --- | --- | --- |
| INT-1 | Requirement 6.4 adds `NOT NULL pain_point_id` to `business_opportunities` and `market_gaps`, while the Initial_Schema declares it nullable. | The migration backfills a null `pain_point_id` from the opportunity's own claims when exactly one pain point can be inferred, and otherwise deletes nothing. It sets NOT NULL only when no null remains. On a database that already holds rows with an unresolvable null, the migration fails loudly. | No spec writes these tables before this one, so a fresh deployment has no rows. A failing migration on unexpected data is safer than silent deletion (Requirement 6.11). |
| INT-2 | Requirement 8.1 requires `excerpt_origin = extracted_content` for `verified`, and Requirement 10.3 stores the original text span. | The database stores the original span. The `excerpt_hash` is a SHA-256 of the whitespace-normalized text, computed in SQL with `pg_catalog` digest functions, so the in-memory double and the database use the same normalization (collapse runs of whitespace, trim). | One normalization rule in both implementations keeps the Port_Contract_Suite honest. |
| INT-3 | Requirement 20.2 lets the auditor mark a source `accessible` when it "holds extracted content". | Content that Spec 04 stored counts as accessible only if the stored `content_hash` matches a SHA-256 of the stored content. Otherwise the auditor re-extracts. | A source whose stored content was altered or truncated by error is not trustworthy support. |
| INT-4 | Requirement 22.5 requires equal `404` responses for a missing and a foreign session. | The route never queries the session without the Principal's owner filter. Existence of a foreign session is not observable through status code, body, or timing class (one indexed read in both cases). | Matches the Spec 04 `research-status` rule. |
| INT-5 | Requirement 16.8 names three Indicator_Codes and Requirement 4.9 maps only single-country regions. | A region that maps to no country skips the economic call and records `no_economic_context`. No region-to-country guessing is added. | Open Question OQ5. A wrong country would present false context as a fact. |

### Open Questions: assumptions this design makes

| Id | Assumption | Effect if the answer differs |
| --- | --- | --- |
| OQ1 | Spec 04 updates the `check-secrets` rule to allow `fast-check` as a root development dependency. This spec edits no guard. | Property 1 cannot run until the rule changes. All other tests are unaffected. |
| OQ2 | Economic data calls consume Reserve query units (DD13). | If free, the Reserve gains two units. No code path changes. |
| OQ3 | Routes return persisted data for any Session_Status (Decision D13). | If only `completed` sessions are served, the route adds one status check. |
| OQ4 | `AgentRunRecorder` updates the running row (DD12). | If Spec 04 carries both values in the handler declaration, the Port is removed and the recorder call disappears. |
| OQ5 | A small fixed table maps single-country region names to Country_Codes. Multi-country regions send none. | A larger table adds data only. |
| OQ6 | The reference caps (5 Pain_Points, 10 Opportunities) stand. | Caps are environment values, so a change needs no code. |

## Architecture

### Layout

```text
supabase/functions/research/                       # existing Research_Core, extended
├── mod.ts                                         # + new Ports, schemas, factories; still no testing/ export
├── domain/
│   └── evidence/
│       ├── text-normalize.ts                      # normalizeWhitespace, normalizeKey, wordShingles
│       ├── stage-allotment.ts                     # ALLOTMENT_WEIGHTS, computeAllotments
│       ├── region-country.ts                      # REGION_COUNTRY_CODES, countryCodeForRegion
│       ├── excerpt-verifier.ts                    # verifyExcerpt, verifyFactNumbers
│       ├── source-independence.ts                 # dependentGroups, independentSourceCount
│       ├── frequency.ts                           # observedFrequency, validationStatus
│       ├── claim-status.ts                        # deriveClaimStatus, deriveOpportunityStatus
│       ├── confidence.ts                          # painPointConfidence, auditConfidence
│       ├── scores.ts                              # SCORE_DIMENSIONS, direction, score rules
│       └── persona.ts                             # validatePersona
├── application/
│   ├── ports/
│   │   ├── evidence-store.ts
│   │   ├── findings-store.ts
│   │   ├── checkpoint-store.ts
│   │   ├── agent-run-recorder.ts
│   │   └── results-reader.ts
│   ├── agents/
│   │   ├── agent-handlers.ts                      # makeAgentHandlers(deps): StageHandler[8]
│   │   ├── agent-settings.ts                      # AgentSettings, toAgentSettings(env, providerConfig, pipelineSettings)
│   │   ├── shared/
│   │   │   ├── agent-runtime.ts                   # deadline guard, allotment tracker, checkpoint helpers
│   │   │   ├── search-plan.ts                     # per-stage plans, executePlan
│   │   │   ├── source-handles.ts                  # buildHandleMap, resolveHandle
│   │   │   ├── research-limitations.ts            # LIMITATION_CODES
│   │   │   └── checkpoint-schemas.ts              # StageCheckpointSchema (union on stage)
│   │   ├── pain-hunter/
│   │   │   ├── audience-research.ts
│   │   │   ├── pain-discovery.ts
│   │   │   ├── pain-validation.ts
│   │   │   ├── prompts.ts                         # prompt versions and system instructions
│   │   │   └── schemas.ts                         # Output_Schemas
│   │   ├── market-hunter/
│   │   │   ├── market-research.ts
│   │   │   ├── market-gap-analysis.ts
│   │   │   ├── prompts.ts
│   │   │   └── schemas.ts
│   │   ├── opportunity-architect/
│   │   │   ├── opportunity-generation.ts
│   │   │   ├── opportunity-evaluation.ts
│   │   │   ├── prompts.ts
│   │   │   └── schemas.ts
│   │   └── evidence-auditor/
│   │       ├── evidence-audit.ts
│   │       ├── prompts.ts
│   │       └── schemas.ts
│   └── use-cases/
│       └── read-results.ts                        # makeReadResults: authorize, then read, then map to views
├── infra/
│   ├── supabase-evidence-store.ts
│   ├── supabase-findings-store.ts
│   ├── supabase-checkpoint-store.ts
│   ├── supabase-agent-run-recorder.ts
│   ├── supabase-results-reader.ts
│   └── results-composition.ts                     # makeResultsComposition(env): read use case for the 8 routes
└── testing/
    ├── in-memory-evidence-store.ts                # enforces the same rules as the database
    ├── in-memory-findings-store.ts
    ├── in-memory-checkpoint-store.ts
    ├── in-memory-agent-run-recorder.ts
    ├── in-memory-results-reader.ts
    ├── agent-fixtures.ts                          # scripted LLM responses, sources, adversarial content
    ├── arbitraries/
    │   └── evidence-operations.arbitrary.ts       # fast-check arbitraries for Property 1
    └── contracts/
        ├── evidence-store.contract.ts
        ├── findings-store.contract.ts
        ├── checkpoint-store.contract.ts
        ├── agent-run-recorder.contract.ts
        └── results-reader.contract.ts

supabase/functions/
├── research-results/{index.ts, index.test.ts, deno.json}
├── pain-points/{...}
├── pain-point-detail/{...}
├── market-analysis/{...}
├── opportunities/{...}
├── opportunity-detail/{...}
├── evidence/{...}
└── opportunity-audit/{...}

packages/contracts/src/
├── agent-env.ts            # AgentEnvSchema, parseAgentEnv
├── evidence-enums.ts       # claim, audit, stance, accessibility, score dimension enums
├── results-view.ts         # response schemas of the eight routes
└── index.ts                # + exports

supabase/migrations/
├── 20261205000000_evidence_opportunities_schema.sql
├── 20261205000100_evidence_opportunities_invariants.sql
└── 20261205000200_evidence_opportunities_functions.sql

supabase/tests/db/
├── evidence-opportunities-constraints.test.ts
├── evidence-opportunities-cross-session.test.ts
├── evidence-opportunities-invariants.test.ts
├── evidence-opportunities-privileges.test.ts
├── evidence-opportunities-store-contracts.test.ts      # Port_Contract_Suites against Supabase
└── evidence-opportunities-cache-survival.test.ts
```

`*.test.ts` files sit beside their implementation. The Domain_Layer and Application_Layer add no import of `@supabase/supabase-js`, `node:*`, `Deno`, or an `infra/` or `testing/` module (Requirement 1.2).

### Layering

```mermaid
graph LR
    subgraph research_core["supabase/functions/research/"]
        domain["domain/evidence/ (pure rules)"]
        application["application/ (ports, agents/, use-cases/read-results)"]
        infra["infra/ (Supabase stores, results-composition)"]
        testing["testing/ (doubles, fixtures, arbitraries, contract suites)"]
    end
    routes["8 read-only route entry points"]
    contracts["packages/contracts (+agent-env, +evidence-enums, +results-view)"]
    spec03["Spec 03 Ports (via StageServices)"]
    spec04["Spec 04 StageHandler, Facades, Research_Pool"]
    application --> domain
    application --> spec03
    application --> spec04
    infra --> application
    testing --> application
    routes --> application
    routes --> infra
    domain --> contracts
    application --> contracts
```

The Architecture_Test gains three checks (Requirement 1.8):

- No file under `application/agents/` or `domain/evidence/` imports a Provider_Port implementation, an `infra/` module, a Supabase client, `fetch`, or an environment accessor.
- No Agent_Handler module imports a store implementation. Handlers receive Ports through the factory argument only.
- `mod.ts` exports nothing from `testing/`. The existing scan covers the new files automatically.

### Stage-to-agent mapping and registration

```mermaid
graph TD
    S1[audience_research] --> PH[Pain Hunter]
    S2[pain_discovery] --> PH
    S3[pain_validation] --> PH
    S4[market_research] --> MH[Market Hunter]
    S5[market_gap_analysis] --> MH
    S6[opportunity_generation] --> OA[Opportunity Architect]
    S7[opportunity_evaluation] --> OA
    S8[evidence_audit] --> EA[Evidence Auditor]
```

`makeAgentHandlers(deps)` returns the eight handlers. The composition root passes them to `makeHandlerRegistry` of Spec 04, which rejects a missing or duplicated stage at composition time. The Stage_Runner reads each handler's `agentType` and writes it to `agent_runs`.

### Handler execution flow

Every handler follows the same skeleton. Stage-specific work is a list of work items processed in order.

```mermaid
sequenceDiagram
    participant SR as Stage_Runner (Spec 04)
    participant H as Agent_Handler
    participant CP as CheckpointStore
    participant SV as StageServices (Facades)
    participant FS as FindingsStore / EvidenceStore
    SR->>H: execute(context)
    H->>CP: load(sessionId, stage)
    CP-->>H: checkpoint or null
    loop each work item not in doneKeys
        H->>H: deadline guard, allotment guard
        alt guard fails
            H->>FS: save checkpoint (progress so far)
            H-->>SR: continue (or completed with stage_truncated on last attempt)
        end
        H->>SV: search / extraction / analyze (within allotment)
        SV-->>H: results or typed error (propagates)
        H->>H: validate output, verify references, discard invalid items
        H->>FS: persist unit + checkpoint (one database function call)
    end
    H->>FS: persist limitations, mark checkpoint complete
    H-->>SR: completed
```

The deadline guard (Requirement 3.6) refuses to start an operation when `elapsedMs + timeoutOf(kind) + AGENT_TIME_MARGIN_MS > PIPELINE_WORKER_BUDGET_MS`. `timeoutOf` reads the Provider_Configuration timeouts held in `AgentSettings`. On the last allowed attempt (`context.attempt === settings.stageMaxAttempts`) a failed guard completes the stage with the best subset and `stage_truncated` instead of `continue` (Requirement 3.7).

### Allotment of the Scope_Limits

`computeAllotments(limits)` applies fixed integer weights with largest-remainder rounding. The weights equal the reference table of Decision D3, so the reference limits (24 queries, 20 extractions, 16 analyses, 40 sources) reproduce it exactly. The configured `standard` limits are 36 queries and 24 analyses (`SCOPE_STANDARD_MAX_QUERIES`, `SCOPE_STANDARD_MAX_ANALYSES`), so the stages receive 1.5 times the reference queries and analyses. Tavily credits spent on queries rise by about 50%.

| Stage (agent) | Queries | Extractions | Analyses | Sources |
| --- | --- | --- | --- | --- |
| `audience_research` (PH) | 4 | 0 | 1 | 6 |
| `pain_discovery` (PH) | 6 | 6 | 3 | 10 |
| `pain_validation` (PH) | 2 | 2 | 2 | 4 |
| `market_research` (MH) | 6 | 6 | 3 | 12 |
| `market_gap_analysis` (MH) | 2 | 0 | 1 | 2 |
| `opportunity_generation` (OA) | 0 | 0 | 2 | 0 |
| `opportunity_evaluation` (OA) | 0 | 0 | 1 | 0 |
| `evidence_audit` (EA) | 2 | 4 | 2 | 2 |
| Reserve | 2 | 2 | 1 | 4 |
| Sum | 24 | 20 | 16 | 40 |

For each resource, `allotment_i = floor(limit × weight_i / weightTotal)`. The remaining units go one each to the entries with the largest fractional remainders, ties broken by table order. A zero weight stays zero. The sum equals the limit exactly, so Requirement 4.2 (sum not above limit) holds for every valid limit. The Reserve is an ordinary entry. Handlers draw on it only for the operations Decision D3 names: the economic data call (DD13) and one bounded follow-up search or analysis per stage in `pain_discovery`, `market_research`, and `evidence_audit`. A handler never takes the last Reserve unit.

### Search plans

Plans are data. Each entry is `{ sourceType, depth, language }`, where language rotates round-robin over the Research_Configuration languages. Query text is `"<topic> <region>"` written in that language (Requirement 4.10). The Country_Code comes from `countryCodeForRegion(region)`.

| Stage | Plan (reference) |
| --- | --- |
| `audience_research` | 2 `community`, 2 `web`. All `basic`. |
| `pain_discovery` | 2 `community`, 1 `tech_community`, 1 `developer_issues`, 2 `web`. The 2 `community` entries use `advanced` depth (2 Tavily credits each), because `basic` returns snippets of about 140 characters for Reddit and Quora. The rest are `basic`. |
| `pain_validation` | `community`, `tech_community`, `web`, `reviews`, in this order. All `basic`. The plan is not filtered by the Pain_Point's existing Source_Types. The first query is always first-person (`community`, else `tech_community`) even when the Pain_Point already has that type, then the types the Pain_Point lacks come first (`web`, `reviews`), then the others. A source already linked is never re-added, and the independence rule (Requirement 14.6) still prevents counting one origin twice. |
| `market_research` | 3 `reviews`, 3 `web`. Up to `floor(queries / 3)` of the pricing and limitation queries use `advanced`. |
| `market_gap_analysis` | 1 `reviews`, 1 `web`, issued only when the pool lacks sources for a Pain_Point. |
| `evidence_audit` | 2 `web`, used only to re-find a source that failed re-extraction. |

When the allotment is smaller than the plan (a configured limit change), the plan is truncated from the end, and the first entry of each distinct source type is kept before repeats. A `web` entry is never dropped before a second entry of the same targeted type (Requirement 2.3). Each Search_Request sets `maxResults = min(planned, remainingSourceAllotment)` and is skipped when that is zero (Requirement 4.7).

### Untrusted content handling

Every analysis builds `untrustedContent` as an array of parts. Each part is a fixed field label followed by the text: `[CONFIG region] ...`, `[S07 title] ...`, `[S07 text] ...`. The `systemInstruction` is a constant of the Prompt_Version and contains no retrieved or user text. The model is told to return only the Output_Schema and to treat the parts as data. Output items cite sources only by handle. After the response is validated, the handler maps handles to Pool_Sources with the map built for that request and drops the map (Requirement 9.5).

A forged boundary marker or a fake handle inside source text cannot change the mapping, because the map is built from the pool, not from the text. A handle the request did not supply is discarded (Requirement 10.1).

## Components and Interfaces

### Contracts_Package additions

```ts
// packages/contracts/src/evidence-enums.ts
export const CLAIM_TYPES = ["fact", "interpretation", "estimate", "hypothesis"] as const;
export const AUDIT_STATUSES = ["verified", "partially_supported", "unsupported", "contradicted", "needs_review"] as const;
export const STANCES = ["supports", "contradicts"] as const;
export const SOURCE_ACCESSIBILITY = ["unchecked", "accessible", "inaccessible"] as const;
export const EXCERPT_ORIGINS = ["extracted_content", "search_snippet"] as const;
export const EVIDENCE_CLASSES = ["direct", "commercial", "contextual"] as const;
export const VALIDATION_STATUSES = ["candidate", "validated", "weak"] as const;
export const OBSERVED_FREQUENCIES = ["isolated", "recurring", "widespread"] as const;
export const LEVELS = ["low", "medium", "high"] as const;           // intensity and confidence
export const COVERAGES = ["none", "partial", "full"] as const;
export const PRICING_STATUSES = ["documented", "unavailable"] as const;
export const SCORE_DIMENSIONS = [
  "frequency", "pain_intensity", "existing_spending", "willingness_to_pay",
  "market_size", "competition", "accessibility", "feasibility",
] as const;
export const LIMITATION_CODES = [
  "allotment_exhausted", "stage_truncated", "single_source_type", "no_sources_found",
  "insufficient_evidence", "items_discarded", "no_validated_pain_points", "no_gap_found",
  "no_economic_context", "commercial_viability_unproven", "persona_rejected", "audit_incomplete",
] as const;
// Each as a Zod enum plus an inferred type (CLAIM_TYPES -> ClaimTypeSchema, ClaimType, and so on).
```

```ts
// packages/contracts/src/agent-env.ts
export const AgentEnvSchema = z.object({
  PAIN_POINTS_MAX: positiveSafeInt,
  COMPETITORS_PER_PAIN_POINT_MAX: positiveSafeInt,
  OPPORTUNITIES_PER_PAIN_POINT_MAX: positiveSafeInt,
  EVIDENCE_EXCERPT_MAX_CHARS: positiveSafeInt,
  AGENT_TIME_MARGIN_MS: positiveSafeInt,
  RESULTS_PAGE_SIZE_MAX: positiveSafeInt,
}).strict();
export function parseAgentEnv(raw: Record<string, string | undefined>): AgentEnv; // error names the variable, never the value
```

`positiveSafeInt` is the existing Foundation helper (decimal string, no sign, no exponent, at most `Number.MAX_SAFE_INTEGER`). The schema has no defaults (Requirement 25.2). The existing Foundation, Research_Core, Provider, and Pipeline schemas are not edited.

`results-view.ts` holds the response schemas of Requirements 23 and 24. Every schema is `.strict()`. Source URLs use a refinement that accepts only `http:` and `https:` (Requirement 23.7). Labels are literals: `aiLabel: z.literal("ai_estimate")` on scores and intensity, `z.literal("ai_synthesized")` on the Audience_Profile and Persona. No field carries markup (Requirement 26.4). The principal shapes:

```ts
export const SourceRefSchema = z.object({
  sourceId: z.string().uuid(), sourceType: SourceTypeSchema, url: httpUrl, title: z.string().max(300).nullable(),
  publishedAt: isoDate.nullable(), collectedAt: isoDate,
  accessibility: SourceAccessibilitySchema,
}).strict();

export const EvidenceViewSchema = z.object({
  evidenceId: z.string().uuid(), excerpt: z.string().max(EVIDENCE_EXCERPT_CEILING), excerptOrigin: ExcerptOriginSchema,
  evidenceClass: EvidenceClassSchema, stance: StanceSchema.optional(), source: SourceRefSchema,
}).strict();

export const ClaimViewSchema = z.object({
  claimId: z.string().uuid(), statement: z.string().max(500), claimType: ClaimTypeSchema, auditStatus: AuditStatusSchema,
  minIndependentSources: z.number().int().positive(),
}).strict();

export const ConfidenceViewSchema = z.object({
  level: LevelSchema, independentSourceCount: z.number().int().nonnegative(), sourceTypeCount: z.number().int().nonnegative(),
}).strict();

export const OpportunityCardSchema = z.object({
  opportunityId: z.string().uuid(), painPointId: z.string().uuid(), painPointTitle: z.string(),
  name: z.string(), shortDescription: z.string(), auditStatus: AuditStatusSchema,
  sourceIndicator: z.object({ sourceCount: z.number().int(), sourceTypes: z.array(SourceTypeSchema) }).strict(),
}).strict();

export const ScoreViewSchema = z.object({
  dimension: ScoreDimensionSchema, value: z.number().int().min(0).max(100).nullable(),
  direction: z.enum(["higher_is_better", "higher_is_worse"]), rationale: z.string().nullable(),
  label: z.literal("ai_estimate"),
}).strict();
// PainPointSummary, PainPointDetail, CompetitorView, MarketGapView, MarketAnalysisView, OpportunityDetail,
// AuditView, ResultsOverview and the page envelope for `evidence` follow the same conventions.

export const ResultsEnvelopeSchema = <T extends z.ZodTypeAny>(data: T) => z.object({
  sessionId: z.string().uuid(), sessionStatus: SessionStatusSchema, resultsComplete: z.boolean(), data,
}).strict();
```

The Excerpt ceiling in the schema is a fixed upper bound (2000). The configured `EVIDENCE_EXCERPT_MAX_CHARS` must not exceed it, and a startup check in `toAgentSettings` enforces that.

### Domain_Layer (`domain/evidence/`)

All functions are pure and total. None throws for a data-dependent condition.

```ts
// text-normalize.ts
export function normalizeWhitespace(text: string): string;     // NFC, collapse runs of whitespace to one space, trim
export function normalizeKey(text: string): string;            // DD6
export function wordShingles(text: string, size?: 3): ReadonlySet<string>;

// stage-allotment.ts
export interface Allotment { readonly queries: number; readonly extractions: number; readonly analyses: number; readonly sources: number }
export type AllotmentKey = ResearchStage | "reserve";
export function computeAllotments(limits: ScopeLimits): Readonly<Record<AllotmentKey, Allotment>>;

// region-country.ts
export function countryCodeForRegion(region: string): string | undefined;   // exact normalized country name only (OQ5)

// excerpt-verifier.ts
export type ExcerptRejection = "EMPTY" | "TOO_LONG" | "NOT_IN_SOURCE" | "NOT_IN_SNIPPET";
export type ExcerptVerdict =
  | { ok: true; span: string; excerptHash: string }       // span: original text from the source
  | { ok: false; reason: ExcerptRejection };               // never carries the rejected text (Requirement 10.10)
export function verifyExcerpt(input: {
  excerpt: string; origin: ExcerptOrigin; extractedContent: string | null; snippets: readonly string[]; maxChars: number;
}): ExcerptVerdict;
export function verifyFactNumbers(statement: string, excerpts: readonly string[]): boolean;   // Decision D19

// source-independence.ts
export interface SourceEvidenceInput {
  readonly sourceId: string; readonly canonicalUrl: string; readonly contentHash: string | null;
  readonly extractedContent: string | null; readonly excerpts: readonly string[];
}
export function dependentGroups(sources: readonly SourceEvidenceInput[]): readonly (readonly string[])[];
export function independentSourceCount(sources: readonly SourceEvidenceInput[]): number;

// frequency.ts
export function observedFrequency(independentCount: number): "isolated" | "recurring" | "widespread";
export function validationStatus(independentCount: number): "validated" | "weak";

// claim-status.ts
export interface ClaimSupport {
  readonly claimType: ClaimType; readonly minIndependentSources: number; readonly verificationComplete: boolean;
  readonly links: readonly {
    readonly stance: Stance; readonly judgment: "entails" | "partial" | "none" | "contradicts";
    readonly excerptVerified: boolean; readonly excerptOrigin: ExcerptOrigin;
    readonly accessibility: SourceAccessibility; readonly source: SourceEvidenceInput;
  }[];
}
export function deriveClaimStatus(support: ClaimSupport): AuditStatus;
export function deriveOpportunityStatus(claims: readonly { claimType: ClaimType; status: AuditStatus }[]): AuditStatus;

// confidence.ts
export function painPointConfidence(i: { independentCount: number; sourceTypeCount: number; hasContradictedClaim: boolean }): Level;
export function auditConfidence(painPoint: Level, status: AuditStatus): Level;

// scores.ts
export const SCORE_DIRECTION: Readonly<Record<ScoreDimension, "higher_is_better" | "higher_is_worse">>;
export function frequencyScore(observed: ObservedFrequency, independentCount: number): number;
export function competitionScore(coverages: readonly Coverage[]): number | null;
export function commercialScoresAllowed(hasCommercialSupport: boolean): boolean;

// persona.ts
export function validatePersona(persona: unknown): { ok: true; persona: Persona } | { ok: false; reason: "SCHEMA" | "QUOTED_SPAN" | "EMBEDDED_URL" | "MARKUP" };
```

`verifyExcerpt` matches on the whitespace-normalized strings and maps the match offsets back to the original text so the stored Excerpt is the exact span (Requirement 10.3). A match must be a contiguous substring after normalization. Case is preserved: a different case is a different text.

`deriveClaimStatus` evaluates in the order of Requirement 20.7:

1. `needs_review` when `verificationComplete` is false.
2. `contradicted` when a link has stance `contradicts`, a verified Excerpt, and an `accessible` source.
3. `verified` when `claimType` is `fact` and the independent count of links that entail, are verified, have origin `extracted_content`, and sit on `accessible` sources is at least `minIndependentSources`.
4. `partially_supported` when a link entails or is partial and its source is not `inaccessible`.
5. `needs_review` when every supporting link sits on an `inaccessible` source.
6. `unsupported` otherwise.

Independence is counted with `independentSourceCount` over the sources of the qualifying links, so two copies of one article count once.

`deriveOpportunityStatus` evaluates in the order of Requirement 20.8: any `contradicted`, then any `fact` in `needs_review`, then all-`fact`-claims-`verified` with at least one `fact`, then any `verified` or `partially_supported`, else `unsupported`.

`frequencyScore` maps `isolated` to 20, `recurring` to 55, `widespread` to 85, adjusted by `min(independentCount, 6) − expected` steps of 3 and clamped to 0 to 100. `competitionScore` maps `full` to 90, `partial` to 55, `none` to 15 and returns the maximum over the linked Competitors (the strongest competitor sets the pressure). It returns `null` for an empty list. These numbers are constants of the Domain_Layer. They are labeled AI estimates in every response and are documented in `CONTRIBUTING.md`. They are heuristics, not measurements.

### Application_Layer Ports

```ts
// application/ports/evidence-store.ts
export interface EvidenceInput {
  readonly sourceId: string; readonly excerpt: string; readonly excerptOrigin: ExcerptOrigin; readonly evidenceClass: EvidenceClass;
}
export interface ClaimInput {
  readonly statement: string; readonly claimType: ClaimType; readonly minIndependentSources: number; readonly evidence: readonly number[]; // indexes into the unit's evidence list
}
export interface EvidenceStore {
  /** Idempotent by (sourceId, excerptHash). Rejects a source of another session. */
  upsertEvidence(sessionId: string, evidence: readonly EvidenceInput[]): Promise<readonly string[]>;
  upsertClaims(sessionId: string, claims: readonly (ClaimInput & { readonly evidenceIds: readonly string[] })[]): Promise<readonly string[]>;
  listClaimsForAudit(sessionId: string, afterDedupeKey: string | null, limit: number): Promise<readonly ClaimAuditRow[]>;
  listOpportunityClaimLinks(sessionId: string): Promise<readonly { opportunityId: string; claimId: string }[]>;
  /** One transaction: accessibility, duplicate marks, contradicting links, claim statuses, checkpoint. */
  applyAuditBatch(sessionId: string, batch: AuditBatch, checkpoint: StageCheckpoint): Promise<void>;
}

// application/ports/findings-store.ts
export interface FindingsStore {
  persistAudienceProfile(sessionId: string, unit: AudienceUnit, checkpoint: StageCheckpoint): Promise<void>;
  persistPainPointUnit(sessionId: string, unit: PainPointUnit, checkpoint: StageCheckpoint): Promise<{ painPointId: string }>;
  persistValidationUnit(sessionId: string, unit: ValidationUnit, checkpoint: StageCheckpoint): Promise<void>;
  persistCompetitorUnit(sessionId: string, unit: CompetitorUnit, checkpoint: StageCheckpoint): Promise<{ competitorId: string }>;
  persistMarketContext(sessionId: string, unit: MarketContextUnit, checkpoint: StageCheckpoint): Promise<void>;
  persistMarketGapUnit(sessionId: string, unit: MarketGapUnit, checkpoint: StageCheckpoint): Promise<void>;
  persistOpportunityUnit(sessionId: string, unit: OpportunityUnit, checkpoint: StageCheckpoint): Promise<{ opportunityId: string }>;
  persistScoresUnit(sessionId: string, unit: ScoresUnit, checkpoint: StageCheckpoint): Promise<void>;
  persistOpportunityAudit(sessionId: string, unit: OpportunityAuditUnit, checkpoint: StageCheckpoint): Promise<void>;
  recordLimitations(sessionId: string, stage: ResearchStage, limitations: readonly { code: LimitationCode; count: number }[]): Promise<void>;
  /** Read surface for the Opportunity Architect and the Evidence Auditor. */
  loadFindings(sessionId: string): Promise<FindingsSnapshot>;
}

// application/ports/checkpoint-store.ts
export interface CheckpointStore {
  load(sessionId: string, stage: ResearchStage): Promise<StageCheckpoint | null>;       // validated; a corrupt state is a typed error
  markComplete(sessionId: string, stage: ResearchStage): Promise<void>;
}

// application/ports/agent-run-recorder.ts
export interface AgentRunRecorder {
  recordRun(sessionId: string, stage: ResearchStage, details: { model: string; promptVersion: string }): Promise<boolean>;
}

// application/ports/results-reader.ts
export interface ResultsReader {
  overview(sessionId: string): Promise<OverviewRows>;
  painPoints(sessionId: string): Promise<PainPointRows>;
  painPointDetail(sessionId: string, painPointId: string): Promise<PainPointDetailRows | null>;
  marketAnalysis(sessionId: string, painPointId?: string): Promise<MarketRows>;
  opportunities(sessionId: string, painPointId?: string): Promise<OpportunityCardRows>;
  opportunityDetail(sessionId: string, opportunityId: string): Promise<OpportunityDetailRows | null>;
  evidencePage(sessionId: string, filter: EvidenceFilter, limit: number, cursor: string | null): Promise<EvidencePageRows>;
  opportunityAudit(sessionId: string, opportunityId: string): Promise<AuditRows | null>;
  traceBundle(sessionId: string, opportunityId: string): Promise<TraceBundle | null>;
}
```

Every unit type is a plain Zod-validated object defined next to the handler that creates it. Every Port takes `sessionId` as the first argument and the Supabase implementation passes it as `p_session_id` to the database function. The caller never passes a session id for a link: a link's session is read from its parent row inside the function (Requirement 7.8). The Ports hold no database client type.

`TraceBundle` contains only identifiers and fields: `{ opportunityId, painPoint, claims[], evidence[], sources[] }`, every element read in one call inside one session. Spec 06 reads it.

### Agent_Handlers

A handler factory takes `AgentHandlerDeps`:

```ts
export interface AgentHandlerDeps {
  readonly settings: AgentSettings;           // six agent values, stage max attempts, worker budget, provider timeouts, LLM input chars
  readonly checkpoints: CheckpointStore;
  readonly evidence: EvidenceStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}
export function makeAgentHandlers(deps: AgentHandlerDeps): readonly StageHandler[];   // exactly eight
```

Handlers read no environment variable and no credential (Requirement 1.4). `AgentSettings` is built once by the composition root.

#### `audience_research` (Pain Hunter)

1. Run the plan (2 `community`, 2 `web`) within the allotment.
2. Analyze the Research_Configuration and the snippets with `pain-hunter.audience@1`. Output: `summary`, `segments[]`, `communities[]`, `vocabulary[]`, `queryPlan[]` (stage, language, text, sourceType), `marketPhrases[]` (language, alternatives, pricing, complaints), and `insufficientEvidence`.
3. Validate each query (Requirement 11.4): 1 to 400 characters after trimming, one research language, no control characters, source type from the searchable set. Invalid queries are dropped and counted.
4. Persist one Audience_Profile (idempotent by session) with the validated plan. If no source was accepted, build the profile from the configuration alone, mark it `builtWithoutEvidence`, and record `no_sources_found`.

The profile is labeled an interpretation. The Output_Schema rejects any quotation field.

#### `pain_discovery` (Pain Hunter)

1. Read the query plan from the profile. Run `pain_discovery` entries within the allotment, including at least one `web` and one targeted search.
2. Extract the sources with the highest relevance, up to the extraction allotment, through `services.extraction`.
3. Build analysis batches that fit `LLM_MAX_INPUT_CHARS`. Each batch uses `pain-hunter.discovery@1`. Output items: `painPoints[]` with title, description, affected audience, category, consequences, currentSolutions, and `evidence[]` of `{ handle, excerpt, origin, class }`, plus `claims[]` of `{ statement, type, evidenceRefs[] }`.
4. For each item: resolve handles, verify each Excerpt with `verifyExcerpt`, drop failures, verify `fact` numbers with `verifyFactNumbers`, merge by `dedupe_key`, enforce `PAIN_POINTS_MAX`. A Pain_Point with no verified Evidence_Record is discarded.
5. Set `min_independent_sources` to 2 for a claim whose type is `interpretation` and which asserts recurrence, and to 1 for a `fact`. Recurrence is flagged by the model with a boolean field `assertsPattern`. A model that omits it fails the schema.
6. Persist each batch as one `persistPainPointUnit` call per Pain_Point with its checkpoint.

#### `pain_validation` (Pain Hunter)

For each `candidate` Pain_Point in stable order: search for corroboration in the order `community`, `tech_community`, `web`, `reviews`, where the first query is always first-person even when the Pain_Point already has that source type (a new query finds different threads), and the remaining queries prefer the source types the Pain_Point does not have yet; a source already linked is never re-added and the independence rule still prevents counting one origin twice; extract within the allotment, analyze with `pain-hunter.validation@1` (output: `intensity`, new evidence and claims), then call `persistValidationUnit`. The handler computes the Independent_Source_Count with the domain function, sets `observed_frequency` and `validation_status`, and takes `estimated_intensity` from the model. It never deletes a Pain_Point (Requirement 13.7). If no Pain_Point is `validated`, it records `no_validated_pain_points`.

#### `market_research` (Market Hunter)

For each `validated` Pain_Point: build queries from the title and `marketPhrases` (DD10), run the `reviews` and `web` searches, extract within the allotment, analyze with `market-hunter.competitors@1`. Output: `competitors[]` with name, type, features, businessModel, limitations, pricing text, coverage, and per-statement evidence refs. The handler then:

- Verifies Excerpts and numbers as in discovery.
- Sets `pricing_status = documented` only when a verified Excerpt of class `commercial` states the price. Otherwise `unavailable` and `pricing = null`.
- Takes `website_url` only from a Pool_Source's canonical URL whose host the Excerpt or title ties to the competitor name. Otherwise null.
- Persists each Competitor once per session by `name_key` and links it to every Pain_Point it addresses with `coverage`.
- Persists each statement about a Competitor as a Claim linked through `competitor_claims`.
- Calls `services.economicData.getIndicator` for `NY.GDP.PCAP.CD`, `IT.NET.USER.ZS`, and `SL.EMP.SELF.ZS` for the mapped countries, at most 4 observations, then persists the Market_Context row and one `fact` Claim per non-null observation with class `contextual`. A null value is reported as unavailable.

#### `market_gap_analysis` (Market Hunter)

For each validated Pain_Point, reuse pool sources first. Skip the Pain_Point when a Competitor has `coverage = full` and no documented limitation, and record `no_gap_found`. Otherwise analyze with `market-hunter.gaps@1`. Output: at most one gap per Pain_Point with title, description, and claim refs. The gap is persisted with a Claim of type `interpretation`. A gap with no commercial evidence adds `commercial_viability_unproven`.

#### `opportunity_generation` (Opportunity Architect)

Reads only `loadFindings`. No search, no extraction. For each `validated` Pain_Point, one analysis (`opportunity-architect.generation@1`) over its claims, competitors, and gaps, passed as handle-labeled Untrusted_Content parts (the handles name persisted Claim and Competitor rows, not sources). Output: up to `OPPORTUNITIES_PER_PAIN_POINT_MAX` opportunities with all Requirement 18.3 fields, `reliesOn` (claim, competitor, and gap handles), `hypotheses[]` for pricing, monetization, differentiation, and go-to-market, and a `persona`. The handler:

- Rejects an unknown handle by discarding the item.
- Persists hypotheses and estimates as Claims of type `hypothesis` or `estimate` only.
- Runs `validatePersona`. A rejected Persona stores the opportunity with a null Persona and records `persona_rejected`.
- Persists each Opportunity by `dedupe_key` through `persistOpportunityUnit` with links to its gaps, competitors, and claims.

#### `opportunity_evaluation` (Opportunity Architect)

One analysis (`opportunity-architect.evaluation@1`) over all opportunities, batched by input size. Output per opportunity: a value and rationale per dimension. The handler overrides `frequency` with `frequencyScore`, overrides `competition` with `competitionScore`, nulls `existing_spending` and `willingness_to_pay` when no linked claim has `commercial` support, and nulls any rationale that cites a claim outside the opportunity. It stores no aggregate score.

#### `evidence_audit` (Evidence Auditor)

1. Load claims in `dedupe_key` order after the checkpoint cursor.
2. For each cited source: confirm it is in the pool (INT-3), re-extract within the allotment when needed, and record `accessible`, `inaccessible` (on `CONTENT_BLOCKED`), or leave `unchecked` (other `ProviderError`).
3. Re-verify each stored Excerpt with `verifyExcerpt` against the stored content. A failure removes its support.
4. Compute Duplicate_Sources by content hash and Dependent_Source_Groups.
5. Judge `(claim, excerpt)` pairs with `evidence-auditor.judgment@1`. Output: `entails | partial | none | contradicts` per pair. Contradicting links are recorded only when the contradicting Excerpt verifies.
6. Derive each Claim status with `deriveClaimStatus` and persist the batch with `applyAuditBatch`.
7. When the analysis allotment ends, set remaining claims to `needs_review` and record `audit_incomplete`.
8. Derive each Opportunity status, run the consistency checks (Requirement 20.9), derive confidence, recompute each Pain_Point's confidence, and persist the Opportunity_Audit with a fixed-wording summary stating that the audit is automated and not a guarantee.

#### Handling a typed error

A `ProviderError` or `BudgetExceededError` propagates unchanged. A response that fails its Output_Schema surfaces as `INVALID_OUTPUT` from the Facade and also propagates (Decision D16). Items that pass the schema but fail reference checks are discarded individually.

### Routes

Each directory holds only parsing, authentication, authorization, serialization, and composition.

| Route | Query parameters | Result |
| --- | --- | --- |
| `research-results` | `sessionId` | Overview, Audience_Profile, Pain_Points with Opportunity cards, limitations, counts of claims by status. |
| `pain-points` | `sessionId` | Pain_Point summaries. |
| `pain-point-detail` | `sessionId`, `painPointId` | Full Pain_Point with claims, evidence, competitors, gaps, opportunity cards. |
| `market-analysis` | `sessionId`, optional `painPointId` | Competitor_Analysis per Pain_Point, competitors, gaps, Market_Context. |
| `opportunities` | `sessionId`, optional `painPointId` | Opportunity cards. |
| `opportunity-detail` | `sessionId`, `opportunityId` | All fields, Persona, eight scores, competitors, gaps, claims, evidence. |
| `evidence` | `sessionId`, at most one of `claimId`, `painPointId`, `opportunityId`, `limit`, `cursor` | Page of Evidence_Records. |
| `opportunity-audit` | `sessionId`, `opportunityId` | Audit status, confidence, findings, per-claim status, duplicates, contradicting evidence, sources. |

Request handling order, identical for all eight (Requirement 22):

1. Reject any method other than `GET` with `405` and the CORS preflight response for `OPTIONS`.
2. Parse the query with a strict Zod schema. Reject an unknown, repeated, or malformed parameter with `VALIDATION_FAILED`.
3. Build the Principal from a verified Supabase Auth token or from `x-anonymous-credential`. A bad or expired credential gives `AUTHENTICATION_REQUIRED` (`401`).
4. Look up the session through the owner-scoped lookup of Spec 02. A missing or foreign session gives `NOT_FOUND` (`404`).
5. Read through `ResultsReader`. Every resource read filters on the session id. A resource id not found in that session gives the same `NOT_FOUND`.
6. Map rows to views with the Domain_Layer functions, validate against the response schema, and respond with `Cache-Control: no-store`. A schema failure gives `INTERNAL_ERROR` with no body data.

`supabase/config.toml` sets `verify_jwt = false` for the eight routes, because anonymous visitors have no JWT and the handler verifies credentials itself. A comment in the file states this, and Requirement 22.4 holds regardless of the setting.

The routes run no write. `ResultsReader` calls only functions marked `STABLE`, and the database tests assert that those functions change no row.

## Data Models

### Entity relationships

```mermaid
erDiagram
    research_sessions ||--o{ sources : has
    research_sessions ||--o| audience_profiles : has
    research_sessions ||--o{ stage_checkpoints : has
    research_sessions ||--o{ research_limitations : has
    sources ||--o{ evidence_records : "excerpted in"
    evidence_records ||--o{ claim_evidence : supports_or_contradicts
    claims ||--o{ claim_evidence : has
    pain_points ||--o{ pain_point_evidence : has
    evidence_records ||--o{ pain_point_evidence : in
    pain_points ||--o{ pain_point_claims : has
    claims ||--o{ pain_point_claims : in
    competitors ||--o{ competitor_pain_points : addresses
    pain_points ||--o{ competitor_pain_points : has
    competitors ||--o{ competitor_claims : has
    claims ||--o{ competitor_claims : in
    pain_points ||--o{ market_gaps : has
    market_gaps ||--o{ market_gap_claims : has
    pain_points ||--o{ business_opportunities : has
    business_opportunities ||--o{ opportunity_market_gaps : relies_on
    business_opportunities ||--o{ opportunity_competitors : relies_on
    business_opportunities ||--o{ opportunity_claims : has
    business_opportunities ||--|| opportunity_scores : has
    business_opportunities ||--|| opportunity_audits : has
```

Every box carries `research_session_id`, and every arrow to a parent is a composite foreign key on `(parent_id, research_session_id)`. Cache tables do not appear: no foreign key joins them to any table above (Requirement 6.15).

### Migration 1: `20261205000000_evidence_opportunities_schema.sql`

Sorts after the Spec 04 migrations (`20261204*`). It does not edit the Initial_Schema or a Spec 04 file. Each statement is safe on a database that already holds rows: add the column nullable, backfill, then set NOT NULL (Requirement 6.11). No statement drops data, so no `data-safety` marker is needed. The one constraint replacement (single-column to composite foreign keys) drops a constraint, which the Migration_Safety_Check does not classify as data loss. If the check flags it, the statement carries the marker with a comment that the replacement constraint is added in the same file.

**Parent keys (Requirement 7.1).** Each referenced table gets `UNIQUE (id, research_session_id)`: `sources`, `evidence_records`, `claims`, `pain_points`, `competitors`, `market_gaps`, `market_analyses`, `business_opportunities`.

**Columns added to existing tables.**

```sql
ALTER TABLE public.sources
  ADD COLUMN accessibility_status text NOT NULL DEFAULT 'unchecked',
  ADD COLUMN accessibility_checked_at timestamptz,
  ADD COLUMN duplicate_of_source_id uuid,
  ADD CONSTRAINT sources_accessibility_check CHECK (accessibility_status IN ('unchecked','accessible','inaccessible')),
  ADD CONSTRAINT sources_id_session_unique UNIQUE (id, research_session_id),
  ADD CONSTRAINT sources_duplicate_fk FOREIGN KEY (duplicate_of_source_id, research_session_id)
    REFERENCES public.sources (id, research_session_id) ON DELETE SET NULL (duplicate_of_source_id);
```

`ON DELETE SET NULL (column)` limits the action to the nullable column so `research_session_id` is never nulled.

```sql
-- evidence_records: session column, origin, hash. Backfill before NOT NULL.
ALTER TABLE public.evidence_records
  ADD COLUMN research_session_id uuid,
  ADD COLUMN excerpt_origin text,
  ADD COLUMN excerpt_hash text;
UPDATE public.evidence_records er SET research_session_id = s.research_session_id
  FROM public.sources s WHERE s.id = er.source_id AND er.research_session_id IS NULL;
UPDATE public.evidence_records
  SET excerpt_origin = 'search_snippet',                      -- conservative: origin of a pre-existing row is unknown
      excerpt_hash = encode(sha256(convert_to(btrim(regexp_replace(excerpt, '\s+', ' ', 'g')), 'UTF8')), 'hex')
  WHERE excerpt_origin IS NULL;
ALTER TABLE public.evidence_records
  ALTER COLUMN research_session_id SET NOT NULL, ALTER COLUMN excerpt_origin SET NOT NULL, ALTER COLUMN excerpt_hash SET NOT NULL,
  ADD CONSTRAINT evidence_records_origin_check CHECK (excerpt_origin IN ('extracted_content','search_snippet')),
  ADD CONSTRAINT evidence_records_excerpt_length CHECK (char_length(excerpt) BETWEEN 1 AND 2000),
  ADD CONSTRAINT evidence_records_id_session_unique UNIQUE (id, research_session_id),
  ADD CONSTRAINT evidence_records_source_excerpt_unique UNIQUE (source_id, excerpt_hash);
ALTER TABLE public.evidence_records DROP CONSTRAINT evidence_records_source_id_fkey;
ALTER TABLE public.evidence_records ADD CONSTRAINT evidence_records_source_session_fk
  FOREIGN KEY (source_id, research_session_id) REFERENCES public.sources (id, research_session_id) ON DELETE CASCADE;
```

The same pattern applies to `claims` (`dedupe_key` backfilled with `id::text`, `min_independent_sources smallint NOT NULL DEFAULT 1 CHECK (> 0)`, `UNIQUE (research_session_id, dedupe_key)`, and `CONSTRAINT claims_verified_is_fact CHECK (audit_status <> 'verified' OR claim_type = 'fact')`), `pain_points` (`dedupe_key`, `validation_status DEFAULT 'candidate'`, CHECKs on `observed_frequency`, `estimated_intensity`, `confidence_level`), `competitors` (`pricing_status DEFAULT 'unavailable'`, `name_key`, `CONSTRAINT competitors_pricing_documented CHECK (pricing_status <> 'documented' OR pricing IS NOT NULL)`, `UNIQUE (research_session_id, name_key)`), `market_gaps` (`title`, `dedupe_key`, `pain_point_id` NOT NULL), `business_opportunities` (`persona jsonb`, `dedupe_key`, `pain_point_id` NOT NULL, `UNIQUE (research_session_id, pain_point_id, dedupe_key)`), `opportunity_audits` (`confidence_level`, `finding_codes text[] NOT NULL DEFAULT '{}'`, `UNIQUE (business_opportunity_id)`, `CHECK (char_length(findings) <= 1000)`; the existing `findings` column holds the summary).

For `pain_point_evidence` and `opportunity_claims`, the migration adds `research_session_id`, backfills it from the parent, sets NOT NULL, drops the two single-column foreign keys, and adds composite ones (Requirement 7.3).

**Composite foreign keys on `market_analyses`, `market_gaps`, `business_opportunities`** reference `pain_points (id, research_session_id)`. For the nullable `market_analyses.pain_point_id` the default `MATCH SIMPLE` skips the check when the column is null, which is correct for the session-level Market_Context row. Two partial unique indexes make the rows idempotent: `UNIQUE (research_session_id, pain_point_id) WHERE pain_point_id IS NOT NULL` and `UNIQUE (research_session_id) WHERE pain_point_id IS NULL`.

**New tables.**

| Table | Columns beyond `id`, `research_session_id`, timestamps | Keys |
| --- | --- | --- |
| `claim_evidence` | `claim_id`, `evidence_record_id`, `stance` | unique `(claim_id, evidence_record_id)`; composite FKs to `claims` and `evidence_records` |
| `pain_point_claims` | `pain_point_id`, `claim_id` | unique pair; composite FKs |
| `competitor_pain_points` | `competitor_id`, `pain_point_id`, `coverage`, `limitation_note` (max 500) | unique pair; composite FKs |
| `competitor_claims` | `competitor_id`, `claim_id` | unique pair; composite FKs |
| `market_gap_claims` | `market_gap_id`, `claim_id` | unique pair; composite FKs |
| `opportunity_market_gaps` | `business_opportunity_id`, `market_gap_id` | unique pair; composite FKs |
| `opportunity_competitors` | `business_opportunity_id`, `competitor_id` | unique pair; composite FKs |
| `audience_profiles` | `summary`, `segments`, `communities`, `vocabulary`, `query_plan`, `market_phrases` (all jsonb), `built_without_evidence` | unique `research_session_id` |
| `research_limitations` | `stage`, `code`, `count` | unique `(research_session_id, stage, code)`; CHECK `code` in the fixed list, `count >= 0` |
| `stage_checkpoints` | `stage`, `version`, `sequence`, `state` (jsonb), `is_complete` | unique `(research_session_id, stage)` |

Each new table enables Row Level Security with no policy, revokes all privileges from `anon` and `authenticated`, and gets the `set_updated_at` trigger where it has `updated_at` (Requirements 6.12, 6.13). Every new foreign key and every `research_session_id` column gets an index (the cascade needs them).

### Migration 2: `20261205000100_evidence_opportunities_invariants.sql`

**Claim support invariant (Requirement 8.1, 8.2).**

```sql
CREATE FUNCTION public.assert_claim_support(p_claim_id uuid) RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_status text;
BEGIN
  SELECT audit_status INTO v_status FROM public.claims WHERE id = p_claim_id;
  IF NOT FOUND OR v_status <> 'verified' THEN RETURN; END IF;   -- deleted claims (cascade) and other statuses pass
  IF NOT EXISTS (
    SELECT 1 FROM public.claim_evidence ce
    JOIN public.evidence_records er ON er.id = ce.evidence_record_id AND er.research_session_id = ce.research_session_id
    JOIN public.sources s ON s.id = er.source_id AND s.research_session_id = er.research_session_id
    WHERE ce.claim_id = p_claim_id AND ce.stance = 'supports'
      AND er.excerpt_origin = 'extracted_content' AND s.accessibility_status = 'accessible'
  ) THEN
    RAISE EXCEPTION 'verified claim lacks accessible supporting evidence' USING ERRCODE = '23514';
  END IF;
END $$;
```

Four `CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` row triggers call it:

| Table and event | Claim checked |
| --- | --- |
| `claims` after insert or update of `audit_status` | `NEW.id` |
| `claim_evidence` after update or delete | `OLD.claim_id` (and `NEW.claim_id` on update) |
| `evidence_records` after update of `excerpt_origin` | each claim linked to `NEW.id` |
| `sources` after update of `accessibility_status` | each claim linked to evidence of `NEW.id` |

Deferral to commit allows one transaction to attach evidence, mark the source accessible, and set the claim `verified` in any order (Decision D7). A session cascade delete passes because the function returns when the claim row is gone (Requirement 8.3). The error message carries no row content.

**Status-write guard (DD8).** `BEFORE INSERT OR UPDATE` triggers on `claims` (column `audit_status`), `sources` (column `accessibility_status`), and `opportunity_audits` raise `42501` unless `current_setting('ph.status_write', true) = 'on'`. A claim insert with `needs_review` and a source insert with `unchecked` pass without the flag. The functions of Migration 3 call `set_config('ph.status_write', 'on', true)`, which is transaction-local.

**Score range.** The Initial_Schema CHECK already holds (Requirement 8.6). No change.

### Migration 3: `20261205000200_evidence_opportunities_functions.sql`

Every function is `LANGUAGE plpgsql SET search_path = ''`, schema-qualifies all objects, takes `p_session_id uuid`, and ends with `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role`. Write functions are `VOLATILE`. Read functions are `STABLE`.

| Function | Unit |
| --- | --- |
| `persist_audience_profile(p_session_id, p_payload, p_checkpoint)` | One Audience_Profile upsert plus checkpoint. |
| `persist_pain_point_unit(...)` | Pain_Point, its evidence, claims, `claim_evidence`, `pain_point_evidence`, `pain_point_claims`, checkpoint. |
| `persist_validation_unit(...)` | New evidence and claims for one Pain_Point, frequency, validation status, intensity, checkpoint. |
| `persist_competitor_unit(...)` | Competitor, `competitor_pain_points`, claims, evidence, links, Competitor_Analysis, checkpoint. |
| `persist_market_context(...)` | Market_Context row, indicator evidence and claims, checkpoint. |
| `persist_market_gap_unit(...)` | Gap, its claim, links, checkpoint. |
| `persist_opportunity_unit(...)` | Opportunity, persona, hypothesis claims, `opportunity_market_gaps`, `opportunity_competitors`, `opportunity_claims`, checkpoint. |
| `persist_scores_unit(...)` | `opportunity_scores` rows for a batch of opportunities, checkpoint. |
| `apply_audit_batch(...)` | Accessibility changes, duplicate marks, contradicting links, claim statuses, checkpoint. |
| `persist_opportunity_audit(...)` | Opportunity_Audit rows, Pain_Point confidence levels, checkpoint. |
| `record_source_accessibility(p_session_id, p_source_id, p_status)` | Sets the flag, status, and `accessibility_checked_at` in one statement. |
| `record_research_limitations(p_session_id, p_stage, p_items)` | Upsert by `(session, stage, code)`, count set to the new value. |
| `save_stage_checkpoint(...)`, `complete_stage_checkpoint(...)` | Checkpoint upsert and completion. |
| `record_agent_run_details(p_session_id, p_stage, p_model, p_prompt_version)` | Updates the `running` row. |
| `read_*` (nine functions) | One per `ResultsReader` method. Returns raw rows as `jsonb`. |

Idempotency comes from the unique keys:

```sql
INSERT INTO public.claims (research_session_id, statement, claim_type, min_independent_sources, dedupe_key)
SELECT p_session_id, c.statement, c.claim_type, c.min_independent_sources, c.dedupe_key
FROM jsonb_to_recordset(p_payload -> 'claims') AS c(statement text, claim_type text, min_independent_sources smallint, dedupe_key text)
ON CONFLICT (research_session_id, dedupe_key) DO UPDATE SET updated_at = now()   -- keeps type and status
RETURNING id, dedupe_key;
```

A conflict never changes `claim_type` or `audit_status`. Evidence uses `ON CONFLICT (source_id, excerpt_hash) DO UPDATE SET updated_at = now()`. Link inserts use `ON CONFLICT DO NOTHING` on their pair keys. A payload id for a source or claim is resolved with `WHERE id = x AND research_session_id = p_session_id`, and a missing row raises `P0002`, so a forged id from another session fails twice: in the function and at the composite key.

The checkpoint write is part of every unit and is monotonic:

```sql
INSERT INTO public.stage_checkpoints (research_session_id, stage, version, sequence, state)
VALUES (p_session_id, p_checkpoint ->> 'stage', (p_checkpoint ->> 'version')::int, (p_checkpoint ->> 'sequence')::int, p_checkpoint)
ON CONFLICT (research_session_id, stage) DO UPDATE
  SET state = EXCLUDED.state, sequence = EXCLUDED.sequence, version = EXCLUDED.version
  WHERE public.stage_checkpoints.is_complete = false AND public.stage_checkpoints.sequence < EXCLUDED.sequence;
```

A late duplicate carrying an older sequence changes nothing, and a completed checkpoint is never reopened.

`apply_audit_batch` runs in this order inside its single transaction: set the flag, record accessibility, mark duplicates, upsert contradicting `claim_evidence` rows, update claim statuses, save the checkpoint. The deferred triggers evaluate at commit, so the order does not matter for correctness. If any `verified` claim lacks support, the whole batch rolls back and the Evidence_Auditor receives a constraint error. That error is a defect signal, not a retry case (Error Handling).

### Checkpoint and unit schemas

```ts
// application/agents/shared/checkpoint-schemas.ts
const UsageSchema = z.object({ queries: nonNegInt, extractions: nonNegInt, analyses: nonNegInt, sources: nonNegInt }).strict();
const BaseCheckpoint = z.object({
  version: z.literal(1), sequence: nonNegInt, used: UsageSchema,
  doneKeys: z.array(z.string().max(300)).max(200), attemptsSeen: nonNegInt,
});
export const StageCheckpointSchema = z.discriminatedUnion("stage", [
  BaseCheckpoint.extend({ stage: z.literal("audience_research") }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("pain_discovery"), cursor: z.object({ batchIndex: nonNegInt }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("pain_validation"), cursor: z.object({ painPointIndex: nonNegInt }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("market_research"), cursor: z.object({ painPointIndex: nonNegInt, economicDone: z.boolean() }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("market_gap_analysis"), cursor: z.object({ painPointIndex: nonNegInt }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("opportunity_generation"), cursor: z.object({ painPointIndex: nonNegInt }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("opportunity_evaluation"), cursor: z.object({ batchIndex: nonNegInt }).strict() }).strict(),
  BaseCheckpoint.extend({ stage: z.literal("evidence_audit"), cursor: z.object({ lastClaimKey: z.string().max(300).nullable(), phase: z.enum(["claims", "opportunities"]) }).strict() }).strict(),
]);
```

`used` tracks the stage's own consumption of its allotment. After an interrupted attempt the handler reloads it and does not spend more than the allotment, even when the cache is disabled.

Agent Output_Schemas are strict Zod objects with bounded strings and arrays and no URL-bearing field. A shared `noUrl` refinement rejects any string value matching a URL scheme pattern, so a fabricated URL anywhere in an output fails the whole schema (Requirement 10.2). Each schema carries `insufficientEvidence: z.boolean()` and a `schemaVersion` literal. The Prompt_Version table:

| Analysis | Prompt_Version | Output_Schema_Version |
| --- | --- | --- |
| Audience | `pain-hunter.audience@2` | 1 |
| Pain discovery | `pain-hunter.discovery@3` | 1 |
| Pain validation | `pain-hunter.validation@2` | 1 |
| Competitors | `market-hunter.competitors@2` | 1 |
| Market gaps | `market-hunter.gaps@2` | 1 |
| Opportunity generation | `opportunity-architect.generation@2` | 1 |
| Opportunity evaluation | `opportunity-architect.evaluation@2` | 1 |
| Evidence judgment | `evidence-auditor.judgment@2` | 1 |

Each `analyze` call passes `{ agentType, promptVersion, outputSchemaVersion, parameters }` in its Analysis_Descriptor, so the Spec 04 cache key separates versions (Requirement 9.8).

### In-memory doubles: the rules they share with the database

The in-memory `EvidenceStore` and `FindingsStore` enforce, with the same observable results:

1. A link whose parents are in different sessions is rejected with a typed `CROSS_SESSION_LINK` error and no state change.
2. A row whose session differs from its parent's session is rejected.
3. Evidence is unique per `(source, excerptHash)`. Claims are unique per `(session, dedupeKey)`. Re-persisting returns the existing id and leaves type and status unchanged.
4. A claim cannot be set `verified` unless a `supports` link to an `extracted_content` Excerpt on an `accessible` source exists. The check runs at the end of each public operation, which models commit-time evaluation.
5. `verified` requires `claim_type = fact`.
6. A checkpoint with a lower or equal `sequence` than the stored one is ignored, and a completed checkpoint is never reopened.
7. Deleting a session removes every dependent row.

The Port_Contract_Suites assert these seven rules on both implementations (Requirement 27.8).

### Configuration

`AgentSettings` is built in `application/agents/agent-settings.ts` from the validated `AgentEnv`, the `ProviderConfiguration`, and the `PipelineSettings`. It rejects a configuration where `AGENT_TIME_MARGIN_MS >= PIPELINE_WORKER_BUDGET_MS` or `EVIDENCE_EXCERPT_MAX_CHARS` exceeds the contract ceiling, naming both variables. `.env.example` gains six variables in the Server_Secrets group with the reference values of Decision D20.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Per Decision D14 and `.kiro/steering/testing.md` section 12, **only Property 1** uses `fast-check`. Every other property is an exhaustive or parametrized Vitest test over an explicit, hand-written, finite fixture list, as in the Research Core and Provider Integration designs. The domains involved (the eight stages, five audit statuses, three frequency tiers, a fixed table of limit combinations) are small and fully enumerable.

### Prework reflection (redundancy pass)

- Requirement 27's four assertions (links stay in one session, cache invalidation leaves evidence alone, `verified` keeps accessible support, Trace_Bundle references stay in the session) are **one** generator-based property checked after every operation of one generated trace. Four separate properties would re-run the same generator.
- Requirement 8.1's database trigger and Requirement 27.5's store rule are the same invariant on two implementations. The property tests the in-memory model. The Port_Contract_Suite (Property 11) asserts that both implementations obey the same rules, and the database tests assert the triggers directly.
- Requirement 20.7 (claim status) and 20.8 (opportunity status) stay separate because they take different inputs and have different rule orders.
- Requirement 13.3 (frequency), 13.4 (validation status), and 19.1 and 19.2 (confidence) are small mappings over counts and statuses and are combined into one property each for derivation of a stored level (Property 6).
- Requirement 10.3 to 10.6 (Excerpt verification and number checks) form one property because both functions take the same fixture shape.
- The `404` equivalence (22.5) is one property over the route matrix rather than one per route, because all eight routes share one authorization function.

### Property 1: Evidence relationships stay intact under every generated operation sequence

This is the one property implemented with `fast-check` (Decision D14). For all sequences of operations over the in-memory `EvidenceStore`, `FindingsStore`, and the Spec 04 in-memory cache double, drawn from: persist a Pool_Source (in one of two sessions), persist an Evidence_Record, persist a Claim, link an Evidence_Record to a Claim (including pairs from different sessions), link a Claim to a Pain_Point, set a Source_Accessibility, set a Claim Audit_Status, remove a link, and apply each Cache_Invalidation_Mode, the state after every operation SHALL satisfy:

1. Every persisted link resolves to parents inside one Research_Session, and an operation that would create a link across sessions is rejected with no state change.
2. The sets of Pool_Source and Evidence_Record identifiers after a Cache_Invalidation_Mode operation equal the sets before it.
3. No Claim with Audit_Status `verified` lacks at least one `supports` link to an Evidence_Record with origin `extracted_content` on an `accessible` Pool_Source, and an operation that would violate this is rejected with no state change.
4. For every Opportunity, the reference set returned by its Trace_Bundle is a subset of the persisted Pool_Source, Evidence_Record, Claim, and Pain_Point identifiers of the same Research_Session.

**Validates: Requirements 7.4, 8.1, 8.2, 14.4, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.7**

Implementation: `fast-check` (the root development dependency added by Spec 04), `numRuns` at least 100, run under Vitest in `supabase/functions/research/testing/evidence-integrity.property.test.ts`. The test prints the seed on failure through `fast-check`'s own report and passes `verbose` so the shrunk counterexample appears in the output. The arbitraries live in `testing/arbitraries/evidence-operations.arbitrary.ts`. Identifiers come from a small pool (two sessions, four sources, six claims) so that generated sequences collide often and exercise duplicates, reorderings, and removals.

```ts
// Feature: evidence-and-opportunities, Property 1: evidence relationships stay intact under every generated operation sequence
```

### Property 2: Allotments never exceed the Scope_Limits and reproduce the reference table

For all limit combinations in a fixed list (the reference values 40, 24, 20, 16, and at least three other valid combinations, including limits smaller than the number of stages), `computeAllotments` returns allotments whose per-resource sum plus the Reserve equals the limit and never exceeds it, keeps every zero-weight entry at zero, and, for the reference values, returns exactly the table of Decision D3.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 3: Excerpt and number verification accepts only verbatim, bounded text

For all cases in a fixed table (exact span, span with different whitespace, span with different case, span not in the content, span present only in an unrelated source, empty after normalization, longer than the maximum, snippet-origin span present and absent in the snippet), `verifyExcerpt` accepts exactly the verbatim cases and returns the original text span from the source, rejects every other case with its typed reason, and returns a reason that contains none of the rejected text. For all fact statements and Excerpt lists in a fixed table (integer, decimal, percentage, currency, grouped digits, no numbers), `verifyFactNumbers` returns true if and only if every numeric token of the statement appears in at least one Excerpt.

**Validates: Requirements 10.3, 10.4, 10.5, 10.6, 10.10**

### Property 4: Source independence merges duplicates and copies and keeps distinct sources apart

For all source sets in a fixed list (equal content hashes, Excerpt shingle containment at 0.79 and 0.80, content that cites another source's canonical URL, a set of unrelated sources, a single source), `independentSourceCount` equals the number of groups that `dependentGroups` returns, merges exactly the sources that satisfy one of the three rules of Requirement 14.6, and never exceeds the number of Evidence_Records supplied.

**Validates: Requirements 14.5, 14.6, 14.7**

### Property 5: Derived levels follow the fixed tables

For all Independent_Source_Count values from 0 to 6, `observedFrequency` returns `isolated` for 1, `recurring` for 2 and 3, and `widespread` for 4 and above, and `validationStatus` returns `validated` exactly for counts of 2 and above. For all combinations in a fixed table of `(independentCount, sourceTypeCount, hasContradictedClaim)`, `painPointConfidence` returns the level of Requirement 19.1. For all pairs of a Pain_Point level and an Audit_Status, `auditConfidence` returns the lower of the Pain_Point level and the level mapped from the status.

**Validates: Requirements 13.3, 13.4, 19.1, 19.2, 19.4**

### Property 6: Claim status derivation follows the ordered rules and never verifies without accessible support

For all `ClaimSupport` values in a fixed table that covers each of the five Audit_Statuses, each ordering conflict (contradicted and verified inputs together, verified and inaccessible together), each claim type, and each source accessibility, `deriveClaimStatus` returns the status of the first matching rule of Requirement 20.7. It returns `verified` only when the claim type is `fact` and the independent count of verified, entailing, `extracted_content`, `accessible` support is at least `minIndependentSources`. It never returns `verified` when every supporting source is `inaccessible` or `unchecked`, when the support is snippet-origin only, or when the type is not `fact`.

**Validates: Requirements 15.8, 20.7, 20.11**

### Property 7: Opportunity status derivation follows the ordered rules

For all lists of `(claimType, status)` pairs in a fixed table, `deriveOpportunityStatus` returns `contradicted` when any claim is `contradicted`, otherwise `needs_review` when a `fact` is `needs_review`, otherwise `verified` when at least one `fact` exists and every `fact` is `verified`, otherwise `partially_supported` when any claim is `verified` or `partially_supported`, and otherwise `unsupported`.

**Validates: Requirements 20.8**

### Property 8: Score rules keep estimates labeled and null without evidence

For all `(dimension, evidence)` cases in a fixed table, a Score_Dimension holds an integer from 0 to 100 or null, `existing_spending` and `willingness_to_pay` are null unless a linked claim has `commercial` support, `frequency` depends only on the observed frequency and independent count, `competition` depends only on the linked coverages and is higher for stronger coverage, and the response mapping yields the direction `higher_is_worse` for `competition` and `higher_is_better` for the other seven and the label `ai_estimate` for all eight.

**Validates: Requirements 18.9, 18.10, 18.11, 18.13**

### Property 9: The Persona validator rejects quotations, URLs, and markup

For all persona fixtures in a table (valid persona, a quoted span of three words, a quoted span of four words, a nested quotation, a URL in a text field, an HTML tag, a missing label, an extra field), `validatePersona` accepts exactly the valid persona with the `ai_synthesized` label, and rejects the others with `QUOTED_SPAN`, `EMBEDDED_URL`, `MARKUP`, or `SCHEMA`.

**Validates: Requirements 18.5, 18.6, 18.7**

### Property 10: Output_Schemas reject unknown fields, URLs, and out-of-bound values

For all Output_Schemas (one per analysis kind) and all fixtures in a fixed table (valid, unknown field, URL-bearing string, string over its bound, array over its bound, wrong type, missing field), the schema accepts exactly the valid fixture. An Agent_Handler that receives a schema-invalid response lets `INVALID_OUTPUT` propagate and persists nothing, and one that receives a valid response with an unresolvable handle persists the remaining valid items and records `items_discarded` with the count.

**Validates: Requirements 9.4, 10.1, 10.2, 10.8, 10.9, 3.10**

### Property 11: Persistence is idempotent, session-scoped, and equal across implementations

For all unit fixtures in a fixed list (one per Port method) and for each implementation (the in-memory double and the Supabase implementation), persisting the unit twice leaves one set of rows and returns the same identifiers, a unit that references a source of another session is rejected with no state change, a checkpoint with a lower sequence is ignored, and a completed checkpoint is not reopened.

**Validates: Requirements 14.2, 14.9, 15.3, 21.2, 21.3, 21.4, 21.11, 27.8**

### Property 12: A resumed stage repeats no completed operation and never completes a failed stage

For all stage scenarios in a fixed list (interrupted after a search, after an extraction, after an analysis batch, and after the last unit, for each of the eight stages), a handler resumed from the stored checkpoint issues no search, extraction, or analysis that the checkpoint records as complete, produces the same final rows as an uninterrupted run, and resolves `completed` only after every required output is persisted. A provider failure at each of the eight stages leaves the session `failed` and never `completed`.

**Validates: Requirements 3.4, 3.5, 3.7, 3.8, 21.10, 28.8**

### Property 13: Results routes expose only the owner's data and answer missing and foreign resources identically

For all request cases in a fixed matrix (owner, other user, another anonymous session, expired credential, missing credential, a resource id from another session, an unknown id, and a malformed, unknown, or repeated parameter), each of the eight routes responds with the same status and body shape for a missing and a foreign session or resource (`404 NOT_FOUND`), `401` for a bad credential, `400 VALIDATION_FAILED` for a bad parameter, and `200` with a body that passes its response schema and contains no owner identifier, credential, Credential_Hash, checkpoint state, or query plan only for the owner.

**Validates: Requirements 22.2, 22.3, 22.4, 22.5, 22.6, 26.5**

### Property 14: AgentEnvSchema rejects every invalid variable and names it

For all environment fixtures in a table (each of the six variables missing, empty, zero, negative, fractional, in exponent form, above the safe integer, and valid), `parseAgentEnv` succeeds exactly for the all-valid fixture and otherwise fails with an error that names the variable and does not contain its value. For fixtures where `AGENT_TIME_MARGIN_MS` is equal to or above `PIPELINE_WORKER_BUDGET_MS`, `toAgentSettings` fails naming both variables.

**Validates: Requirements 25.1, 25.2, 25.3, 25.4**

Each property after Property 1 is a single parametrized Vitest test tagged:

```ts
// Feature: evidence-and-opportunities, Property 6: claim status derivation follows the ordered rules and never verifies without accessible support
```

## Error Handling

### Failure classification

The Agent_Handlers throw nothing of their own for provider, budget, or timeout conditions. The Spec 04 Stage_Runner classifies the typed errors that propagate. This spec adds three error types, all internal and none retryable:

| Error | Raised when | Stage_Runner outcome |
| --- | --- | --- |
| `CheckpointCorruptError` | A stored checkpoint fails `StageCheckpointSchema`. | `internal_error`, job fails. The message names the stage and no state content. |
| `PersistenceError` | A database function returns an error. | `internal_error`. Carries a code only, never the connection string, SQL text, or row content (Requirement 21.6). |
| `InvariantViolationError` | A database invariant rejected a unit (constraint code `23514` from the `verified` check). | `internal_error`. Signals a defect, since the domain functions should have prevented it. |

Provider errors, `BudgetExceededError`, and the abort signal propagate unchanged and unmodified (Requirement 3.9, 3.10).

### Handling by cause

| Situation | Handling |
| --- | --- |
| Schema-invalid AI response | `INVALID_OUTPUT` propagates, non-retryable, session fails with `invalid_output` (Decision D16). |
| Unknown handle, non-verbatim Excerpt, absent number, duplicate item | The item is discarded and counted under `items_discarded`. Valid items persist. |
| Every item of a required output discarded | Stage completes with `insufficient_evidence`. A session with no findings is a valid `completed` result. |
| Allotment exhausted | Handler proceeds with persisted results and records `allotment_exhausted`. No Provider_Port call. |
| Deadline guard fires, attempts remain | Progress persisted, `continue`. |
| Deadline guard fires on the last attempt | Best subset persisted, `stage_truncated`, `completed`. |
| Extraction `CONTENT_BLOCKED` in the audit | Source marked `inaccessible`. Claims that rest on it cannot become `verified`. |
| Extraction other `ProviderError` in the audit | Source stays `unchecked`. The error propagates only if the stage cannot continue without it. For `evidence_audit` the claim becomes `needs_review`. |
| Persona rejected | Opportunity stored with null Persona, `persona_rejected` recorded. |
| Region maps to no country | Economic call skipped, `no_economic_context` recorded. |
| Economic indicator value null | Reported as unavailable. No zero or estimate is stored. |
| Duplicate stage delivery | Unique keys make every unit a no-op and the monotonic checkpoint ignores stale writes. |

### Route errors

The routes map every failure through the Spec 02 Error_Mapper to an `ApiError`: `VALIDATION_FAILED` (`400`), `AUTHENTICATION_REQUIRED` (`401`), `NOT_FOUND` (`404`), `METHOD_NOT_ALLOWED` (`405`), `INTERNAL_ERROR` (`500`). The response never carries stack traces, causes, owner identifiers, credentials, SQL text, or rejected input values. A response that fails its own schema becomes `INTERNAL_ERROR` with no data. Log entries carry a request id, route name, status, and duration, and never the credential, token, or query string.

### Failure safety

A failed unit rolls back in full, including its checkpoint update, so the stored checkpoint always describes persisted data. Previously committed units stay valid. No handler failure marks the session `completed`, because only the Stage_Runner advances the session and only after the job is persisted as completed.

## Testing Strategy

Mapped onto `.kiro/steering/testing.md`. The default suite needs no network, no provider credential, and no database. Database tests run only through `pnpm test:db` against a local or isolated target.

### Property-based testing applicability

Property-based testing applies to one area: evidence relationship integrity (Property 1). It is a pure in-memory model with a wide operation space where ordering and collisions matter, and a counterexample found by shrinking is directly actionable. It does not apply elsewhere: the other rules are small enumerable tables, the persistence layer is database behavior, and the agents are scripted-double scenarios. Property 1 uses `fast-check` with at least 100 runs. No library is implemented from scratch and no dependency is added by this spec.

### Unit tests (`testing.md` section 3.1)

Colocated with their modules: allotment, excerpt and number verification, source independence, frequency and confidence, claim and opportunity status, score rules, Persona validator, region-to-country lookup, normalization helpers, Source_Handle mapping, checkpoint schema, `AgentEnvSchema`, `AgentSettings` cross-field checks. Properties 2 to 10 and 14 are implemented here.

### Agent tests (`testing.md` section 5)

Over scripted `LLMProvider`, `SearchProvider`, `ExtractionProvider`, and `EconomicDataProvider` doubles from Spec 03 and the Spec 04 Facade doubles. The shared fixture file `testing/agent-fixtures.ts` provides sources, search results, extracted content, and scripted LLM responses.

For every Output_Schema kind, a case each for: a valid response, invalid JSON, a missing field, a wrong type, an unsupported claim, a missing evidence reference, a fabricated Source_Handle, a fabricated URL, a non-verbatim Excerpt, a number absent from the Excerpts, duplicate findings, contradictory evidence, an empty response, a provider failure, and a changed Prompt_Version that bypasses the cached analysis.

Agent-specific assertions:

- **Pain Hunter.** At least two distinct source types combined and one `web` search in `pain_discovery`. Evidence references preserved. No invented testimonial: every user statement equals a stored Excerpt. Observations and assumptions kept in separate claim types. A weak Pain_Point stays visible with low confidence, and the web lists it in the separate "Weak signals" section (Application Requirements 14.12 and 15.8).
- **Market Hunter.** At least two source types combined. Competitors linked to the right Pain_Points. Documented pricing kept apart from `unavailable`. One Competitor_Analysis per Pain_Point. Null indicator values reported as unavailable.
- **Opportunity Architect.** Generation reads only persisted findings. Links to Pain_Points, gaps, competitors, and claims preserved. Facts kept apart from hypotheses. Scores null when commercial evidence is absent. A Persona with a four-word quotation is rejected.
- **Evidence Auditor.** Unsupported claims identified. A contradicting verified Excerpt yields `contradicted`. The five statuses distinguished over a table. An inaccessible source never yields `verified`. A snippet-only claim stops at `partially_supported`.

An adversarial fixture contains instruction-like text, a forged Source_Handle, and a forged boundary marker. The test asserts that no Audit_Status changes, no unknown URL enters storage, and the output format does not change (Requirement 26.2). A second fixture asserts that the system instruction string equals the Prompt_Version constant for every call.

### Pipeline tests (`testing.md` section 8)

An end-to-end run through all eight stages with the eight handlers registered in the Spec 04 `HandlerRegistry` over the in-memory doubles. It asserts the stage order, the rows each stage persisted, zero `BudgetExceededError`, and the final status `completed`. Failure tests inject a provider failure at each of the eight stages and assert `failed`. A `continue` test asserts the re-invoked handler repeats no operation (Property 12). A duplicate-delivery test asserts no duplicate rows. A test with no validated Pain_Point asserts that the later stages complete with the `no_validated_pain_points` limitation.

### Contract tests (`testing.md` section 3.3)

Port_Contract_Suites for the five Ports, each run once against its in-memory double and once against its Supabase implementation in `pnpm test:db` (Property 11). Schema contract tests for each Output_Schema, each response schema, the Persona schema, the checkpoint schema, the limitation codes, and `AgentEnvSchema`, with malformed and adversarial inputs.

### Integration and database tests (`testing.md` sections 3.2, 9)

In `supabase/tests/db/`, reusing `helpers.ts` seed builders:

- Every new constraint and unique key, and the migration applied to a database that already holds a session with sources and evidence.
- One cross-session rejection test and one same-session acceptance test per link table, and a session delete that cascades every dependent row (Requirement 7.7).
- The `verified` invariant: each rejection (no support, snippet-only support, inaccessible source, deleted link, changed stance, source flipped to `inaccessible`) and the accepted sequence in one transaction (Requirement 8.7).
- The status-write guard: a direct update to `audit_status`, `accessibility_status`, or `opportunity_audits` without the function is rejected.
- Privileges and Row Level Security: `anon` and `authenticated` cannot select from any new table or execute any new function, and the functions are executable by `service_role`.
- Cache survival: after each Cache_Invalidation_Mode, every Pool_Source and Evidence_Record still exists.
- Read functions are `STABLE` and change no row.

### Route tests (`testing.md` section 10)

For each of the eight routes: method and parameter rejection, the authorization matrix of Property 13, the `404` equivalence, response schema validation, the absence of credentials, owner identifiers, checkpoint state, and stack traces in every body and log line, and `Cache-Control: no-store`. Tests run the handler function over the in-memory composition with a fake Auth verifier.

### Security tests (`testing.md` section 10)

Prompt injection fixtures (above). Unauthorized read attempts across sessions. A forged session id in a Port call (rejected by Property 11). A URL-bearing AI output (rejected by Property 10). Rendering safety is covered by the response-schema rule that Excerpts and AI text are plain strings with no markup field, and that source URLs accept only `http` and `https`.

### Reliability tests (`testing.md` section 11)

Provider unavailable, rate-limited, and timing out at each stage (typed `ProviderError` doubles). Invalid AI response. Duplicate delivery. Interrupted execution through the abort signal, asserting no partial unit. Partial persistence failure through a store double that throws after N calls, asserting the previous units stay and the checkpoint matches them.

### Quality checks

Type checking and lint cover every new file. `deno check` runs on `mod.ts` and the eight route entries. `pnpm check` runs the schema drift check and the Migration_Safety_Check on the three new migrations. The existing tests of Specs 01 to 04 keep their assertions unchanged.

## Requirements Traceability

| Requirement | Design section(s) |
| --- | --- |
| 1 (Location, Layering) | Layout; Layering; Architecture_Test checks |
| 2 (Dependence on Specs 03 and 04) | Dependency on Specs 03 and 04; Search plans |
| 3 (Mapping and Registration) | Stage-to-agent mapping; Handler execution flow; Property 12 |
| 4 (Allotment) | Allotment of the Scope_Limits; Search plans; Property 2 |
| 5 (Source Diversity) | Search plans; Agent_Handlers; Routes |
| 6 (Migration) | Migration 1; Migration 3 |
| 7 (Cross-Session Integrity) | Migration 1 composite keys; Property 1; Property 11 |
| 8 (Database Invariants) | Migration 2; Property 1; Property 6 |
| 9 (Prompts and Output Contracts) | Untrusted content handling; Prompt_Version table; Property 10 |
| 10 (Reference Integrity) | Domain_Layer verifier; Property 3; Property 10 |
| 11 to 13 (Pain Hunter) | `audience_research`, `pain_discovery`, `pain_validation`; Properties 3, 5 |
| 14 (Evidence Registry) | Migration 1; Domain_Layer source independence; Property 4 |
| 15 (Claims System) | Domain_Layer claim status; Property 6; Property 11 |
| 16, 17 (Market Hunter) | `market_research`, `market_gap_analysis` |
| 18 (Opportunity Architect) | `opportunity_generation`, `opportunity_evaluation`; Properties 8, 9 |
| 19 (Confidence) | Domain_Layer confidence; Property 5 |
| 20 (Evidence Auditor) | `evidence_audit`; Properties 6, 7 |
| 21 (Ports, Atomicity) | Application_Layer Ports; Migration 3; Property 11 |
| 22 to 24 (Routes) | Routes; Contracts_Package additions; Property 13 |
| 25 (Configuration) | Configuration; AgentEnvSchema; Property 14 |
| 26 (Security) | Untrusted content handling; Error Handling; Route tests; Security tests |
| 27 (Property Test) | Property 1; Testing Strategy |
| 28 (Testing) | Testing Strategy |
| 29 (Documentation) | Tooling and repository edits |
| 30 (Completion) | Quality checks; Testing Strategy |

## Tooling and repository edits this spec makes

These are edits that implementation tasks perform. This design phase edits none of them.

- **`vitest.config.mjs`**: add the eight route directories to `test.include`.
- **`supabase/config.toml`**: add the eight functions with `verify_jwt = false` and a comment that the handler verifies credentials itself (Requirement 22.13).
- **`.env.example`**: six variables in the Server_Secrets group with reference values and one-line comments (Requirement 25.5).
- **`CONTRIBUTING.md`**: a new "Evidence and Opportunities" subsection covering the agent layout, the stage-to-agent mapping, the allotment table, the Evidence Registry link tables and invariants, the eight routes and their authorization, how to run the agent and database tests, how to add a Prompt_Version, the score heuristics, the `fast-check` guard note of Decision D14, and the rule that routes return data for any Session_Status (Requirement 29).
- **`packages/contracts/src/index.ts`**: export the new enums, `AgentEnvSchema`, and the response schemas.
- **No new dependency.** `fast-check` comes from Spec 04.
