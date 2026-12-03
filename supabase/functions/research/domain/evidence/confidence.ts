import type { AuditStatus } from "@problem-hunter/contracts";

/** Confidence_Level, ordered from weakest to strongest. */
export type ConfidenceLevel = "low" | "medium" | "high";

const LEVEL_RANK: Readonly<Record<ConfidenceLevel, number>> = { low: 0, medium: 1, high: 2 };

export interface PainPointConfidenceInput {
  /** Independent_Source_Count of the Pain_Point. */
  readonly independentSourceCount: number;
  /** Number of distinct Source_Types covered by the linked Evidence_Records. */
  readonly sourceTypeCount: number;
  /** True when any linked Claim has the Audit_Status `contradicted`. */
  readonly hasContradictedClaim: boolean;
}

/** Requirement 19.1. */
export function painPointConfidence(input: PainPointConfidenceInput): ConfidenceLevel {
  if (input.hasContradictedClaim || input.independentSourceCount < 2) return "low";
  if (input.independentSourceCount >= 3 && input.sourceTypeCount >= 2) return "high";
  return "medium";
}

/** Level mapped from an Audit_Status (Requirement 19.2). */
export function auditStatusLevel(status: AuditStatus): ConfidenceLevel {
  switch (status) {
    case "verified":
      return "high";
    case "partially_supported":
      return "medium";
    case "unsupported":
    case "contradicted":
    case "needs_review":
      return "low";
  }
}

/** Requirement 19.2: the lower of the Pain_Point level and the Audit_Status level. */
export function auditConfidence(
  painPointLevel: ConfidenceLevel,
  auditStatus: AuditStatus,
): ConfidenceLevel {
  const mapped = auditStatusLevel(auditStatus);
  return LEVEL_RANK[painPointLevel] <= LEVEL_RANK[mapped] ? painPointLevel : mapped;
}
