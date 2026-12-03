import type { AgentRunRecorder } from "../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../ports/checkpoint-store.ts";
import type { Clock } from "../ports/clock.ts";
import type { EvidenceStore } from "../ports/evidence-store.ts";
import type { FindingsStore } from "../ports/findings-store.ts";
import type { StageHandler } from "../ports/stage-handler.ts";
import type { AgentSettings } from "./agent-settings.ts";
import { makeEvidenceAuditHandler } from "./evidence-auditor/evidence-audit.ts";
import { makeMarketGapAnalysisHandler } from "./market-hunter/market-gap-analysis.ts";
import { makeMarketResearchHandler } from "./market-hunter/market-research.ts";
import { makeOpportunityEvaluationHandler } from "./opportunity-architect/opportunity-evaluation.ts";
import { makeOpportunityGenerationHandler } from "./opportunity-architect/opportunity-generation.ts";
import { makeAudienceResearchHandler } from "./pain-hunter/audience-research.ts";
import { makePainDiscoveryHandler } from "./pain-hunter/pain-discovery.ts";
import { makePainValidationHandler } from "./pain-hunter/pain-validation.ts";

/**
 * Everything the eight Agent_Handlers need. All Ports arrive through this argument: the
 * composition reads no environment variable and no credential. Search, extraction, analysis,
 * and economic data reach a handler through `StageContext.services`, not through here.
 */
export interface AgentHandlerDeps {
  readonly settings: AgentSettings;
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly evidence: EvidenceStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

/**
 * The eight handlers of Decision D2, one per stage. The first three serve Pain Hunter, the next
 * two Market Hunter, then two for Opportunity Architect, and the last for Evidence Auditor.
 * Each handler declares its own `stage` and `agentType`. The result is passed to Spec 04's
 * `makeHandlerRegistry`, which rejects a missing or duplicated stage.
 */
export function makeAgentHandlers(deps: AgentHandlerDeps): readonly StageHandler[] {
  const { settings, checkpoints, findings, evidence, runs, clock } = deps;
  return [
    makeAudienceResearchHandler({ checkpoints, findings, runs, clock }, settings),
    makePainDiscoveryHandler({ settings, checkpoints, findings, runs, clock }),
    makePainValidationHandler({ settings, checkpoints, findings, runs, clock }),
    makeMarketResearchHandler({ checkpoints, findings, runs, clock }, settings),
    makeMarketGapAnalysisHandler({ checkpoints, findings, runs, clock }, settings),
    makeOpportunityGenerationHandler({ findings, checkpoints, recorder: runs, clock }, settings),
    makeOpportunityEvaluationHandler({ findings, checkpoints, recorder: runs, clock }, settings),
    makeEvidenceAuditHandler({ checkpoints, findings, evidence, runs, clock }, settings),
  ];
}
