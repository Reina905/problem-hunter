import type {
  AuditStatus,
  ClaimType,
  ExcerptOrigin,
  SourceAccessibility,
} from "@problem-hunter/contracts";
import { independentSourceCount, type SourceEvidenceInput } from "./source-independence.ts";

/** The Evidence_Auditor's judgment of one Excerpt against a Claim statement (Requirement 20.6). */
export type ExcerptJudgment = "entails" | "partially_supports" | "does_not_support" | "contradicts";

/** One linked Evidence_Record, as judged by the Evidence_Auditor. */
export interface ClaimSupport {
  /** The Pool_Source of the Excerpt, with the Excerpt in `excerpts`. */
  readonly source: SourceEvidenceInput;
  readonly accessibility: SourceAccessibility;
  readonly excerptOrigin: ExcerptOrigin;
  /** True only when the Excerpt passed verification against its Pool_Source (Requirement 20.4). */
  readonly excerptVerified: boolean;
  readonly judgment: ExcerptJudgment;
}

export interface ClaimStatusInput {
  readonly claimType: ClaimType;
  readonly minIndependentSources: number;
  /** False when verification could not be completed (Requirement 20.7, 20.10). */
  readonly verificationComplete: boolean;
  readonly supports: readonly ClaimSupport[];
}

/** Requirement 20.7: ordered rules. Never returns `verified` for a non-fact or unverifiable set (15.8, 20.11). */
export function deriveClaimStatus(input: ClaimStatusInput): AuditStatus {
  if (!input.verificationComplete) return "needs_review";

  // Only verified Excerpts count as evidence at all.
  const verified = input.supports.filter((support) => support.excerptVerified);

  if (
    verified.some(
      (support) => support.judgment === "contradicts" && support.accessibility === "accessible",
    )
  ) {
    return "contradicted";
  }

  if (input.claimType === "fact") {
    const entailing = verified.filter(
      (support) =>
        support.judgment === "entails" &&
        support.accessibility === "accessible" &&
        support.excerptOrigin === "extracted_content",
    );
    if (
      independentSourceCount(mergeBySource(entailing)) >= input.minIndependentSources &&
      entailing.length > 0
    ) {
      return "verified";
    }
  }

  const supporting = verified.filter(
    (support) => support.judgment === "entails" || support.judgment === "partially_supports",
  );
  if (supporting.some((support) => support.accessibility !== "inaccessible")) {
    return "partially_supported";
  }
  if (supporting.length > 0) return "needs_review";
  return "unsupported";
}

/** Merges supports of one Pool_Source so that it counts once, keeping every Excerpt. */
function mergeBySource(supports: readonly ClaimSupport[]): SourceEvidenceInput[] {
  const bySource = new Map<string, SourceEvidenceInput>();
  for (const { source } of supports) {
    const existing = bySource.get(source.sourceId);
    bySource.set(
      source.sourceId,
      existing ? { ...existing, excerpts: [...existing.excerpts, ...source.excerpts] } : source,
    );
  }
  return [...bySource.values()];
}

export interface LinkedClaimStatus {
  readonly claimType: ClaimType;
  readonly status: AuditStatus;
}

/** Requirement 20.8: ordered rules over the Claims linked to an Opportunity. */
export function deriveOpportunityStatus(claims: readonly LinkedClaimStatus[]): AuditStatus {
  if (claims.some((claim) => claim.status === "contradicted")) return "contradicted";
  const facts = claims.filter((claim) => claim.claimType === "fact");
  if (facts.some((claim) => claim.status === "needs_review")) return "needs_review";
  if (facts.length > 0 && facts.every((claim) => claim.status === "verified")) return "verified";
  if (
    claims.some((claim) => claim.status === "verified" || claim.status === "partially_supported")
  ) {
    return "partially_supported";
  }
  return "unsupported";
}
