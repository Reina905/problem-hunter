import { z } from "zod";
import type {
  StageQueueGateway,
  StageQueueMessage,
} from "../application/ports/stage-queue-gateway.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const MessageRowSchema = z.object({
  message_id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  read_count: z.number().int().nonnegative(),
  raw_message: z.unknown(),
});

function assertMessageId(operation: string, messageId: string): void {
  if (!/^\d+$/.test(messageId)) throw new DatabaseError(operation, null);
}

/** StageQueueGateway over the pgmq wrapper functions (read, archive, delay). */
export class SupabaseStageQueueGateway implements StageQueueGateway {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async readMessages(
    qty: number,
    visibilityTimeoutSeconds: number,
  ): Promise<readonly StageQueueMessage[]> {
    const name = "read_stage_messages";
    const data = await callRpc(this.#client, name, {
      p_qty: Math.max(0, Math.trunc(qty)),
      p_vt_seconds: Math.max(0, Math.ceil(visibilityTimeoutSeconds)),
    });
    if (!Array.isArray(data)) throw new DatabaseError(name, null);
    return data.map((item): StageQueueMessage => {
      const parsed = MessageRowSchema.safeParse(item);
      if (!parsed.success) throw new DatabaseError(name, null);
      return {
        messageId: String(parsed.data.message_id),
        readCount: parsed.data.read_count,
        raw: parsed.data.raw_message,
      };
    });
  }

  async archiveMessage(messageId: string): Promise<void> {
    const name = "archive_stage_message";
    assertMessageId(name, messageId);
    // Archiving an already archived message is a no-op, so the boolean is not an error.
    await callRpc(this.#client, name, { p_message_id: messageId });
  }

  async delayMessage(messageId: string, delaySeconds: number): Promise<void> {
    const name = "delay_stage_message";
    assertMessageId(name, messageId);
    await callRpc(this.#client, name, {
      p_message_id: messageId,
      p_delay_seconds: Math.max(0, Math.ceil(delaySeconds)),
    });
  }
}

export function makeSupabaseStageQueueGateway(client: RpcClient): SupabaseStageQueueGateway {
  return new SupabaseStageQueueGateway(client);
}
