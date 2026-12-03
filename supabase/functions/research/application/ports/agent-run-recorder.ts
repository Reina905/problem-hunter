import type { ResearchStage } from "./stage-scheduler.ts";

export interface AgentRunDetails {
  /** Model identifier reported by the LLM_Response. */
  readonly model: string;
  readonly promptVersion: string;
}

/** Records no prompt text and no response text (Requirement 21.7). */
export interface AgentRunRecorder {
  /**
   * Updates the single `running` `agent_runs` row of the stage. Resolves false,
   * and changes nothing, when no running row exists.
   */
  recordRun(sessionId: string, stage: ResearchStage, details: AgentRunDetails): Promise<boolean>;
}
