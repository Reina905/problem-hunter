import { describe, expect, it } from "vitest";
import { analysisFixtures } from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../testing/in-memory-llm-provider.ts";
import type { OpportunityUnit } from "../ports/findings-store.ts";
import type { StageContext } from "../ports/stage-handler.ts";
import type { AgentSettings } from "./agent-settings.ts";
import { makeOpportunityEvaluationHandler } from "./opportunity-architect/opportunity-evaluation.ts";
import {
  OpportunityEvaluationOutputSchema,
  OpportunityGenerationOutputSchema,
} from "./opportunity-architect/schemas.ts";
import {
  AudienceOutputSchema,
  DiscoveryOutputSchema,
  ValidationOutputSchema,
} from "./pain-hunter/schemas.ts";
import { CompetitorsOutputSchema, MarketGapsOutputSchema } from "./market-hunter/schemas.ts";
import { ClaimJudgmentsOutputSchema } from "./evidence-auditor/schemas.ts";
import type { StageCheckpoint } from "./shared/checkpoint-schemas.ts";

// ---------- Property 10: Output_Schemas reject unknown fields, URLs, and out-of-bound values ----------

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const URL_TEXT = "see https://evil.example.com/x";

interface SchemaCase {
  readonly kind: string;
  readonly schema: { safeParse(value: unknown): { success: boolean } };
  readonly valid: Json;
  /** Applies a mutation to a clone of the valid fixture. */
  readonly urlBearing: (doc: Json) => void;
  readonly overBoundString: (doc: Json) => void;
  readonly overBoundArray: (doc: Json) => void;
  readonly wrongType: (doc: Json) => void;
  readonly missingField: (doc: Json) => void;
}

const SCHEMA_CASES: readonly SchemaCase[] = [
  {
    kind: "audience",
    schema: AudienceOutputSchema,
    valid: analysisFixtures.audience.valid as Json,
    urlBearing: (d) => (d.summary = URL_TEXT),
    overBoundString: (d) => (d.summary = "a".repeat(1201)),
    overBoundArray: (d) => (d.segments = Array.from({ length: 9 }, (_, i) => `segment ${i}`)),
    wrongType: (d) => (d.summary = 42),
    missingField: (d) => delete d.summary,
  },
  {
    kind: "discovery",
    schema: DiscoveryOutputSchema,
    valid: analysisFixtures.discovery.valid as Json,
    urlBearing: (d) => (d.painPoints[0].description = URL_TEXT),
    overBoundString: (d) => (d.painPoints[0].title = "a".repeat(161)),
    overBoundArray: (d) => (d.painPoints = Array.from({ length: 11 }, () => d.painPoints[0])),
    wrongType: (d) => (d.painPoints = 42),
    missingField: (d) => delete d.painPoints[0].title,
  },
  {
    kind: "validation",
    schema: ValidationOutputSchema,
    valid: analysisFixtures.validation.valid as Json,
    urlBearing: (d) => (d.intensityRationale = URL_TEXT),
    overBoundString: (d) => (d.intensityRationale = "a".repeat(501)),
    overBoundArray: (d) => (d.evidence = Array.from({ length: 21 }, () => d.evidence[0])),
    wrongType: (d) => (d.intensity = 4),
    missingField: (d) => delete d.intensity,
  },
  {
    kind: "competitors",
    schema: CompetitorsOutputSchema,
    valid: analysisFixtures.marketResearch.valid as Json,
    urlBearing: (d) => (d.competitors[0].summary = URL_TEXT),
    overBoundString: (d) => (d.competitors[0].summary = "a".repeat(1001)),
    overBoundArray: (d) => (d.competitors = Array.from({ length: 21 }, () => d.competitors[0])),
    wrongType: (d) => (d.competitors = "none"),
    missingField: (d) => delete d.competitors[0].name,
  },
  {
    kind: "gaps",
    schema: MarketGapsOutputSchema,
    valid: analysisFixtures.marketGap.valid as Json,
    urlBearing: (d) => (d.gaps[0].description = URL_TEXT),
    overBoundString: (d) => (d.gaps[0].description = "a".repeat(1001)),
    overBoundArray: (d) => (d.claims = Array.from({ length: 31 }, () => d.claims[0])),
    wrongType: (d) => (d.gaps = 42),
    missingField: (d) => delete d.gaps[0].title,
  },
  {
    kind: "opportunity generation",
    schema: OpportunityGenerationOutputSchema,
    valid: analysisFixtures.opportunityGeneration.valid as Json,
    urlBearing: (d) => (d.opportunities[0].description = URL_TEXT),
    overBoundString: (d) => (d.opportunities[0].description = "a".repeat(2001)),
    overBoundArray: (d) =>
      (d.opportunities[0].mainFeatures = Array.from({ length: 16 }, (_, i) => `feature ${i}`)),
    wrongType: (d) => (d.opportunities[0].mainFeatures = "one"),
    missingField: (d) => delete d.opportunities[0].name,
  },
  {
    kind: "opportunity evaluation",
    schema: OpportunityEvaluationOutputSchema,
    valid: analysisFixtures.opportunityEvaluation.valid as Json,
    urlBearing: (d) => (d.evaluations[0].scores[0].rationale = URL_TEXT),
    overBoundString: (d) => (d.evaluations[0].scores[0].rationale = "a".repeat(601)),
    overBoundArray: (d) =>
      (d.evaluations = Array.from({ length: 31 }, (_, i) => ({
        ...d.evaluations[0],
        opportunity: `O${String(i + 1).padStart(2, "0")}`,
      }))),
    wrongType: (d) => (d.evaluations[0].scores[0].value = "high"),
    missingField: (d) => delete d.evaluations[0].opportunity,
  },
  {
    kind: "claim judgments",
    schema: ClaimJudgmentsOutputSchema,
    valid: analysisFixtures.claimAudit.valid as Json,
    urlBearing: (d) => (d.judgments[0].claim = "https://x.example.com"),
    // Handles are the only strings of this schema; five digits exceed the K\d{2,4} bound.
    overBoundString: (d) => (d.judgments[0].claim = "K12345"),
    overBoundArray: (d) =>
      (d.judgments = Array.from({ length: 61 }, (_, i) => ({
        ...d.judgments[0],
        claim: `K${String(i + 1).padStart(2, "0")}`,
      }))),
    wrongType: (d) => (d.judgments[0].judgment = 1),
    missingField: (d) => delete d.judgments[0].judgment,
  },
];

describe("Output_Schemas (Property 10)", () => {
  describe.each(SCHEMA_CASES)("$kind", (c) => {
    const mutated = (mutate: (doc: Json) => void): unknown => {
      const doc = clone(c.valid);
      mutate(doc);
      return doc;
    };
    const rejected: readonly (readonly [string, unknown])[] = [
      ["unknown field", { ...clone(c.valid), injectedField: "x" }],
      ["URL-bearing string", mutated(c.urlBearing)],
      ["string over its bound", mutated(c.overBoundString)],
      ["array over its bound", mutated(c.overBoundArray)],
      ["wrong type", mutated(c.wrongType)],
      ["missing field", mutated(c.missingField)],
    ];

    it("accepts the valid fixture", () => {
      expect(c.schema.safeParse(c.valid).success).toBe(true);
    });

    it.each(rejected)("rejects %s", (_name, value) => {
      expect(c.schema.safeParse(value).success).toBe(false);
    });
  });
});

// ---------- handler discard behavior (opportunity evaluation) ----------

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

const checkpoint = (sequence: number) =>
  ({
    stage: "pain_discovery",
    version: 1,
    sequence,
    used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
    doneKeys: [],
    attemptsSeen: 0,
    cursor: { batchIndex: 0 },
  }) as StageCheckpoint;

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
      ],
      claims: [
        {
          statement: "Freelancers wait weeks",
          claimType: "fact",
          minIndependentSources: 1,
          evidence: [0],
        },
      ],
    },
    checkpoint(1),
  );
  const unit: OpportunityUnit = {
    painPointId,
    name: "Alpha",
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
    competitorIds: [],
    claimIds: [],
    hypotheses: [],
  };
  await findings.persistOpportunityUnit(sessionId, unit, checkpoint(2));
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
  const limitations = () =>
    Object.fromEntries([...data.tables.limitations.values()].map((row) => [row.code, row.count]));
  const feasibility = () =>
    [...data.tables.scores.values()].filter((row) => row.dimension === "feasibility");
  return { data, sessionId, llm, context, handler, checkpoints, limitations, feasibility };
}

const evaluation = (opportunity: string) => ({
  opportunity,
  scores: [{ dimension: "feasibility", value: 70, rationale: "buildable", claims: [] }],
});

describe("handler discard of model output", () => {
  it("completes with only the computed scores and records stage_truncated for a schema-invalid response", async () => {
    const t = await setup();
    t.llm.script(analysisFixtures.opportunityEvaluation.invalid.unknownField);
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.feasibility()).toHaveLength(0);
    expect(t.limitations()).toMatchObject({ stage_truncated: 1 });
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_evaluation")).toBe(true);
  });

  it("persists the resolvable items and records items_discarded with the count for unresolvable handles", async () => {
    const t = await setup();
    t.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      evaluations: [evaluation("O01"), evaluation("O98"), evaluation("O99")],
    });
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.feasibility()).toHaveLength(1);
    expect(t.limitations()).toMatchObject({ items_discarded: 2 });
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_evaluation")).toBe(true);
  });
});

// The core tsconfig has no DOM or Node lib; the test runtime provides AbortController.
declare class AbortController {
  readonly signal: StageContext["abortSignal"];
}
