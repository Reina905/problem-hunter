import { z } from "zod";

/**
 * Research session lifecycle: Pending, one status per research stage
 * (in execution order), then a terminal Completed or Failed.
 */
export const SessionStatusSchema = z.enum([
  "pending",
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
  "completed",
  "failed",
]);

export type SessionStatus = z.infer<typeof SessionStatusSchema>;
