import type { AgentRunDetails, AgentRunRecorder } from "../application/ports/agent-run-recorder.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import { PersistenceError } from "../application/agents/shared/checkpoint-schemas.ts";
import type { RpcClient } from "./supabase-client.ts";
import { callPersistenceRpc } from "./supabase-persistence-rpc.ts";

/** AgentRunRecorder over `record_agent_run_details`. Sends no prompt text and no response text. */
export class SupabaseAgentRunRecorder implements AgentRunRecorder {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async recordRun(
    sessionId: string,
    stage: ResearchStage,
    details: AgentRunDetails,
  ): Promise<boolean> {
    const data = await callPersistenceRpc(this.#client, "record_agent_run_details", {
      p_session_id: sessionId,
      p_stage: stage,
      p_model: details.model,
      p_prompt_version: details.promptVersion,
    });
    if (typeof data !== "boolean") throw new PersistenceError("bad_result");
    return data;
  }
}

export function makeSupabaseAgentRunRecorder(client: RpcClient): SupabaseAgentRunRecorder {
  return new SupabaseAgentRunRecorder(client);
}
