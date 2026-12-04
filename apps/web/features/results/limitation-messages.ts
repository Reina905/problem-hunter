import type { LimitationCode } from "@problem-hunter/contracts";

/**
 * One fixed sentence per Research_Limitation code (Requirement 14.5). The text
 * is authored here and never built from retrieved content or server text.
 */
export const LIMITATION_MESSAGES: Readonly<Record<LimitationCode, string>> = Object.freeze({
  allotment_exhausted:
    "The research reached its limit on searches or analyses, so some work was not done.",
  stage_truncated: "A research stage was cut short, so its findings may be incomplete.",
  single_source_type:
    "The findings come from one type of source only, so they lack independent confirmation.",
  no_sources_found: "No sources were found for part of this research.",
  insufficient_evidence: "There was not enough evidence to support some findings.",
  items_discarded: "Some items were discarded because they did not meet the validation rules.",
  no_validated_pain_points: "No pain point could be validated with the evidence collected.",
  no_gap_found: "No market gap was identified for some pain points.",
  no_economic_context: "No economic context was collected for this research.",
  commercial_viability_unproven:
    "Willingness to pay was not shown by the evidence, so commercial viability is unproven.",
  persona_rejected: "A persona was not shown because it did not pass validation.",
  audit_incomplete: "The evidence audit did not finish, so some claims were not audited.",
});

export function limitationMessage(code: LimitationCode): string {
  return LIMITATION_MESSAGES[code];
}
