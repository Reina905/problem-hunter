import { makeAnalysisFacade } from "../application/facades/analysis-facade.ts";
import { makeBudgetEnforcer } from "../application/budget-enforcer.ts";
import { makeCacheManager } from "../application/cache/cache-manager.ts";
import type { PipelineSettings } from "../application/pipeline-settings.ts";
import type { LLMProvider, LLMRequest } from "../application/ports/llm-provider.ts";
import type { AnalysisDescriptor, StageAnalyze } from "../application/ports/stage-handler.ts";
import { FixedClock } from "./fixed-clock.ts";
import { InMemoryCacheProvider } from "./in-memory-cache-provider.ts";
import { InMemoryProgressCounter } from "./in-memory-progress-counter.ts";
import { InMemoryProgressReporter } from "./in-memory-progress-reporter.ts";
import { SequentialIdGenerator } from "./sequential-id-generator.ts";

export interface CapturedAnalysis {
  readonly request: LLMRequest;
  readonly descriptor: AnalysisDescriptor;
}

/**
 * The real Analysis_Facade (AI analysis cache plus analysis budget) over in-memory stores, for
 * handler tests. `captured` lists every request and descriptor a handler sent, so a test can
 * replay one with a changed Prompt_Version and see the cache miss. The budget enforcer throws
 * `BudgetExceededError` past `maxAnalyses`, so a handler that overspends fails loudly.
 */
export function makeCachedAnalyze(provider: LLMProvider, sessionId: string, maxAnalyses = 16) {
  const clock = new FixedClock();
  const settings = {
    cache: {
      enabled: true,
      refreshEnabled: false,
      maxEntries: 100,
      aiTtlSeconds: 100,
      categoryTtlSeconds: {},
    },
    lock: { ttlSeconds: 30, waitTimeoutMs: 1000, pollIntervalMs: 10 },
  } as unknown as PipelineSettings;
  const cacheManager = makeCacheManager({
    cache: new InMemoryCacheProvider(clock),
    clock,
    ids: new SequentialIdGenerator(),
    settings,
    sleep: (ms) => {
      clock.advanceMs(ms);
      return Promise.resolve();
    },
    log: () => undefined,
  });
  const counters = new InMemoryProgressCounter();
  counters.createSession(sessionId);
  const facade = makeAnalysisFacade({
    provider,
    cacheManager,
    budget: makeBudgetEnforcer(counters),
    progress: new InMemoryProgressReporter(),
    sessionId,
    model: "in-memory-model",
    scopeLimits: {
      maxSources: 40,
      maxQueries: 24,
      maxExtractions: 20,
      maxAnalyses,
      maxConcurrency: 3,
    },
  });
  const captured: CapturedAnalysis[] = [];
  const analyze: StageAnalyze = (request, descriptor) => {
    captured.push({ request: request as LLMRequest, descriptor });
    return facade(request, descriptor);
  };
  return { analyze, captured, counters };
}
