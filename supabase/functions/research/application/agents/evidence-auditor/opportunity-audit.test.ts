import { describe, expect, it } from "vitest";
import type { ResearchConfiguration } from "../../../domain/configuration.ts";
import { auditConfidence, painPointConfidence } from "../../../domain/evidence/confidence.ts";
import { opportunityAuditJudgments } from "../../../testing/agent-fixtures.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import type { OpportunityUnit } from "../../ports/findings-store.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import { makeEvidenceAuditHandler } from "./evidence-audit.ts";
import { OPPORTUNITY_AUDIT_SUMMARY, OPPORTUNITY_FINDING_CODES } from "./opportunity-audit.ts";

const settings: AgentSettings = {
  painPointsMax: 7,
  competitorsPerPainPointMax: 4,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 600,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 600_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};

interface DigestRuntime {
  readonly crypto: {
    readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}
async function sha(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const CONTENT = "Freelancers report that clients pay invoices six weeks late on average.";

const seedCheckpoint = (stage: "pain_discovery" | "pain_validation", sequence: number) =>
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
  competitorIds: [],
  claimIds,
  hypotheses: [],
});

async function setup() {
  const data = new InMemoryEvidenceData();
  const evidence = new InMemoryEvidenceStore(data);
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const sessionId = data.createSession();
  runs.start(sessionId, "evidence_audit");
  const llm = new InMemoryLLMProvider();

  const url = "https://a.example.com/post";
  const hash = await sha(CONTENT);
  const sourceId = data.seedSource(sessionId, {
    sourceType: "community",
    url,
    canonicalUrl: url,
    extractedContent: CONTENT,
    contentHash: hash,
  });
  const pooled: PoolSource = {
    id: sourceId,
    canonicalUrl: url,
    originalUrl: url,
    sourceType: "community",
    origin: "search",
    provider: "tavily",
    discoveredByStage: "pain_discovery",
    discoveryQuery: null,
    reusedFromCache: false,
    extractedContent: CONTENT,
    contentHash: hash,
    contentTruncated: false,
  };

  const painPoint = async (title: string, withClaim: boolean, status: "validated" | "weak") => {
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      {
        title,
        description: "Clients pay weeks late.",
        affectedAudience: "Freelancers",
        category: "finance",
        consequences: [],
        currentSolutions: [],
        evidence: withClaim
          ? [
              {
                sourceId,
                excerpt: "clients pay invoices six weeks late",
                excerptOrigin: "extracted_content",
                evidenceClass: "direct",
              },
            ]
          : [],
        claims: withClaim
          ? [
              {
                statement: "Clients pay invoices six weeks late.",
                claimType: "fact",
                minIndependentSources: 1,
                evidence: [0],
              },
            ]
          : [],
      },
      seedCheckpoint("pain_discovery", 1),
    );
    await findings.persistValidationUnit(
      sessionId,
      {
        painPointId,
        estimatedIntensity: "high",
        observedFrequency: "recurring",
        validationStatus: status,
        independentSourceCount: 1,
        evidence: [],
        claims: [],
      },
      seedCheckpoint("pain_validation", 1),
    );
    return painPointId;
  };

  const strong = await painPoint("Late invoices", true, "validated");
  const weak = await painPoint("Chasing clients", false, "weak");
  const claimId =
    (await findings.loadFindings(sessionId)).painPoints.find((p) => p.painPointId === strong)
      ?.claims[0]?.claimId ?? "";
  await findings.persistOpportunityUnit(
    sessionId,
    opportunityUnit(strong, "Alpha", [claimId]),
    seedCheckpoint("pain_discovery", 2),
  );
  await findings.persistOpportunityUnit(
    sessionId,
    opportunityUnit(weak, "Beta", []),
    seedCheckpoint("pain_discovery", 3),
  );

  const configuration: ResearchConfiguration = {
    audience: "Freelance designers",
    region: "Mexico",
    languages: ["en"],
  };
  const context: StageContext = {
    sessionId,
    configuration,
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses: 16,
      maxConcurrency: 3,
    },
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    services: {
      search: { search: () => Promise.reject(new Error("unused")) },
      extraction: { extract: () => Promise.reject(new Error("unused")) },
      analyze: (request) => llm.generate(request),
      economicData: { getIndicator: () => Promise.resolve([]) },
      researchPool: {
        getByCanonicalUrl: (_session, requested) =>
          Promise.resolve(requested === url ? pooled : null),
        listSources: () => Promise.resolve([pooled]),
      },
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    },
  };
  const run = () =>
    makeEvidenceAuditHandler(
      { checkpoints, findings, evidence, runs, clock: new FixedClock() },
      settings,
    ).execute(context);
  const auditOf = async (name: string) => {
    const snapshot = await findings.loadFindings(sessionId);
    const id = snapshot.opportunities.find((o) => o.name === name)?.opportunityId ?? "";
    return data.tables.audits.get(id);
  };
  return { data, llm, run, auditOf, strong, weak };
}

describe("evidence audit, opportunity phase (default phase of the handler)", () => {
  it("audits every opportunity without a model call and updates on repeated execution", async () => {
    const s = await setup();
    s.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "entails" }],
    });
    await expect(s.run()).resolves.toBe("completed");
    // The only model call is the claims judgment.
    expect(s.llm.calls).toHaveLength(1);

    const alpha = await s.auditOf("Alpha");
    expect(alpha?.auditStatus).toBe("verified");
    // One independent source caps the Pain_Point at `low`, and the audit cannot exceed it.
    expect(alpha?.confidenceLevel).toBe("low");
    expect(alpha?.findingCodes).toEqual([]);
    expect(alpha?.summary).toBe(OPPORTUNITY_AUDIT_SUMMARY);
    expect(alpha?.summary.length).toBeLessThanOrEqual(1000);

    const beta = await s.auditOf("Beta");
    expect(beta?.auditStatus).toBe("unsupported");
    expect(beta?.findingCodes).toEqual(
      expect.arrayContaining([
        OPPORTUNITY_FINDING_CODES.painPointNotValidated,
        OPPORTUNITY_FINDING_CODES.noLinkedClaims,
      ]),
    );
    expect(s.data.tables.painPoints.get(s.strong)?.confidenceLevel).toBe("low");

    // A repeated execution leaves one audit per opportunity.
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.audits.size).toBe(2);
  });
});

describe("evidence audit, opportunity statuses and confidence", () => {
  it.each([
    ["entails", "verified"],
    ["partially_supports", "partially_supported"],
    ["does_not_support", "unsupported"],
    ["contradicts", "contradicted"],
  ] as const)("a claim judged %s yields the opportunity status %s", async (judgment, expected) => {
    const s = await setup();
    s.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment }],
    });
    await expect(s.run()).resolves.toBe("completed");
    expect((await s.auditOf("Alpha"))?.auditStatus).toBe(expected);
  });

  it("yields needs_review when the fact claim could not be judged", async () => {
    const s = await setup();
    s.llm.script({ schemaVersion: 1, insufficientEvidence: true, judgments: [] });
    await expect(s.run()).resolves.toBe("completed");
    const alpha = await s.auditOf("Alpha");
    expect(alpha?.auditStatus).toBe("needs_review");
    expect(alpha?.auditStatus).not.toBe("verified");
  });

  it("takes every confidence level from the Domain_Layer functions", async () => {
    const s = await setup();
    s.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "contradicts" }],
    });
    await s.run();
    const level = painPointConfidence({
      independentSourceCount: 1,
      sourceTypeCount: 1,
      hasContradictedClaim: true,
    });
    expect(s.data.tables.painPoints.get(s.strong)?.confidenceLevel).toBe(level);
    expect((await s.auditOf("Alpha"))?.confidenceLevel).toBe(
      auditConfidence(level, "contradicted"),
    );
  });

  it("rejects a model output that carries a confidence or status and persists no audit", async () => {
    const s = await setup();
    s.llm.script({
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "entails" }],
      confidenceLevel: "high",
      auditStatus: "verified",
    });
    await expect(s.run()).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(s.data.tables.audits.size).toBe(0);
  });

  it("derives opportunity audits from the judgment scripts of the shared fixtures without a status field", () => {
    for (const script of Object.values(opportunityAuditJudgments)) {
      expect(script).not.toHaveProperty("auditStatus");
      expect(script).not.toHaveProperty("confidenceLevel");
    }
  });
});
