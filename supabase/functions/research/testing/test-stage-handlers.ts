import type { ResearchPool } from "../application/ports/research-pool.ts";
import type {
  StageAgentType,
  StageContext,
  StageHandler,
  StageOutcome,
} from "../application/ports/stage-handler.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";

// The core type-check has no DOM or runtime lib; name only the timer API used here.
declare function setTimeout(callback: () => void, ms: number): unknown;
declare function clearTimeout(handle: unknown): void;

/** Test-only handlers. Production composition registers none of them (9.5). */

export function makeNoopHandler(
  stage: ResearchStage,
  agentType: StageAgentType = "pain_hunter",
): StageHandler {
  return { stage, agentType, execute: () => Promise.resolve("completed") };
}

export function makeFailingHandler(
  stage: ResearchStage,
  error: unknown = new Error("test handler failure"),
  agentType: StageAgentType = "pain_hunter",
): StageHandler {
  return { stage, agentType, execute: () => Promise.reject(error) };
}

/** Resolves `completed` after `delayMs`, or rejects early when the signal aborts. */
export function makeSlowHandler(
  stage: ResearchStage,
  delayMs: number,
  agentType: StageAgentType = "pain_hunter",
): StageHandler {
  return {
    stage,
    agentType,
    execute: (context: StageContext) =>
      new Promise<StageOutcome>((resolve, reject) => {
        const signal = context.abortSignal;
        if (signal.aborted) {
          reject(signal.reason ?? new Error("aborted"));
          return;
        }
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error("aborted"));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve("completed");
        }, delayMs);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
  };
}

/**
 * Adds one Pool_Source through the research pool service, then throws. The
 * source must survive the failed attempt (INT-10). The pool is injected
 * because `StageServices.researchPool` is read-only for real handlers.
 */
export function makePartialPersistenceHandler(
  stage: ResearchStage,
  pool: Pick<ResearchPool, "addSource">,
  options: { readonly url?: string; readonly agentType?: StageAgentType } = {},
): StageHandler {
  const url = options.url ?? "https://example.com/partial-persistence";
  return {
    stage,
    agentType: options.agentType ?? "pain_hunter",
    async execute(context: StageContext): Promise<StageOutcome> {
      await pool.addSource(
        context.sessionId,
        {
          canonicalUrl: url,
          originalUrl: url,
          sourceType: "community",
          origin: "search",
          provider: "test",
          discoveredByStage: stage,
          discoveryQuery: null,
          reusedFromCache: false,
          extractedContent: null,
          contentHash: null,
          contentTruncated: false,
        },
        context.scopeLimits.maxSources,
      );
      throw new Error("test handler failure after partial persistence");
    },
  };
}

/** Resolves `continue` for the first `continueCount` executions of a session, then `completed`. */
export function makeContinuationHandler(
  stage: ResearchStage,
  continueCount = 1,
  agentType: StageAgentType = "pain_hunter",
): StageHandler {
  const calls = new Map<string, number>();
  return {
    stage,
    agentType,
    execute(context: StageContext): Promise<StageOutcome> {
      const seen = calls.get(context.sessionId) ?? 0;
      calls.set(context.sessionId, seen + 1);
      return Promise.resolve<StageOutcome>(seen < continueCount ? "continue" : "completed");
    },
  };
}
