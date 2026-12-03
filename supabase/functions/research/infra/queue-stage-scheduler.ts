import { STAGE_MESSAGE_SCHEMA_VERSION } from "@problem-hunter/contracts";
import { z } from "zod";
import type { ResearchStage, StageScheduler } from "../application/ports/stage-scheduler.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const RequestStageRowSchema = z.object({
  applied: z.boolean(),
  job_id: z.string().nullable(),
  message_id: z.union([z.number(), z.string()]).nullable(),
});

/**
 * StageScheduler over `request_stage`: one transaction inserts the job (unique per
 * session and stage) and sends the pgmq message only when the job was new. A repeated
 * request is a no-op that still reports ok. A missing session creates nothing and
 * is reported as a failure. Never throws.
 */
export class QueueStageScheduler implements StageScheduler {
  readonly #client: RpcClient;
  readonly #maxAttempts: number;

  constructor(client: RpcClient, maxAttempts: number) {
    this.#client = client;
    this.#maxAttempts = maxAttempts;
  }

  async requestStage(
    sessionId: string,
    stage: ResearchStage,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly cause: unknown }> {
    const name = "request_stage";
    try {
      const data = await callRpc(this.#client, name, {
        p_session_id: sessionId,
        p_stage: stage,
        p_schema_version: STAGE_MESSAGE_SCHEMA_VERSION,
        p_max_attempts: this.#maxAttempts,
      });
      const rows = z.array(RequestStageRowSchema).safeParse(data);
      const row = rows.success ? rows.data[0] : undefined;
      if (!rows.success || rows.data.length !== 1 || row === undefined) {
        return { ok: false, cause: new DatabaseError(name, null) };
      }
      // applied = false with no job id means the session does not exist.
      if (!row.applied && row.job_id === null) {
        return { ok: false, cause: new DatabaseError(name, null) };
      }
      return { ok: true };
    } catch (cause) {
      return { ok: false, cause };
    }
  }
}

export function makeQueueStageScheduler(client: RpcClient, maxAttempts: number): StageScheduler {
  return new QueueStageScheduler(client, maxAttempts);
}
