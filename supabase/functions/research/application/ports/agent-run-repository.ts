import type { StageAgentType, ResearchStage } from "./stage-scheduler.ts";
import type { StageErrorCode } from "../retry-policy.ts";
export type AgentRunStatus = "running" | "completed" | "failed";
export interface StartAgentRunInput {
  readonly sessionId: string;
  readonly stage: ResearchStage;
  /** The agent type the executing Stage_Handler declares (Decision D28). */
  readonly agentType: StageAgentType;
  readonly now: Date;
}
export interface FinishAgentRunInput {
  readonly runId: string;
  readonly status: Exclude<AgentRunStatus, "running">;
  /** A fixed error code, never a message (Requirement 10.6). Null unless the run failed. */
  readonly errorCode: StageErrorCode | null;
  readonly now: Date;
}
/** Records one `agent_runs` row per executed stage attempt (Requirement 8.5, 8.14). */
export interface AgentRunRepository {
  /** Inserts a row in the status `running` and returns its identifier. */
  start(input: StartAgentRunInput): Promise<string>;
  /** Sets the final status of a `running` row; a row already finished is left unchanged. */
  finish(input: FinishAgentRunInput): Promise<void>;
}
