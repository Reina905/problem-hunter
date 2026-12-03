import { CheckpointCorruptError } from "../application/agents/shared/checkpoint-schemas.ts";
import { StageCheckpointSchema } from "../application/agents/shared/checkpoint-schemas.ts";
import type { CheckpointStore, StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import type { RpcClient } from "./supabase-client.ts";
import { callPersistenceRpc } from "./supabase-persistence-rpc.ts";

/** CheckpointStore over `load_stage_checkpoint`, `save_stage_checkpoint`, and `complete_stage_checkpoint`. */
export class SupabaseCheckpointStore implements CheckpointStore {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async load(sessionId: string, stage: ResearchStage): Promise<StageCheckpoint | null> {
    const stored = await callPersistenceRpc(this.#client, "load_stage_checkpoint", {
      p_session_id: sessionId,
      p_stage: stage,
    });
    if (stored === null || stored === undefined) return null;
    const parsed = StageCheckpointSchema.safeParse(stored);
    if (!parsed.success || parsed.data.stage !== stage) throw new CheckpointCorruptError(stage);
    return parsed.data;
  }

  async save(sessionId: string, checkpoint: StageCheckpoint): Promise<void> {
    await callPersistenceRpc(this.#client, "save_stage_checkpoint", {
      p_session_id: sessionId,
      p_checkpoint: StageCheckpointSchema.parse(checkpoint),
    });
  }

  async markComplete(sessionId: string, stage: ResearchStage): Promise<void> {
    await callPersistenceRpc(this.#client, "complete_stage_checkpoint", {
      p_session_id: sessionId,
      p_stage: stage,
    });
  }
}

export function makeSupabaseCheckpointStore(client: RpcClient): SupabaseCheckpointStore {
  return new SupabaseCheckpointStore(client);
}
