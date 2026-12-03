import type { BudgetEnforcer } from "../budget-enforcer.ts";
import { buildAnalysisCacheKey, buildAnalysisContentHash } from "../cache/cache-key.ts";
import type { CacheManager, CacheValueSchema } from "../cache/cache-manager.ts";
import type { LLMProvider, LLMRequest, LLMResponse } from "../ports/llm-provider.ts";
import type { ProgressReporter } from "../ports/progress-reporter.ts";
import type { ScopeLimits } from "../ports/scope-limits-provider.ts";
import type { AnalysisDescriptor, StageAnalyze } from "../ports/stage-handler.ts";

export interface AnalysisFacadeDeps {
  readonly provider: LLMProvider;
  readonly cacheManager: CacheManager;
  readonly budget: BudgetEnforcer;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
  readonly sessionId: string;
  readonly scopeLimits: ScopeLimits;
  /** Configured model name; part of the Cache_Key so a model change misses. */
  readonly model: string;
}

/**
 * Analysis_Facade (Requirements 17.3, 17.8, 17.9). Order: cache read, deduplication,
 * analysis reservation, wrapped LLMProvider, store. The key holds only digests and
 * identifiers of the analysis kind plus the session scope (Decision D9), never readable
 * content, a session credential, or a provider credential. The facade passes the request
 * through unchanged: it never builds a system instruction from untrusted content.
 */
export function makeAnalysisFacade(deps: AnalysisFacadeDeps): StageAnalyze {
  return async function analyze<T>(
    request: LLMRequest<T>,
    descriptor: AnalysisDescriptor,
  ): Promise<LLMResponse<T>> {
    const contentHash = await buildAnalysisContentHash({
      systemInstruction: request.systemInstruction,
      untrustedContent: request.untrustedContent,
      generationParameters: {
        temperature: request.temperature,
        maxOutputTokens: request.maxOutputTokens,
      },
    });
    const cacheKey = await buildAnalysisCacheKey({
      contentHash,
      agentType: descriptor.agentType,
      promptVersion: descriptor.promptVersion,
      model: deps.model,
      analysisParameters: {
        temperature: request.temperature,
        maxOutputTokens: request.maxOutputTokens,
      },
      outputSchemaVersion: descriptor.outputSchemaVersion,
      scopeId: deps.sessionId,
    });

    // A cached entry is accepted only if its value still satisfies the CURRENT Output_Schema
    // (Requirements 15.10, 17.8); otherwise the Cache_Manager treats it as a miss.
    const schema: CacheValueSchema<LLMResponse<T>> = {
      safeParse(entry) {
        if (entry === null || typeof entry !== "object") return { success: false };
        const candidate = entry as { value?: unknown; model?: unknown };
        if (typeof candidate.model !== "string") return { success: false };
        const parsed = request.outputSchema.safeParse(candidate.value);
        if (!parsed.success) return { success: false };
        return { success: true, data: { ...(entry as LLMResponse<T>), value: parsed.data } };
      },
    };

    const { value, servedFromCache } = await deps.cacheManager.getOrCompute<LLMResponse<T>>(
      "ai_analysis",
      cacheKey,
      "ai_analysis",
      {
        schema,
        provenance: {
          scopeId: deps.sessionId,
          agentType: descriptor.agentType,
          model: deps.model,
          promptVersion: descriptor.promptVersion,
          outputSchemaVersion: descriptor.outputSchemaVersion,
        },
      },
      async () => {
        await deps.budget.reserve(deps.sessionId, "analysis", deps.scopeLimits.maxAnalyses);
        // A response rejected by the Output_Schema makes the provider throw, so it is never stored.
        return deps.provider.generate(request);
      },
    );
    if (servedFromCache) await deps.progress.reportCountersChanged(deps.sessionId);
    return value;
  };
}
