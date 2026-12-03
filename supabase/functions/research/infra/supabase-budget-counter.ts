import type { BudgetCounter, ProgressCounterPort } from "../application/budget-enforcer.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

/** ProgressCounterPort over `reserve_budget`: one atomic conditional increment per call. */
export class SupabaseProgressCounter implements ProgressCounterPort {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async tryReserve(sessionId: string, counter: BudgetCounter, limit: number): Promise<boolean> {
    const data = await callRpc(this.#client, "reserve_budget", {
      p_session_id: sessionId,
      p_counter: counter,
      p_limit: Math.min(limit, 2_147_483_647),
    });
    if (typeof data !== "boolean") throw new DatabaseError("reserve_budget", null);
    return data;
  }
}

export function makeSupabaseProgressCounter(client: RpcClient): SupabaseProgressCounter {
  return new SupabaseProgressCounter(client);
}
