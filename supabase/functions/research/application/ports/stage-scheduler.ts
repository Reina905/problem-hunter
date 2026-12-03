import type { SessionStatus } from "@problem-hunter/contracts";

/** The eight research stages: every status except pending, completed, and failed. */
export type ResearchStage = Exclude<SessionStatus, "pending" | "completed" | "failed">;

export interface StageScheduler {
  requestStage(
    sessionId: string,
    stage: ResearchStage,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly cause: unknown }>;
}
