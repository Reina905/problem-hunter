import type { ResearchConfiguration } from "../../domain/configuration.ts";
import type { EconomicDataProvider } from "./economic-data-provider.ts";
import type { ExtractionProvider } from "./extraction-provider.ts";
import type { LLMRequest, LLMResponse } from "./llm-provider.ts";
import type { ProgressReporter } from "./progress-reporter.ts";
import type { ResearchPool } from "./research-pool.ts";
import type { ScopeLimits } from "./scope-limits-provider.ts";
import type { SearchProvider } from "./search-provider.ts";
import type { ResearchStage, StageAgentType } from "./stage-scheduler.ts";

/** `completed`: all outputs persisted. `continue`: more work remains in this stage. */
export type StageOutcome = "completed" | "continue";

export type { StageAgentType };

/** Caller-supplied identification of an LLM analysis, used to build its cache key. */
export interface AnalysisDescriptor {
  readonly agentType: StageAgentType;
  readonly promptVersion: string;
  readonly outputSchemaVersion: string;
}

export type StageAnalyze = <T>(
  request: LLMRequest<T>,
  descriptor: AnalysisDescriptor,
) => Promise<LLMResponse<T>>;

export interface StageConcurrencyLimiter {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Facades typed as the Spec 03 Ports they wrap. Handlers cannot tell a Facade
 * from a raw adapter, and receive no raw Provider_Port or database client.
 * Pool writes happen inside the Facades, so the pool is exposed read-only.
 */
export interface StageServices {
  readonly search: SearchProvider;
  readonly extraction: ExtractionProvider;
  readonly analyze: StageAnalyze;
  readonly economicData: EconomicDataProvider;
  readonly researchPool: Pick<ResearchPool, "getByCanonicalUrl" | "listSources">;
  readonly concurrencyLimiter: StageConcurrencyLimiter;
  readonly progress: Pick<ProgressReporter, "reportCountersChanged">;
}

/**
 * Structural subset of the platform `AbortSignal`. The core type-check has no DOM
 * or runtime lib, so the Port names only what handlers need; a real `AbortSignal`
 * satisfies it.
 */
export interface StageAbortSignal {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** Deliberately carries no owner, credential, Principal, or database client. */
export interface StageContext {
  readonly sessionId: string;
  readonly configuration: ResearchConfiguration;
  readonly scopeLimits: ScopeLimits;
  readonly abortSignal: StageAbortSignal;
  readonly attempt: number;
  readonly services: StageServices;
}

export interface StageHandler {
  readonly stage: ResearchStage;
  readonly agentType: StageAgentType;
  /**
   * Resolves `completed` only after every output of the stage is persisted.
   * Throws a ProviderError or another error to signal failure.
   */
  execute(context: StageContext): Promise<StageOutcome>;
}
