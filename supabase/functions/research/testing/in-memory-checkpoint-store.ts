import type { CheckpointStore, StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import { EvidenceDataError, type InMemoryEvidenceData } from "./in-memory-evidence-data.ts";

/**
 * Test double of the CheckpointStore. Writes arrive through the Findings_Store and
 * Evidence_Store units (rule 6); `seed` stands in for a unit's checkpoint write.
 */
export class InMemoryCheckpointStore implements CheckpointStore {
  readonly #data: InMemoryEvidenceData;

  constructor(data: InMemoryEvidenceData) {
    this.#data = data;
  }

  load(sessionId: string, stage: ResearchStage): Promise<StageCheckpoint | null> {
    return this.#data.read("loadCheckpoint", () => {
      const row = this.#data.tables.checkpoints.get(`${sessionId}|${stage}`);
      if (row === undefined) return null;
      if (row.corrupt) throw new EvidenceDataError("CHECKPOINT_CORRUPT");
      return structuredClone(row.checkpoint);
    });
  }

  save(sessionId: string, checkpoint: StageCheckpoint): Promise<void> {
    return this.#data.write("saveCheckpointDirect", () => {
      this.#data.saveCheckpoint(sessionId, checkpoint);
    });
  }
  /**
   * A completed checkpoint stays completed. A stage that wrote no checkpoint has
   * nothing to complete, so the call changes nothing.
   */
  markComplete(sessionId: string, stage: ResearchStage): Promise<void> {
    return this.#data.write("markCheckpointComplete", () => {
      const row = this.#data.tables.checkpoints.get(`${sessionId}|${stage}`);
      if (row !== undefined) row.isComplete = true;
    });
  }

  /** Test-side checkpoint write with the same monotonic rule as a unit write. */
  seed(sessionId: string, checkpoint: StageCheckpoint): void {
    this.#data.saveCheckpoint(sessionId, checkpoint);
  }

  /** Whether the stage checkpoint is completed, for assertions. */
  isComplete(sessionId: string, stage: ResearchStage): boolean {
    return this.#data.tables.checkpoints.get(`${sessionId}|${stage}`)?.isComplete ?? false;
  }
}

// The core tsconfig has no DOM or Node lib; the test runtime provides structuredClone.
declare const structuredClone: <T>(value: T) => T;
