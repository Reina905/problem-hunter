import type { StageCheckpoint } from "../agents/shared/checkpoint-schemas.ts";
import type { ResearchStage } from "./stage-scheduler.ts";

/**
 * Resumable state of one Agent_Handler for one session and stage. The type is
 * inferred from `StageCheckpointSchema`. No cycle: the schemas module imports
 * no Port.
 */
export type { StageCheckpoint };

export interface CheckpointStore {
  /**
   * Returns the validated checkpoint, or null when none exists. A stored state
   * that fails validation is a typed error, never a silent reset.
   */
  load(sessionId: string, stage: ResearchStage): Promise<StageCheckpoint | null>;
  /**
   * Saves a checkpoint for a step that produced no unit to persist (for example a Pain_Point whose
   * every item was discarded), so a redelivery does not repeat the step. Same monotonic rule as a
   * unit write: a lower or equal sequence and a completed checkpoint are left unchanged.
   */
  save(sessionId: string, checkpoint: StageCheckpoint): Promise<void>;
  /** Marks the checkpoint complete. A completed checkpoint is never reopened. */
  markComplete(sessionId: string, stage: ResearchStage): Promise<void>;
}
