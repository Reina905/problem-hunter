import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import type { StageHandler } from "./ports/stage-handler.ts";
import type { ResearchStage } from "./ports/stage-scheduler.ts";

export interface HandlerRegistry {
  get(stage: ResearchStage): StageHandler | null;
}

/**
 * Maps each of the eight stages to exactly one handler. Throws at composition
 * time when a stage is omitted or served by two handlers (9.3).
 */
export function makeHandlerRegistry(handlers: readonly StageHandler[]): HandlerRegistry {
  const byStage = new Map<ResearchStage, StageHandler>();
  for (const handler of handlers) {
    if (byStage.has(handler.stage)) {
      throw new Error(`Duplicate stage handler for stage: ${handler.stage}`);
    }
    byStage.set(handler.stage, handler);
  }
  const missing = RESEARCH_STAGES.filter((stage) => !byStage.has(stage as ResearchStage));
  if (missing.length > 0) {
    throw new Error(`Missing stage handlers for: ${missing.join(", ")}`);
  }
  return { get: (stage) => byStage.get(stage) ?? null };
}
