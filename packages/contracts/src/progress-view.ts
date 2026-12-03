import { z } from "zod";

import { SessionStatusSchema } from "./session-status.ts";
import { FailureCodeSchema } from "./session-view.ts";

/**
 * The eight research stages in execution order. Mirrors the Research Core
 * domain's stage list; duplicated here because contracts must not import
 * application-layer code.
 */
export const RESEARCH_STAGE_NAMES = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
] as const;

export const ResearchStageNameSchema = z.enum(RESEARCH_STAGE_NAMES);

const StageProgressEntrySchema = z.strictObject({
  stage: ResearchStageNameSchema,
  state: z.enum(["pending", "running", "completed", "failed"]),
});

/**
 * Public progress representation of a research session. Strict: it carries no
 * owner identifier, credential, job identifier, error message, or source content.
 */
export const ProgressViewSchema = z.strictObject({
  status: SessionStatusSchema,
  /** 1-based index of the current stage, or null when no stage is active. */
  currentStageIndex: z.number().int().min(1).max(8).nullable(),
  activeAgentType: z
    .enum(["pain_hunter", "market_hunter", "opportunity_architect", "evidence_auditor"])
    .nullable(),
  stages: z.array(StageProgressEntrySchema).length(8),
  sourcesFound: z.number().int().min(0),
  sourcesReusedFromCache: z.number().int().min(0),
  failureCode: FailureCodeSchema.optional(),
  updatedAt: z.string().datetime(),
});

export type ProgressView = z.infer<typeof ProgressViewSchema>;
