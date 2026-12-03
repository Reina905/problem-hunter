import { describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { makeHandlerRegistry } from "../handler-registry.ts";
import type { ResearchStage, StageAgentType } from "../ports/stage-scheduler.ts";
import { makeAgentHandlers, type AgentHandlerDeps } from "./agent-handlers.ts";
import type { AgentSettings } from "./agent-settings.ts";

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

const EXPECTED: Readonly<Record<string, StageAgentType>> = {
  audience_research: "pain_hunter",
  pain_discovery: "pain_hunter",
  pain_validation: "pain_hunter",
  market_research: "market_hunter",
  market_gap_analysis: "market_hunter",
  opportunity_generation: "opportunity_architect",
  opportunity_evaluation: "opportunity_architect",
  evidence_audit: "evidence_auditor",
};

function deps(): AgentHandlerDeps {
  const data = new InMemoryEvidenceData();
  return {
    settings,
    checkpoints: new InMemoryCheckpointStore(data),
    findings: new InMemoryFindingsStore(data),
    evidence: new InMemoryEvidenceStore(data),
    runs: new InMemoryAgentRunRecorder(data),
    clock: new FixedClock(),
  };
}

describe("makeAgentHandlers", () => {
  it("returns exactly the eight handlers with the Decision D2 mapping", () => {
    const handlers = makeAgentHandlers(deps());
    expect(handlers).toHaveLength(8);
    expect(Object.fromEntries(handlers.map((h) => [h.stage, h.agentType]))).toEqual(EXPECTED);
  });

  it("is accepted by makeHandlerRegistry and serves every stage once", () => {
    const registry = makeHandlerRegistry(makeAgentHandlers(deps()));
    for (const stage of RESEARCH_STAGES as readonly ResearchStage[]) {
      expect(registry.get(stage)?.agentType).toBe(EXPECTED[stage]);
    }
  });

  it("is rejected by makeHandlerRegistry when a stage is missing or duplicated", () => {
    const handlers = makeAgentHandlers(deps());
    expect(() => makeHandlerRegistry(handlers.slice(1))).toThrow(/Missing stage handlers/);
    expect(() => makeHandlerRegistry([...handlers, handlers[0]!])).toThrow(/Duplicate/);
  });
});
