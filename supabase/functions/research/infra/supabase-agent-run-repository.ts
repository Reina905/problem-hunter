import type {
  AgentRunRepository,
  FinishAgentRunInput,
  StartAgentRunInput,
} from "../application/ports/agent-run-repository.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

/** AgentRunRepository over `start_agent_run` and `finish_agent_run` (the `agent_runs` table). */
export class SupabaseAgentRunRepository implements AgentRunRepository {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async start(input: StartAgentRunInput): Promise<string> {
    const data = await callRpc(this.#client, "start_agent_run", {
      p_session_id: input.sessionId,
      p_stage: input.stage,
      p_agent_type: input.agentType,
      p_now: input.now.toISOString(),
    });
    if (typeof data !== "string" || data.length === 0) {
      throw new DatabaseError("start_agent_run", null);
    }
    return data;
  }

  async finish(input: FinishAgentRunInput): Promise<void> {
    await callRpc(this.#client, "finish_agent_run", {
      p_run_id: input.runId,
      p_status: input.status,
      p_error_code: input.errorCode,
      p_now: input.now.toISOString(),
    });
  }
}

export function makeSupabaseAgentRunRepository(client: RpcClient): SupabaseAgentRunRepository {
  return new SupabaseAgentRunRepository(client);
}
