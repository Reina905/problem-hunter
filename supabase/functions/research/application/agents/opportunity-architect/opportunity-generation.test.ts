import { describe, expect, it } from "vitest";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import { analysisFixtures } from "../../../testing/agent-fixtures.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import { LOW_EVIDENCE_NOTE, makeOpportunityGenerationHandler } from "./opportunity-generation.ts";
import { OPPORTUNITY_GENERATION_PROMPT_VERSION } from "./prompts.ts";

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

const checkpoint = (
  stage: "pain_discovery" | "pain_validation",
  sequence: number,
): StageCheckpoint =>
  ({
    stage,
    version: 1,
    sequence,
    used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
    doneKeys: [],
    attemptsSeen: 0,
    ...(stage === "pain_discovery"
      ? { cursor: { batchIndex: 0 } }
      : { cursor: { painPointIndex: 0 } }),
  }) as StageCheckpoint;

const persona = {
  label: "ai_synthesized" as const,
  descriptiveLabel: "Solo freelance designer",
  summary: "A designer who invoices clients alone and waits for payment.",
  goals: ["get paid on time"],
  frustrations: ["chasing clients"],
  currentWorkarounds: ["weekly reminder emails"],
};

const item = (name: string, overrides: Record<string, unknown> = {}) => ({
  painPoint: "P01",
  name,
  description: "Automates reminders and tracks who owes what.",
  targetCustomers: "Solo freelancers",
  proposedSolution: "A lightweight reminder and ledger app.",
  valueProposition: "Less time chasing, clearer cash flow.",
  mainFeatures: ["automatic reminders"],
  differentiation: "No client cap on the free tier.",
  businessModel: "freemium subscription",
  monetizationStrategy: "paid tier for reporting",
  pricingHypotheses: "about 10 per month",
  goToMarketStrategy: "freelancer communities",
  initialReleaseScope: "reminders and ledger",
  preliminaryFeasibility: "A small team can build an MVP.",
  risksAndAssumptions: ["crowded market"],
  successMetrics: ["weekly active freelancers"],
  reliesOn: { claims: ["L01"], competitors: ["C01"], gaps: ["G01"] },
  hypotheses: [
    { kind: "pricing", statement: "Freelancers may pay about 10 per month.", type: "estimate" },
  ],
  persona,
  ...overrides,
});

const output = (opportunities: unknown[]) => ({
  schemaVersion: 1,
  insufficientEvidence: false,
  opportunities,
});

async function setup(options: { validated?: boolean } = {}) {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const recorder = new InMemoryAgentRunRecorder(data);
  recorder.start(sessionId, "opportunity_generation");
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
          statement: "Freelancers wait weeks for invoice payment",
          claimType: "fact",
          minIndependentSources: 1,
          evidence: [0],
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
      validationStatus: options.validated === false ? "weak" : "validated",
      independentSourceCount: 2,
      evidence: [],
      claims: [],
    },
    checkpoint("pain_validation", 1),
  );
  await findings.persistCompetitorUnit(
    sessionId,
    {
      name: "InvoiceTool",
      competitorType: "direct",
      websiteUrl: null,
      features: [],
      businessModel: null,
      limitations: ["client cap"],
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
  await findings.persistMarketGapUnit(
    sessionId,
    {
      painPointId,
      title: "Small-client limits",
      description: "Free plans cap clients.",
      evidence: [],
      claims: [],
    },
    checkpoint("pain_discovery", 3),
  );

  let searches = 0;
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
      search: {
        search: () => {
          searches += 1;
          return Promise.reject(new Error("search must not be called"));
        },
      },
      extraction: {
        extract: () => {
          searches += 1;
          return Promise.reject(new Error("extraction must not be called"));
        },
      },
    } as unknown as StageContext["services"],
  };
  const handler = makeOpportunityGenerationHandler(
    { findings, checkpoints, recorder, clock: new FixedClock() },
    settings,
  );
  const limitationCodes = () =>
    [...data.tables.limitations.values()].map((row) => `${row.code}:${row.count}`);
  return {
    data,
    sessionId,
    llm,
    context,
    handler,
    checkpoints,
    searches: () => searches,
    limitationCodes,
  };
}

describe("opportunity generation handler", () => {
  it("persists opportunities with links and keeps hypotheses apart from facts", async () => {
    const t = await setup();
    t.llm.script(output([item("Payment follow-up assistant")]));

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    const opportunities = [...t.data.tables.opportunities.values()];
    expect(opportunities).toHaveLength(1);
    const unit = opportunities[0]?.unit;
    expect(unit?.persona).toMatchObject({ label: "ai_synthesized" });
    expect(unit?.claimIds).toHaveLength(1);
    expect(unit?.competitorIds).toHaveLength(1);
    expect(unit?.marketGapIds).toHaveLength(1);
    const hypotheses = [...t.data.tables.claims.values()].filter((c) => c.claimType !== "fact");
    expect(hypotheses.map((c) => c.claimType)).toEqual(["estimate"]);
    expect(t.llm.calls).toHaveLength(1);
    expect(t.searches()).toBe(0);
    expect(analysisFixtures.opportunityGeneration.promptVersion).toBe(
      OPPORTUNITY_GENERATION_PROMPT_VERSION,
    );
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_generation")).toBe(true);
  });

  it("drops unknown handles but keeps the idea, rejects a quoting persona, and enforces the per-pain-point cap", async () => {
    const t = await setup();
    t.llm.script(
      output([
        item("Unknown claim", { reliesOn: { claims: ["L09"], competitors: [], gaps: [] } }),
        item("Quoting persona", {
          persona: { ...persona, summary: 'She says "I wait six weeks for invoices" often.' },
        }),
        item("Second valid"),
        item("Third over cap"),
      ]),
    );

    await t.handler.execute(t.context);

    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units.map((unit) => unit.name)).toEqual(["Unknown claim", "Quoting persona"]);
    expect(units[0]?.claimIds).toEqual([]);
    expect(units[1]?.persona).toBeNull();
    expect(t.limitationCodes()).toEqual(
      expect.arrayContaining(["items_discarded:3", "persona_rejected:1"]),
    );
  });

  it("links each opportunity to its pain point and records the generation prompt version", async () => {
    const t = await setup();
    t.llm.script(analysisFixtures.opportunityGeneration.valid);

    await t.handler.execute(t.context);

    const painPointId = [...t.data.tables.painPoints.keys()][0];
    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units).toHaveLength(1);
    expect(units[0]?.painPointId).toBe(painPointId);
    expect([...t.data.tables.runs.values()].map((run) => run.promptVersion)).toEqual([
      analysisFixtures.opportunityGeneration.promptVersion,
    ]);
    // The handle-labeled parts are untrusted content; the system instruction carries no source text.
    const request = t.llm.calls[0]?.request;
    expect(request?.untrustedContent.some((part) => part.startsWith("[L01 claim fact"))).toBe(true);
    expect(request?.systemInstruction).not.toContain("Freelancers wait weeks");
  });

  describe.each(Object.entries(analysisFixtures.opportunityGeneration.invalid))(
    "model output %s",
    (name, output) => {
      const schemaValid = (
        analysisFixtures.opportunityGeneration.schemaValidInvalid as readonly string[]
      ).includes(name);

      it(
        schemaValid
          ? "is discarded or sanitized by the handler checks"
          : "is discarded as INVALID_OUTPUT, persists nothing, and completes",
        async () => {
          const t = await setup();
          t.llm.script(output);

          if (schemaValid) {
            await expect(t.handler.execute(t.context)).resolves.toBe("completed");
            // Each case persists at most one opportunity.
            expect(t.data.tables.opportunities.size).toBeLessThanOrEqual(1);
            if (name === "unknownReliesOnHandle") {
              // The stray citation is dropped; the idea is kept without it.
              const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
              expect(units).toHaveLength(1);
              expect(units[0]?.claimIds).toEqual([]);
              expect(t.limitationCodes()).toContain("items_discarded:1");
            }
          } else {
            await expect(t.handler.execute(t.context)).resolves.toBe("completed");
            expect(t.data.tables.opportunities.size).toBe(0);
            expect(t.limitationCodes()).toContain("items_discarded:1");
            expect(t.checkpoints.isComplete(t.sessionId, "opportunity_generation")).toBe(true);
          }
        },
      );
    },
  );

  it("rejects a persona that quotes four or more words, keeps the opportunity, and records persona_rejected", async () => {
    const t = await setup();
    t.llm.script(analysisFixtures.opportunityGeneration.invalid.personaWithQuotation);

    await t.handler.execute(t.context);

    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units).toHaveLength(1);
    expect(units[0]?.persona).toBeNull();
    expect(t.limitationCodes()).toContain("persona_rejected:1");
  });

  it("persists one opportunity when the model repeats it and counts the duplicate as discarded", async () => {
    const t = await setup();
    t.llm.script(analysisFixtures.opportunityGeneration.invalid.duplicateFindings);

    await t.handler.execute(t.context);

    expect(t.data.tables.opportunities.size).toBe(1);
    expect(t.limitationCodes()).toContain("items_discarded:1");
  });

  it("marks an opportunity with no market gap and no competitor as low evidence", async () => {
    const t = await setup();
    t.llm.script({
      schemaVersion: 1,
      insufficientEvidence: true,
      opportunities: [
        item("Reminder ledger", { reliesOn: { claims: [], competitors: [], gaps: [] } }),
      ],
    });
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units).toHaveLength(1);
    expect(units[0]?.risksAndAssumptions[0]).toBe(LOW_EVIDENCE_NOTE);
    expect(t.limitationCodes()).toContain("insufficient_evidence:1");
  });
  it("does not add the low-evidence note when a market gap backs the opportunity", async () => {
    const t = await setup();
    t.llm.script(output([item("Reminder ledger")]));
    await t.handler.execute(t.context);
    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units[0]?.risksAndAssumptions).not.toContain(LOW_EVIDENCE_NOTE);
  });
  it("keeps an idea that cites competitors the request never supplied", async () => {
    const t = await setup();
    t.llm.script(
      output([
        item("Debt tracker", {
          reliesOn: { claims: ["L01"], competitors: ["C01", "C07", "C08"], gaps: ["G01"] },
        }),
      ]),
    );
    await t.handler.execute(t.context);
    const units = [...t.data.tables.opportunities.values()].map((row) => row.unit);
    expect(units).toHaveLength(1);
    expect(units[0]?.competitorIds).toHaveLength(1);
    expect(t.limitationCodes()).toContain("items_discarded:2");
  });
  it("completes with nothing persisted when the model returns no opportunities", async () => {
    const t = await setup();
    t.llm.script({ schemaVersion: 1, insufficientEvidence: true, opportunities: [] });

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    expect(t.data.tables.opportunities.size).toBe(0);
    expect(t.limitationCodes()).toContain("insufficient_evidence:1");
  });

  it("saves the checkpoint when every item is discarded so a redelivery does not re-analyze", async () => {
    const t = await setup();
    // An idea attached to a pain point handle that was never supplied is always discarded.
    t.llm.script(output([item("Wrong problem", { painPoint: "P09" })]));
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.data.tables.opportunities.size).toBe(0);
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_generation")).toBe(true);
    const saved = await t.checkpoints.load(t.sessionId, "opportunity_generation");
    expect(saved?.doneKeys).toHaveLength(1);
    await expect(t.handler.execute(t.context)).resolves.toBe("completed");
    expect(t.llm.calls).toHaveLength(1);
  });
  it("propagates a provider failure without persisting or completing", async () => {
    const t = await setup();
    t.llm.failAlways("UNAVAILABLE");

    await expect(t.handler.execute(t.context)).rejects.toMatchObject({ code: "UNAVAILABLE" });

    expect(t.data.tables.opportunities.size).toBe(0);
    expect(t.checkpoints.isComplete(t.sessionId, "opportunity_generation")).toBe(false);
    expect(t.searches()).toBe(0);
  });

  it("completes with no_validated_pain_points and makes no analysis call for a weak pain point", async () => {
    const t = await setup({ validated: false });

    await expect(t.handler.execute(t.context)).resolves.toBe("completed");

    expect(t.llm.calls).toHaveLength(0);
    expect(t.data.tables.opportunities.size).toBe(0);
    expect(t.limitationCodes()).toContain("no_validated_pain_points:1");
  });
});

// The core tsconfig has no DOM or Node lib; the test runtime provides AbortController.
declare class AbortController {
  readonly signal: StageContext["abortSignal"];
}
