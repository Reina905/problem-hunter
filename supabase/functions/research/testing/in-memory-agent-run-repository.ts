import type {
  AgentRunRepository,
  AgentRunStatus,
  FinishAgentRunInput,
  StartAgentRunInput,
} from "../application/ports/agent-run-repository.ts";
import type { StageErrorCode } from "../application/retry-policy.ts";
import type { ResearchStage, StageAgentType } from "../application/ports/stage-scheduler.ts";
export interface AgentRunRow {
  readonly id: string;
  readonly sessionId: string;
  readonly stage: ResearchStage;
  readonly agentType: StageAgentType;
  readonly status: AgentRunStatus;
  readonly errorCode: StageErrorCode | null;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
}
/** Test double. `rows` is exposed read-only for assertions. */
export class InMemoryAgentRunRepository implements AgentRunRepository {
  readonly #rows = new Map<string, AgentRunRow>();
  #next = 0;
  #failFinish = false;
  get rows(): readonly AgentRunRow[] {
    return [...this.#rows.values()];
  }
  /** Makes subsequent `finish` calls reject, to test that recording failures never fail a stage. */
  failFinishWith(enabled: boolean): void {
    this.#failFinish = enabled;
  }
  start(input: StartAgentRunInput): Promise<string> {
    this.#next += 1;
    const id = `agent-run-${this.#next}`;
    this.#rows.set(id, {
      id,
      sessionId: input.sessionId,
      stage: input.stage,
      agentType: input.agentType,
      status: "running",
      errorCode: null,
      startedAt: input.now,
      finishedAt: null,
    });
    return Promise.resolve(id);
  }
  finish(input: FinishAgentRunInput): Promise<void> {
    if (this.#failFinish) return Promise.reject(new Error("agent run finish failed"));
    const row = this.#rows.get(input.runId);
    if (row !== undefined && row.status === "running") {
      this.#rows.set(input.runId, {
        ...row,
        status: input.status,
        errorCode: input.errorCode,
        finishedAt: input.now,
      });
    }
    return Promise.resolve();
  }
}
