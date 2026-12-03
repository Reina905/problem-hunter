import { ProgressViewSchema, RESEARCH_STAGE_NAMES } from "@problem-hunter/contracts";
import type { ProgressView } from "@problem-hunter/contracts";
import type { ProgressViewInput } from "./ports/progress-reporter.ts";

export type { ProgressViewInput };

type StageState = ProgressView["stages"][number]["state"];

/**
 * Pure. Derives the public progress representation. The session status decides
 * every stage state; jobs only decide whether an agent is actively working.
 * The result is validated, so it can never carry anything the schema forbids.
 */
export function buildProgressView(input: ProgressViewInput): ProgressView {
  const { session } = input;
  const stageNames: readonly string[] = RESEARCH_STAGE_NAMES;
  const activeIndex = stageNames.indexOf(session.status); // -1 unless a stage is active
  const failedIndex =
    session.status === "failed" && session.failure !== null
      ? stageNames.indexOf(session.failure.failedAtStatus)
      : -1;

  const stateAt = (index: number): StageState => {
    if (session.status === "completed") return "completed";
    if (session.status === "failed") {
      if (failedIndex === -1) return "pending";
      if (index < failedIndex) return "completed";
      return index === failedIndex ? "failed" : "pending";
    }
    if (activeIndex === -1) return "pending";
    if (index < activeIndex) return "completed";
    return index === activeIndex ? "running" : "pending";
  };

  const activeStage = RESEARCH_STAGE_NAMES[activeIndex]; // undefined when no stage is active
  const hasRunningJob =
    activeStage !== undefined &&
    input.jobs.some((job) => job.stage === activeStage && job.state === "running");
  const activeAgentType =
    activeStage !== undefined && hasRunningJob ? (input.agentByStage[activeStage] ?? null) : null;

  const view = {
    status: session.status,
    currentStageIndex: activeIndex === -1 ? null : activeIndex + 1,
    activeAgentType,
    stages: RESEARCH_STAGE_NAMES.map((stage, index) => ({ stage, state: stateAt(index) })),
    sourcesFound: input.sourcesFound,
    sourcesReusedFromCache: input.sourcesReusedFromCache,
    ...(session.failure === null ? {} : { failureCode: session.failure.code }),
    updatedAt: session.updatedAt.toISOString(),
  };
  return ProgressViewSchema.parse(view);
}
