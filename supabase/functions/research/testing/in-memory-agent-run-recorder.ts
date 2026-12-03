import type { AgentRunDetails, AgentRunRecorder } from "../application/ports/agent-run-recorder.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import type { InMemoryEvidenceData } from "./in-memory-evidence-data.ts";

/** Test double of the AgentRunRecorder. Stores the model and Prompt_Version only. */
export class InMemoryAgentRunRecorder implements AgentRunRecorder {
  readonly #data: InMemoryEvidenceData;

  constructor(data: InMemoryEvidenceData) {
    this.#data = data;
  }

  recordRun(sessionId: string, stage: ResearchStage, details: AgentRunDetails): Promise<boolean> {
    return this.#data.write("recordRun", () => {
      for (const run of this.#data.tables.runs.values()) {
        if (run.sessionId === sessionId && run.stage === stage && run.status === "running") {
          run.model = details.model;
          run.promptVersion = details.promptVersion;
          return true;
        }
      }
      return false;
    });
  }

  /** Test-side: starts the `running` row of a stage. Returns the run id. */
  start(sessionId: string, stage: ResearchStage): string {
    return this.#data.seedRun(sessionId, stage);
  }

  /** Test-side: ends a run, so `recordRun` no longer finds it. */
  finish(runId: string): void {
    this.#data.finishRun(runId);
  }

  /** Recorded details of a run, for assertions. */
  details(
    runId: string,
  ): { readonly model: string | null; readonly promptVersion: string | null } | null {
    const run = this.#data.tables.runs.get(runId);
    return run === undefined ? null : { model: run.model, promptVersion: run.promptVersion };
  }
}
