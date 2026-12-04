import { describe, expect, it } from "vitest";
import { SCORE_DIMENSIONS } from "@problem-hunter/contracts";
import { analysisFixtures } from "../../../testing/agent-fixtures.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { competitionScore, frequencyScore } from "../../../domain/evidence/scores.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import type { OpportunityUnit } from "../../ports/findings-store.ts";
import { makeOpportunityEvaluationHandler } from "./opportunity-evaluation.ts";

const settings: AgentSettings = {
  painPointsMax: 5,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 2,
  evidenceExcerptMaxChars: 600,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 120_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};

const checkpoint = (stage: "pain_discovery" | "pain_validation", sequence: number) =>
  ({
    stage,
    version: 1,
    sequence,
    used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
    doneKeys: [],
    attemptsSeen: 0,
    cursor: stage === "pain_discovery" ? { batchIndex: 0 } : { painPointIndex: 0 },
  }) as StageCheckpoint;

const opportunityUnit = (
  painPointId: string,
  name: string,
  claimIds: string[],
  competitorIds: string[],
): OpportunityUnit => ({
  painPointId,
  name,
  shortDescription: "short",
  description: "description",
  targetCustomers: "freelancers",
  proposedSolution: "solution",
  valueProposition: "value",
  mainFeatures: ["feature"],
  differentiation: "diff",
  businessModel: "model",
  monetizationStrategy: "monetization",
  pricingHypotheses: "pricing",
  goToMarketStrategy: "gtm",
  initialReleaseScope: "scope",
  preliminaryFeasibility: "feasible",
  risksAndAssumptions: ["risk"],
  successMetrics: ["metric"],
  persona: null,
  marketGapIds: [],
  competitorIds,
  claimIds,
  hypotheses: [],
});

const score = (dimension: string, value: number | null, claims: string[] = []) => ({
  dimension,
  value,
  rationale: value === null ? null : `rationale for ${dimension}`,
  claims,
});

async function setup() {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  recorder.start(sessionId, "opportunity_evaluation");
  const llm = new InMemoryLLMProvider();
  const source = data.seedSource(sessionId, { sourceType: "web", url: "https://example.com/a" });

  const { painPointId } = await findings.persistPainPointUnit(
    sessionId,
    {
      title: "Late invoice payment",
      description: "Clients pay weeks late.",
      affectedAudience: "Freelancers",
      category: "finance",
      consequences: [],
      currentSolutions: [],
      evidence: [
        {
          sourceId: source,
          excerpt: "I wait six weeks for invoices",
          excerptOrigin: "extracted_content",
          evidenceClass: "direct",
        },
        {
          sourceId: source,
          excerpt: "plans start at ten a month",
          excerptOrigin: "extracted_content",
          evidenceClass: "commercial",
        },
      ],
      claims: [
        {
          statement: "Freelancers wait weeks",
          claimType: "fact",
          minIndependentSources: 1,
          evidence: [0],
        },
        {
          statement: "Tools cost ten a month",
          claimType: "fact",
          minIndependentSources: 1,
          evidence: [1],
        },
      ],
    },
    checkpoint("pain_discovery", 1),
  );
  await findings.persistValidationUnit(
    sessionId,
    {
      painPointId,
      estimatedIntensity: "high",
      observedFrequency: "recurring",
      validationStatus: "validated",
      independentSourceCount: 2,
      evidence: [],
      claims: [],
    },
    checkpoint("pain_validation", 1),
  );
  const { competitorId } = await findings.persistCompetitorUnit(
    sessionId,
    {
      name: "InvoiceTool",
      competitorType: "direct",
      websiteUrl: null,
      features: [],
      businessModel: null,
      limitations: [],
      pricingStatus: "unavailable",
      pricing: null,
      painPointLinks: [
        { painPointId, coverage: "partial", limitationNote: null, analysisSummary: null },
      ],
      evidence: [],
      claims: [],
    },
    checkpoint("pain_discovery", 2),
  );
  const claims = (await findings.loadFindings(sessionId)).painPoints[0]?.claims ?? [];
  const direct = claims.find((c) => c.statement === "Freelancers wait weeks")?.claimId ?? "";
  const commercial = claims.find((c) => c.statement === "Tools cost ten a month")?.claimId ?? "";
  await findings.persistOpportunityUnit(
    sessionId,
    opportunityUnit(painPointId, "Alpha", [direct], [competitorId]),
    checkpoint("pain_discovery", 3),
  );
  await findings.persistOpportunityUnit(
    sessionId,
    opportunityUnit(painPointId, "Beta", [commercial], []),
    checkpoint("pain_discovery", 4),
  );
  const snapshot = await findings.loadFindings(sessionId);
  const idOf = (name: string) => snapshot.opportunities.find((o) => o.name === name)?.opportunityId;
  // The handler sorts by identifier; handle O01 is the lower identifier.
  const sorted = [...snapshot.opportunities].sort((a, b) =>
    a.opportunityId < b.opportunityId ? -1 : 1,
  );

  const context: StageContext = {
    sessionId,
    configuration: { audience: "Freelancers", region: "LATAM", languages: ["en"] },
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses: 16,
      maxConcurrency: 3,
    },
    abortSignal: new AbortController().signal,
    attempt: 1,
    services: {
      analyze: (request: Parameters<StageContext["services"]["analyze"]>[0]) =>
        llm.generate(request),
    } as unknown as StageContext["services"],
  };
  const handler = makeOpportunityEvaluationHandler(
    { findings, checkpoints, recorder, clock: new FixedClock() },
    settings,
  );
  const scoresOf = (opportunityId: string | undefined) =>
    new Map(
      [...data.tables.scores.values()]
        .filter((row) => row.opportunityId === opportunityId)
        .map((row) => [row.dimension, row] as const),
    );
  return { data, sessionId, llm, context, handler, checkpoints, idOf, sorted, scoresOf };
}

describe("opportunity evaluation handler", () => {
  it("overrides frequency and competition, nulls unsupported commercial scores, and drops foreign citations", async () => {
    const t = await setup();
    const alphaHandle = t.sorted[0]?.name === "Alpha" ? "O01" : "O02";
    const betaHandle = alphaHandle === "O01" ? "O02" : "O01";
    t.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      evaluations: [
        {
          opportunity: alphaHandle,
          scores: [
            score("frequency", 99),
            score("competition", 1),
            score("existing_spending", 70, ["L01"]),
            score("willingness_to_pay", 60),
            score("market_size", 50, ["L02"]),
            score("feasibility", 80),
          ],
        },
        { opportunity: betaHandle, scores: [score("existing_spending", 40)] },
        { opportunity: "O09", scores: [] },
      ],
    });

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const alpha = t.scoresOf(t.idOf("Alpha"));
    expect(alpha.get("frequency")?.value).toBe(frequencyScore("recurring", 2));
    expect(alpha.get("competition")?.value).toBe(competitionScore(["partial"]));
    expect(alpha.get("existing_spending")?.value).toBeNull();
    expect(alpha.get("willingness_to_pay")?.value).toBeNull();
    expect(alpha.get("feasibility")?.value).toBe(80);
    // L02 is the other Opportunity's Claim: the rationale is dropped, the value stays.
    expect(alpha.get("market_size")).toMatchObject({ value: 50, rationale: null });
    // Only the eight Score_Dimensions are stored; there is no aggregate score.
    expect([...alpha.keys()].every((key) => key !== ("overall" as string))).toBe(true);

    const beta = t.scoresOf(t.idOf("Beta"));
    expect(beta.get("competition")?.value).toBeNull();
    expect(beta.get("existing_spending")?.value).toBe(40);

    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_evaluation")).toBe(true);
    expect([...t.data.tables.limitations.values()].map((l) => `${l.code}:${l.count}`)).toContain(
      "items_discarded:1",
    );
  });

  it("stores only Score_Dimension rows, no aggregate, and records the evaluation prompt version", async () => {
    const t = await setup();
    t.llm.script(analysisFixtures.opportunityEvaluation.valid);

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const dimensions = new Set<string>(SCORE_DIMENSIONS);
    const rows = [...t.data.tables.scores.values()];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => dimensions.has(row.dimension))).toBe(true);
    expect([...t.data.tables.runs.values()].map((run) => run.promptVersion)).toEqual([
      analysisFixtures.opportunityEvaluation.promptVersion,
    ]);
  });

  describe.each(Object.entries(analysisFixtures.opportunityEvaluation.invalid))(
    "model output %s",
    (name, output) => {
      const schemaValid = (
        analysisFixtures.opportunityEvaluation.schemaValidInvalid as readonly string[]
      ).includes(name);

      it(
        schemaValid
          ? "is discarded by the handler checks"
          : "is rejected as INVALID_OUTPUT and keeps only the computed scores",
        async () => {
          const t = await setup();
          t.llm.script(output);

          if (schemaValid) {
            await expect(t.handler.execute(t.context)).resolves.toBe("completed");
            expect(
              [...t.data.tables.limitations.values()].map((l) => `${l.code}:${l.count}`),
            ).toContain("items_discarded:1");
          } else {
            await expect(t.handler.execute(t.context)).resolves.toBe("completed");
            const dimensions = new Set(
              [...t.data.tables.scores.values()].map((row) => row.dimension),
            );
            expect([...dimensions].sort()).toEqual(["competition", "frequency"]);
            expect(
              [...t.data.tables.limitations.values()].map((l) => `${l.code}:${l.count}`),
            ).toContain("stage_truncated:1");
            expect(t.checkpoints.isComplete(t.sessionId, "opportunity_evaluation")).toBe(true);
          }
        },
      );
    },
  );

  it("treats an output that evaluates the same opportunity twice as malformed and keeps only the computed scores", async () => {
    const t = await setup();
    const repeated = { opportunity: "O01", scores: [score("feasibility", 60)] };
    t.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      evaluations: [repeated, { ...repeated, scores: [score("feasibility", 90)] }],
    });

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    const dimensions = new Set([...t.data.tables.scores.values()].map((row) => row.dimension));
    expect([...dimensions].sort()).toEqual(["competition", "frequency"]);
  });

  it("completes with computed scores only when the model returns no evaluations", async () => {
    const t = await setup();
    t.llm.script({ schemaVersion: 1, insufficientEvidence: true, evaluations: [] });

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const dimensions = new Set([...t.data.tables.scores.values()].map((row) => row.dimension));
    expect([...dimensions].sort()).toEqual(["competition", "frequency"]);
    expect([...t.data.tables.limitations.values()].map((l) => l.code)).toContain(
      "insufficient_evidence",
    );
  });

  it("propagates a provider failure without storing scores or completing", async () => {
    const t = await setup();
    t.llm.failAlways("RATE_LIMITED");

    await expect(t.handler.execute(t.context)).rejects.toMatchObject({ code: "RATE_LIMITED" });

    expect(t.data.tables.scores.size).toBe(0);
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_evaluation")).toBe(false);
  });

  it("completes without an analysis call when there are no opportunities", async () => {
    const t = await setup();
    t.data.tables.opportunities.clear();

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.llm.calls).toHaveLength(0);
  });
});

// The core tsconfig has no DOM or Node lib; the test runtime provides AbortController.
declare class AbortController {
  readonly signal: StageContext["abortSignal"];
}
