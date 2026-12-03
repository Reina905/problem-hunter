import { EVIDENCE_EXCERPT_CEILING } from "@problem-hunter/contracts";
import type { AgentEnv } from "@problem-hunter/contracts";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { ProviderConfiguration } from "../provider-settings.ts";

/**
 * Plain data built once by the composition root; not a port. Agent handlers read no
 * environment variable and no credential. Scope_Limits are deliberately absent: they
 * reach the agents only through the Spec 04 `StageContext`, so no fallback value exists here.
 */
export interface AgentSettings {
  readonly painPointsMax: number;
  readonly competitorsPerPainPointMax: number;
  readonly opportunitiesPerPainPointMax: number;
  readonly evidenceExcerptMaxChars: number;
  readonly agentTimeMarginMs: number;
  readonly resultsPageSizeMax: number;
  readonly stageMaxAttempts: number;
  readonly workerBudgetMs: number;
  readonly providerTimeoutsMs: {
    readonly llm: number;
    readonly search: number;
    readonly extraction: number;
    readonly economicData: number;
  };
  readonly llmMaxInputChars: number;
}

/** Thrown at startup for an inconsistent configuration. Names variables, never values. */
export class AgentSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentSettingsError";
  }
}

/**
 * Maps the validated agent environment plus the provider and pipeline settings to
 * `AgentSettings`. Holds no fallback values and applies two cross-field checks.
 */
export function toAgentSettings(
  env: AgentEnv,
  providerConfig: ProviderConfiguration,
  pipelineSettings: PipelineSettings,
): AgentSettings {
  const workerBudgetMs = pipelineSettings.job.workerBudgetMs;
  if (env.AGENT_TIME_MARGIN_MS >= workerBudgetMs) {
    throw new AgentSettingsError(
      "Invalid agent configuration: AGENT_TIME_MARGIN_MS must be below PIPELINE_WORKER_BUDGET_MS",
    );
  }
  if (env.EVIDENCE_EXCERPT_MAX_CHARS > EVIDENCE_EXCERPT_CEILING) {
    throw new AgentSettingsError(
      `Invalid agent configuration: EVIDENCE_EXCERPT_MAX_CHARS must not exceed ${EVIDENCE_EXCERPT_CEILING}`,
    );
  }

  return {
    painPointsMax: env.PAIN_POINTS_MAX,
    competitorsPerPainPointMax: env.COMPETITORS_PER_PAIN_POINT_MAX,
    opportunitiesPerPainPointMax: env.OPPORTUNITIES_PER_PAIN_POINT_MAX,
    evidenceExcerptMaxChars: env.EVIDENCE_EXCERPT_MAX_CHARS,
    agentTimeMarginMs: env.AGENT_TIME_MARGIN_MS,
    resultsPageSizeMax: env.RESULTS_PAGE_SIZE_MAX,
    stageMaxAttempts: pipelineSettings.job.maxAttempts,
    workerBudgetMs,
    providerTimeoutsMs: {
      llm: providerConfig.llm.timeoutMs,
      search: providerConfig.search.timeoutMs,
      extraction: providerConfig.extraction.timeoutMs,
      economicData: providerConfig.economicData.timeoutMs,
    },
    llmMaxInputChars: providerConfig.llmMaxInputChars,
  };
}
