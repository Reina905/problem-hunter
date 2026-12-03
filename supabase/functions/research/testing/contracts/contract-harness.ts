import type { SourceType } from "@problem-hunter/contracts";
import { expect } from "vitest";
import type { AgentRunRecorder } from "../../application/ports/agent-run-recorder.ts";
import type { CheckpointStore, StageCheckpoint } from "../../application/ports/checkpoint-store.ts";
import type { EvidenceInput, EvidenceStore } from "../../application/ports/evidence-store.ts";
import type {
  CompetitorUnit,
  FindingsStore,
  MarketContextUnit,
  MarketGapUnit,
  OpportunityAuditUnit,
  OpportunityUnit,
  PainPointUnit,
  ScoresUnit,
  ValidationUnit,
} from "../../application/ports/findings-store.ts";
import type { ResultsReader } from "../../application/ports/results-reader.ts";
import type { ResearchStage } from "../../application/ports/stage-scheduler.ts";

/**
 * Shared pieces of the evidence Port_Contract_Suites (task 6.7).
 *
 * The five evidence Ports are views of one store, so the suites share one harness.
 * A harness gives the suites the five Ports plus the few operations no Port offers
 * because the pipeline, not the Ports, performs them: creating a session, seeding a
 * Pool_Source, starting a running agent run, removing a session, and reading back the
 * recorded run details. The in-memory harness wraps `InMemoryEvidenceData` (task 6.8).
 * The Supabase harness inserts real rows and reads `agent_runs` (task 15.4).
 *
 * Everything else a suite asserts goes through Port methods.
 */

export interface ContractSourceInput {
  readonly sourceType: SourceType;
  readonly url: string;
  /** Text an extracted Excerpt may quote. Defaults to null (no extraction). */
  readonly extractedContent?: string | null;
}

export interface RecordedRunDetails {
  readonly model: string | null;
  readonly promptVersion: string | null;
}

export interface ContractHarness {
  readonly evidenceStore: EvidenceStore;
  readonly findingsStore: FindingsStore;
  readonly checkpointStore: CheckpointStore;
  readonly agentRunRecorder: AgentRunRecorder;
  readonly resultsReader: ResultsReader;
  /** Inserts a research session and returns its id. Every call returns a distinct id. */
  createSession(): Promise<string>;
  /** Inserts an `unchecked` Pool_Source of the session and returns its id. */
  seedSource(sessionId: string, input: ContractSourceInput): Promise<string>;
  /** Inserts the single `running` agent run of a stage and returns its id. */
  startRun(sessionId: string, stage: ResearchStage): Promise<string>;
  /** Ends a run, so `recordRun` no longer finds it. */
  finishRun(runId: string): Promise<void>;
  /** Reads the recorded model and Prompt_Version of a run. Null when the run is gone. */
  readRun(runId: string): Promise<RecordedRunDetails | null>;
  /** Deletes the session. Rule 7: every dependent row goes with it. */
  removeSession(sessionId: string): Promise<void>;
}

export type ContractHarnessFactory = () => ContractHarness | Promise<ContractHarness>;

export const UNKNOWN_ID = "00000000-0000-4000-8000-00000000ffff";

export const ALL_STAGES: readonly ResearchStage[] = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
];

/** Returns the first element, or fails the test with a clear label. */
export function first<T>(items: readonly T[], label: string): T {
  const item = items[0];
  if (item === undefined) throw new Error(`Expected at least one ${label}`);
  return item;
}

export function checkpointFor(stage: ResearchStage, sequence: number): StageCheckpoint {
  const base = {
    version: 1 as const,
    sequence,
    used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
    doneKeys: [] as string[],
    attemptsSeen: 0,
  };
  switch (stage) {
    case "audience_research":
      return { ...base, stage };
    case "pain_discovery":
      return { ...base, stage, cursor: { batchIndex: sequence } };
    case "pain_validation":
      return { ...base, stage, cursor: { painPointIndex: sequence } };
    case "market_research":
      return { ...base, stage, cursor: { painPointIndex: sequence, economicDone: false } };
    case "market_gap_analysis":
      return { ...base, stage, cursor: { painPointIndex: sequence } };
    case "opportunity_generation":
      return { ...base, stage, cursor: { painPointIndex: sequence } };
    case "opportunity_evaluation":
      return { ...base, stage, cursor: { batchIndex: sequence } };
    case "evidence_audit":
      return { ...base, stage, cursor: { lastClaimKey: null, phase: "claims" } };
  }
}

// --- unit builders --------------------------------------------------------

export const PAIN_EXCERPT = "I waste hours chasing late invoices every month";
export const PAIN_CLAIM = "Freelancers lose hours chasing late invoices";

export function excerptInput(
  sourceId: string,
  excerpt: string = PAIN_EXCERPT,
  overrides: Partial<EvidenceInput> = {},
): EvidenceInput {
  return {
    sourceId,
    excerpt,
    excerptOrigin: "extracted_content",
    evidenceClass: "direct",
    ...overrides,
  };
}

export function painPointUnit(
  sourceId: string,
  overrides: Partial<PainPointUnit> = {},
): PainPointUnit {
  return {
    title: "Invoice chasing",
    description: "Late payments force freelancers to chase clients by hand.",
    affectedAudience: "Freelancers",
    category: "finance",
    consequences: ["Lost billable hours"],
    currentSolutions: ["Spreadsheet reminders"],
    evidence: [excerptInput(sourceId)],
    claims: [{ statement: PAIN_CLAIM, claimType: "fact", minIndependentSources: 1, evidence: [0] }],
    ...overrides,
  };
}

export function validationUnit(
  painPointId: string,
  overrides: Partial<ValidationUnit> = {},
): ValidationUnit {
  return {
    painPointId,
    estimatedIntensity: "high",
    observedFrequency: "recurring",
    validationStatus: "validated",
    independentSourceCount: 2,
    evidence: [],
    claims: [],
    ...overrides,
  };
}

export function competitorUnit(
  painPointIds: readonly string[],
  overrides: Partial<CompetitorUnit> = {},
): CompetitorUnit {
  return {
    name: "InvoiceBot",
    competitorType: "direct",
    websiteUrl: "https://invoicebot.example.com",
    features: ["Invoice templates"],
    businessModel: "Subscription",
    limitations: ["No automated reminders"],
    pricingStatus: "unavailable",
    pricing: null,
    painPointLinks: painPointIds.map((painPointId) => ({
      painPointId,
      coverage: "partial" as const,
      limitationNote: null,
      analysisSummary: "Covers invoicing, not collection.",
    })),
    evidence: [],
    claims: [],
    ...overrides,
  };
}

export function marketGapUnit(
  painPointId: string,
  overrides: Partial<MarketGapUnit> = {},
): MarketGapUnit {
  return {
    painPointId,
    title: "No automated collection",
    description: "No documented product automates payment reminders for freelancers.",
    evidence: [],
    claims: [],
    ...overrides,
  };
}

export function marketContextUnit(
  sourceId: string,
  overrides: Partial<MarketContextUnit> = {},
): MarketContextUnit {
  return {
    indicators: [
      { indicatorCode: "NY.GDP.PCAP.CD", countryCode: "CL", year: 2022, value: 15355, sourceId },
    ],
    evidence: [],
    claims: [],
    ...overrides,
  };
}

export function opportunityUnit(
  painPointId: string,
  overrides: Partial<OpportunityUnit> = {},
): OpportunityUnit {
  return {
    painPointId,
    name: "Reminder autopilot",
    shortDescription: "Sends invoice reminders for freelancers.",
    description: "A service that sends invoice reminders on a schedule.",
    targetCustomers: "Freelancers who invoice by hand.",
    proposedSolution: "Scheduled reminders tied to the invoice due date.",
    valueProposition: "Fewer hours spent chasing payments.",
    mainFeatures: ["Scheduled reminders"],
    differentiation: "Focused on collection.",
    businessModel: "Subscription",
    monetizationStrategy: "Monthly plan",
    pricingHypotheses: "A low monthly price per seat.",
    goToMarketStrategy: "Freelancer communities.",
    initialReleaseScope: "Email reminders.",
    preliminaryFeasibility: "Feasible with existing email APIs.",
    risksAndAssumptions: ["Clients ignore reminders"],
    successMetrics: ["Days to payment"],
    persona: null,
    marketGapIds: [],
    competitorIds: [],
    claimIds: [],
    hypotheses: [],
    ...overrides,
  };
}

export function scoresUnit(opportunityId: string): ScoresUnit {
  return {
    opportunities: [
      {
        opportunityId,
        scores: [
          { dimension: "frequency", value: 70, rationale: "Recurs across sources." },
          { dimension: "competition", value: null, rationale: null },
        ],
      },
    ],
  };
}

export function auditUnit(opportunityId: string, painPointId: string): OpportunityAuditUnit {
  return {
    audits: [
      {
        opportunityId,
        auditStatus: "partially_supported",
        confidenceLevel: "medium",
        findingCodes: ["single_source_type"],
        summary: "Automated audit. Not a guarantee.",
      },
    ],
    painPointConfidence: [{ painPointId, confidenceLevel: "medium" }],
  };
}

// --- scenario ---------------------------------------------------------------

export interface SeededResearch {
  readonly sessionId: string;
  readonly sourceIds: readonly string[];
  readonly painPointId: string;
  readonly competitorId: string;
  readonly marketGapId: string;
  readonly opportunityId: string;
  /** Id of the claim the audit marks `verified` (audited scenario only). */
  readonly verifiedClaimId: string;
  /** Id of the claim that receives a contradicting link (audited scenario only). */
  readonly contradictedClaimId: string;
  /** Id of the contradicting evidence's source. */
  readonly contradictingSourceId: string;
}

/**
 * Builds one realistic session through Port methods only: a pain point with two
 * claims, a validation, a competitor, a market gap, a market context, an opportunity
 * with scores and a hypothesis, and (when `audited`) an audit batch and Opportunity_Audit.
 */
export async function seedResearch(
  harness: ContractHarness,
  sessionId: string,
  options: { readonly audited?: boolean } = {},
): Promise<SeededResearch> {
  const { findingsStore, evidenceStore } = harness;
  const communitySource = await harness.seedSource(sessionId, {
    sourceType: "community",
    url: `https://forum.example.com/${sessionId}/invoices`,
    extractedContent: `${PAIN_EXCERPT}. Nobody pays on time.`,
  });
  const reviewSource = await harness.seedSource(sessionId, {
    sourceType: "reviews",
    url: `https://reviews.example.com/${sessionId}/invoicebot`,
    extractedContent: "Reminders are manual in every tool I tried. Pricing starts at 10 per month.",
  });
  const statisticsSource = await harness.seedSource(sessionId, {
    sourceType: "official_statistics",
    url: `https://data.example.org/${sessionId}/gdp`,
    extractedContent: "GDP per capita, current US dollars.",
  });

  const interpretation = "Existing tools leave reminders to the user";
  const { painPointId } = await findingsStore.persistPainPointUnit(
    sessionId,
    painPointUnit(communitySource, {
      evidence: [
        excerptInput(communitySource),
        excerptInput(reviewSource, "Reminders are manual in every tool I tried"),
      ],
      claims: [
        { statement: PAIN_CLAIM, claimType: "fact", minIndependentSources: 1, evidence: [0] },
        {
          statement: interpretation,
          claimType: "interpretation",
          minIndependentSources: 1,
          evidence: [1],
        },
      ],
    }),
    checkpointFor("pain_discovery", 1),
  );
  await findingsStore.persistValidationUnit(
    sessionId,
    validationUnit(painPointId),
    checkpointFor("pain_validation", 1),
  );
  const competitorClaim = "InvoiceBot has no automated reminders";
  const { competitorId } = await findingsStore.persistCompetitorUnit(
    sessionId,
    competitorUnit([painPointId], {
      evidence: [
        excerptInput(reviewSource, "Pricing starts at 10 per month", {
          evidenceClass: "commercial",
        }),
      ],
      claims: [
        { statement: competitorClaim, claimType: "fact", minIndependentSources: 1, evidence: [0] },
      ],
    }),
    checkpointFor("market_research", 1),
  );
  await findingsStore.persistMarketContext(
    sessionId,
    marketContextUnit(statisticsSource, {
      evidence: [
        excerptInput(statisticsSource, "GDP per capita, current US dollars", {
          evidenceClass: "contextual",
        }),
      ],
    }),
    checkpointFor("market_research", 2),
  );
  await findingsStore.persistMarketGapUnit(
    sessionId,
    marketGapUnit(painPointId),
    checkpointFor("market_gap_analysis", 1),
  );

  const snapshot = await findingsStore.loadFindings(sessionId);
  const marketGapId = first(snapshot.marketGaps, "market gap").marketGapId;
  const claims = await evidenceStore.listClaimsForAudit(sessionId, null, 100);
  const claimId = (statement: string): string => {
    const found = claims.find((claim) => claim.statement === statement);
    if (found === undefined) throw new Error("Seeded claim missing");
    return found.claimId;
  };
  const verifiedClaimId = claimId(PAIN_CLAIM);
  const contradictedClaimId = claimId(interpretation);

  const { opportunityId } = await findingsStore.persistOpportunityUnit(
    sessionId,
    opportunityUnit(painPointId, {
      marketGapIds: [marketGapId],
      competitorIds: [competitorId],
      claimIds: [verifiedClaimId, contradictedClaimId, claimId(competitorClaim)],
      hypotheses: [{ statement: "Freelancers will pay 10 per month", claimType: "hypothesis" }],
    }),
    checkpointFor("opportunity_generation", 1),
  );
  await findingsStore.persistScoresUnit(
    sessionId,
    scoresUnit(opportunityId),
    checkpointFor("opportunity_evaluation", 1),
  );

  if (options.audited === true) {
    await evidenceStore.applyAuditBatch(
      sessionId,
      {
        accessibility: [
          { sourceId: communitySource, status: "accessible" },
          { sourceId: reviewSource, status: "accessible" },
        ],
        duplicates: [],
        contradictions: [
          {
            claimId: contradictedClaimId,
            evidence: excerptInput(statisticsSource, "GDP per capita", {
              evidenceClass: "contextual",
            }),
          },
        ],
        claimStatuses: [
          { claimId: verifiedClaimId, auditStatus: "verified" },
          { claimId: contradictedClaimId, auditStatus: "contradicted" },
        ],
      },
      checkpointFor("evidence_audit", 1),
    );
    await findingsStore.persistOpportunityAudit(
      sessionId,
      auditUnit(opportunityId, painPointId),
      checkpointFor("evidence_audit", 2),
    );
  }
  return {
    sessionId,
    sourceIds: [communitySource, reviewSource, statisticsSource],
    painPointId,
    competitorId,
    marketGapId,
    opportunityId,
    verifiedClaimId,
    contradictedClaimId,
    contradictingSourceId: statisticsSource,
  };
}

// --- state comparison ---------------------------------------------------------

/** Everything the Ports expose about one session, for "no state change" assertions. */
export async function snapshotSession(harness: ContractHarness, sessionId: string) {
  const { evidenceStore, findingsStore, checkpointStore, resultsReader } = harness;
  return {
    evidence: await resultsReader.evidencePage(sessionId, { kind: "all" }, 1000, null),
    claims: await evidenceStore.listClaimsForAudit(sessionId, null, 1000),
    opportunityClaimLinks: await evidenceStore.listOpportunityClaimLinks(sessionId),
    findings: await findingsStore.loadFindings(sessionId),
    overview: await resultsReader.overview(sessionId),
    market: await resultsReader.marketAnalysis(sessionId),
    opportunities: await resultsReader.opportunities(sessionId),
    checkpoints: await Promise.all(
      ALL_STAGES.map(
        async (stage) => [stage, await checkpointStore.load(sessionId, stage)] as const,
      ),
    ),
  };
}

/**
 * Runs an operation that must be rejected and asserts that no Port-visible state of
 * any listed session changed. Only the rejection is asserted, not its code: the
 * in-memory double and the database report the same rule with different error types.
 */
export async function expectRejectedWithoutChange(
  harness: ContractHarness,
  sessionIds: readonly string[],
  operation: () => Promise<unknown>,
): Promise<void> {
  const before = await Promise.all(sessionIds.map((id) => snapshotSession(harness, id)));
  await expect(operation()).rejects.toThrow();
  const after = await Promise.all(sessionIds.map((id) => snapshotSession(harness, id)));
  expect(after).toEqual(before);
}
