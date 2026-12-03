import { z } from "zod";
import type {
  AnonymousSessionRecord,
  AnonymousSessionRepository,
} from "../application/ports/anonymous-session-repository.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const AnonymousRowSchema = z.object({
  id: z.string(),
  credential_hash: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
});

/** AnonymousSessionRepository over database functions called through `rpc`. */
export class SupabaseAnonymousSessionRepository implements AnonymousSessionRepository {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async create(record: AnonymousSessionRecord): Promise<void> {
    await callRpc(this.#client, "create_anonymous_session", {
      p_id: record.id,
      p_credential_hash: record.credentialHash,
      p_created_at: record.createdAt.toISOString(),
      p_expires_at: record.expiresAt.toISOString(),
    });
  }

  async findByCredentialHash(credentialHash: string): Promise<AnonymousSessionRecord | null> {
    const operation = "find_anonymous_session_by_credential_hash";
    const data = await callRpc(this.#client, operation, { p_credential_hash: credentialHash });
    if (data === null || data === undefined) return null;
    const parsed = AnonymousRowSchema.safeParse(data);
    if (!parsed.success) throw new DatabaseError(operation, null);
    return {
      id: parsed.data.id,
      credentialHash: parsed.data.credential_hash,
      createdAt: new Date(parsed.data.created_at),
      expiresAt: new Date(parsed.data.expires_at),
    };
  }
}

export function makeSupabaseAnonymousSessionRepository(
  client: RpcClient,
): SupabaseAnonymousSessionRepository {
  return new SupabaseAnonymousSessionRepository(client);
}
