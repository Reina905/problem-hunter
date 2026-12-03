import type { AgentEnv } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import type { PipelineSettings } from "../pipeline-settings.ts";
import type { ProviderConfiguration } from "../provider-settings.ts";
import { AgentSettingsError, toAgentSettings } from "./agent-settings.ts";

const env: AgentEnv = {
  PAIN_POINTS_MAX: 7,
  COMPETITORS_PER_PAIN_POINT_MAX: 4,
  OPPORTUNITIES_PER_PAIN_POINT_MAX: 3,
  EVIDENCE_EXCERPT_MAX_CHARS: 600,
  AGENT_TIME_MARGIN_MS: 5000,
  RESULTS_PAGE_SIZE_MAX: 50,
};
const providerConfig = {
  llm: { provider: "gemini", apiKey: "k", model: "m", timeoutMs: 1111 },
  search: { provider: "tavily", apiKey: "k", timeoutMs: 2222 },
  extraction: { timeoutMs: 3333, maxContentChars: 10 },
  economicData: { timeoutMs: 4444 },
  maxResponseBytes: 1,
  llmMaxInputChars: 6666,
  llmMaxOutputTokens: 1,
} as ProviderConfiguration;
const pipeline = { job: { workerBudgetMs: 60_000, maxAttempts: 3 } } as PipelineSettings;

// Feature: evidence-and-opportunities, Property 14: AgentEnvSchema rejects every invalid variable and names it
describe("toAgentSettings cross-field checks", () => {
  it("accepts a valid combination and maps every field", () => {
    expect(toAgentSettings(env, providerConfig, pipeline)).toEqual({
      painPointsMax: 7,
      competitorsPerPainPointMax: 4,
      opportunitiesPerPainPointMax: 3,
      evidenceExcerptMaxChars: 600,
      agentTimeMarginMs: 5000,
      resultsPageSizeMax: 50,
      stageMaxAttempts: 3,
      workerBudgetMs: 60_000,
      providerTimeoutsMs: { llm: 1111, search: 2222, extraction: 3333, economicData: 4444 },
      llmMaxInputChars: 6666,
    });
  });

  it("accepts a margin one below the budget and an excerpt maximum of exactly 2000", () => {
    expect(() =>
      toAgentSettings(
        { ...env, AGENT_TIME_MARGIN_MS: 59_999, EVIDENCE_EXCERPT_MAX_CHARS: 2000 },
        providerConfig,
        pipeline,
      ),
    ).not.toThrow();
  });

  it.each([60_000, 60_001])("fails naming both variables when the margin is %i", (margin) => {
    const attempt = () =>
      toAgentSettings({ ...env, AGENT_TIME_MARGIN_MS: margin }, providerConfig, pipeline);
    expect(attempt).toThrow(AgentSettingsError);
    expect(attempt).toThrow(/AGENT_TIME_MARGIN_MS.*PIPELINE_WORKER_BUDGET_MS/);
    expect(attempt).not.toThrow(new RegExp(String(margin)));
  });

  it("fails naming EVIDENCE_EXCERPT_MAX_CHARS above 2000 without echoing the value", () => {
    const attempt = () =>
      toAgentSettings({ ...env, EVIDENCE_EXCERPT_MAX_CHARS: 2001 }, providerConfig, pipeline);
    expect(attempt).toThrow(AgentSettingsError);
    expect(attempt).toThrow(/EVIDENCE_EXCERPT_MAX_CHARS/);
    expect(attempt).not.toThrow(/2001/);
  });
});
