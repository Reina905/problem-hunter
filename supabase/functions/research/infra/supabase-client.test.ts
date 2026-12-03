import { describe, expect, it } from "vitest";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";
import { SupabaseResearchSessionRepository } from "./supabase-research-session-repository.ts";

const SECRET = "postgres://user:hunter2@db.example.com/postgres SELECT * FROM t sb_secret_key";

describe("callRpc error normalization", () => {
  it("keeps only the operation and a SQLSTATE, never driver text", async () => {
    const client: RpcClient = {
      rpc: () =>
        Promise.resolve({ data: null, error: { code: "23505", message: SECRET } as never }),
    };
    const error = await callRpc(client, "find_session_by_id", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).toBe("Database operation failed: find_session_by_id (23505)");
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("normalizes a thrown transport error without leaking its message", async () => {
    const client: RpcClient = { rpc: () => Promise.reject(new Error(SECRET)) };
    const error = await callRpc(client, "find_session_by_id", {}).catch((e: unknown) => e);
    expect((error as Error).message).toBe("Database operation failed: find_session_by_id");
  });

  it("rejects a malformed row without echoing its contents", async () => {
    const client: RpcClient = {
      rpc: () => Promise.resolve({ data: { id: SECRET }, error: null }),
    };
    const repository = new SupabaseResearchSessionRepository(client);
    const error = await repository.findById("x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect((error as Error).message).not.toContain("hunter2");
  });
});
