import type { AuditStatus, ClaimType } from "@problem-hunter/contracts";
import {
  auditConfidence,
  painPointConfidence,
  type ConfidenceLevel,
} from "../../../domain/evidence/confidence.ts";
import { deriveOpportunityStatus } from "../../../domain/evidence/claim-status.ts";
import {
  dependentGroups,
  type SourceEvidenceInput,
} from "../../../domain/evidence/source-independence.ts";
import type { ClaimAuditRow } from "../../ports/evidence-store.ts";
import type {
  FindingsSnapshot,
  OpportunityAuditUnit,
  SnapshotClaim,
  SnapshotOpportunity,
  SnapshotPainPoint,
} from "../../ports/findings-store.ts";
import { advanceCheckpoint } from "../shared/agent-runtime.ts";
import type { AuditPhase, AuditPhaseInput, AuditPhaseResult } from "./audit-phase.ts";

/** Claims read per store call while overlaying the audited statuses. */
const CLAIM_PAGE = 50;
/** Bounds of one `OpportunityAuditUnit`. */
const MAX_AUDITS_PER_UNIT = 50;
const MAX_PAIN_POINTS_PER_UNIT = 100;

/** Fixed wording. It never varies with model output or retrieved content (Requirement 20.9). */
export const OPPORTUNITY_AUDIT_SUMMARY =
  "Automated audit of the claims linked to this opportunity. It is not a guarantee: " +
  "the result does not prove that the opportunity will succeed, and human review remains possible.";

/** Finding codes recorded by the opportunity audit, one per violation (Requirement 20.9). */
export const OPPORTUNITY_FINDING_CODES = {
  painPointNotValidated: "pain_point_not_validated",
  marketGapOtherPainPoint: "market_gap_other_pain_point",
  competitorOtherPainPoint: "competitor_other_pain_point",
  hypothesisNotAssumption: "hypothesis_not_assumption",
  noLinkedClaims: "no_linked_claims",
  contradictedClaim: "contradicted_claim",
  contradictingEvidence: "contradicting_evidence",
  dependentSources: "dependent_sources",
} as const;

interface PainPointEvidence {
  readonly independentSourceCount: number;
  readonly sourceTypeCount: number;
  readonly hasDuplicateOrDependent: boolean;
  readonly hasContradictedClaim: boolean;
}

/** Pages through every Claim with its links. Statuses are the ones the claims phase persisted. */
async function loadClaimRows(input: AuditPhaseInput): Promise<ReadonlyMap<string, ClaimAuditRow>> {
  const rows = new Map<string, ClaimAuditRow>();
  let cursor: string | null = null;
  while (true) {
    const page: readonly ClaimAuditRow[] = await input.ports.evidence.listClaimsForAudit(
      input.context.sessionId,
      cursor,
      CLAIM_PAGE,
    );
    for (const row of page) rows.set(row.claimId, row);
    const last = page[page.length - 1];
    if (page.length < CLAIM_PAGE || last === undefined) break;
    cursor = last.dedupeKey;
  }
  return rows;
}

/** The persisted audit status wins over the snapshot copy. */
function statusOf(claim: SnapshotClaim, rows: ReadonlyMap<string, ClaimAuditRow>): AuditStatus {
  return rows.get(claim.claimId)?.auditStatus ?? claim.auditStatus;
}

/** Independence, Source_Type spread, and contradictions of a Pain_Point's supporting evidence. */
function summarizePainPoint(
  painPoint: SnapshotPainPoint,
  rows: ReadonlyMap<string, ClaimAuditRow>,
): PainPointEvidence {
  const bySource = new Map<string, SourceEvidenceInput>();
  const types = new Set<string>();
  for (const claim of painPoint.claims) {
    for (const link of rows.get(claim.claimId)?.links ?? []) {
      if (link.stance !== "supports") continue;
      const existing = bySource.get(link.source.sourceId);
      bySource.set(link.source.sourceId, {
        sourceId: link.source.sourceId,
        contentHash: link.source.contentHash ?? "",
        canonicalUrl: link.source.canonicalUrl,
        content: link.source.extractedContent,
        excerpts: [...(existing?.excerpts ?? []), link.excerpt],
      });
      types.add(link.source.sourceType);
    }
  }
  const groups = dependentGroups([...bySource.values()]);
  return {
    independentSourceCount: groups.length,
    sourceTypeCount: types.size,
    hasDuplicateOrDependent: groups.length < bySource.size,
    hasContradictedClaim: painPoint.claims.some(
      (claim) => statusOf(claim, rows) === "contradicted",
    ),
  };
}

const ASSUMPTION_TYPES: readonly ClaimType[] = ["hypothesis", "estimate"];

/** Consistency checks of one Opportunity. Each violation yields its own finding code. */
function checkOpportunity(
  opportunity: SnapshotOpportunity,
  snapshot: FindingsSnapshot,
  painPoint: SnapshotPainPoint | undefined,
  evidence: PainPointEvidence | undefined,
  rows: ReadonlyMap<string, ClaimAuditRow>,
): string[] {
  const codes = new Set<string>();
  const add = (code: string): void => void codes.add(code);

  if (painPoint === undefined || painPoint.validationStatus !== "validated") {
    add(OPPORTUNITY_FINDING_CODES.painPointNotValidated);
  }
  const gaps = new Map(snapshot.marketGaps.map((gap) => [gap.marketGapId, gap]));
  if (
    opportunity.marketGapIds.some((id) => gaps.get(id)?.painPointId !== opportunity.painPointId)
  ) {
    add(OPPORTUNITY_FINDING_CODES.marketGapOtherPainPoint);
  }
  const competitors = new Map(
    snapshot.competitors.map((competitor) => [competitor.competitorId, competitor]),
  );
  if (
    opportunity.competitorIds.some(
      (id) =>
        !competitors
          .get(id)
          ?.painPointLinks.some((link) => link.painPointId === opportunity.painPointId),
    )
  ) {
    add(OPPORTUNITY_FINDING_CODES.competitorOtherPainPoint);
  }
  // A hypothesis or an estimate is an assumption and never reaches `verified` (Requirement 15.8).
  if (
    opportunity.claims.some(
      (claim) => ASSUMPTION_TYPES.includes(claim.claimType) && statusOf(claim, rows) === "verified",
    )
  ) {
    add(OPPORTUNITY_FINDING_CODES.hypothesisNotAssumption);
  }
  if (opportunity.claims.length === 0) add(OPPORTUNITY_FINDING_CODES.noLinkedClaims);
  if (opportunity.claims.some((claim) => statusOf(claim, rows) === "contradicted")) {
    add(OPPORTUNITY_FINDING_CODES.contradictedClaim);
  }
  if (
    opportunity.claims.some((claim) =>
      rows.get(claim.claimId)?.links.some((link) => link.stance === "contradicts"),
    )
  ) {
    add(OPPORTUNITY_FINDING_CODES.contradictingEvidence);
  }
  if (evidence?.hasDuplicateOrDependent === true) add(OPPORTUNITY_FINDING_CODES.dependentSources);
  return [...codes];
}

/**
 * Opportunities phase (Requirements 19.2, 19.3, 20.8, 20.9, 20.12 to 20.14; design DD11).
 * Makes no model call: every status, level, and finding code is computed by the Domain_Layer
 * from persisted rows. The audits and the recomputed Pain_Point levels are persisted with
 * `persistOpportunityAudit`, which updates an existing audit, so a repeated execution leaves
 * one audit per Opportunity. The commercial score rule of Requirement 18.11 is enforced when
 * the scores are persisted (task 10.3). The snapshot carries no score, so it is not re-read here.
 */
export const runOpportunityAuditPhase: AuditPhase = async (
  input: AuditPhaseInput,
): Promise<AuditPhaseResult> => {
  const { context, ports, runtime } = input;
  const { sessionId, attempt } = context;
  const snapshot = await ports.findings.loadFindings(sessionId);
  const rows = await loadClaimRows(input);

  const painPoints = new Map(snapshot.painPoints.map((entry) => [entry.painPointId, entry]));
  const evidenceOf = new Map(
    snapshot.painPoints.map((entry) => [entry.painPointId, summarizePainPoint(entry, rows)]),
  );
  const levelOf = new Map<string, ConfidenceLevel>(
    [...evidenceOf].map(([id, evidence]) => [
      id,
      painPointConfidence({
        independentSourceCount: evidence.independentSourceCount,
        sourceTypeCount: evidence.sourceTypeCount,
        hasContradictedClaim: evidence.hasContradictedClaim,
      }),
    ]),
  );

  const audits: OpportunityAuditUnit["audits"][number][] = snapshot.opportunities.map(
    (opportunity) => {
      const auditStatus = deriveOpportunityStatus(
        opportunity.claims.map((claim) => ({
          claimType: claim.claimType,
          status: statusOf(claim, rows),
        })),
      );
      return {
        opportunityId: opportunity.opportunityId,
        auditStatus,
        confidenceLevel: auditConfidence(
          levelOf.get(opportunity.painPointId) ?? "low",
          auditStatus,
        ),
        findingCodes: checkOpportunity(
          opportunity,
          snapshot,
          painPoints.get(opportunity.painPointId),
          evidenceOf.get(opportunity.painPointId),
          rows,
        ),
        summary: OPPORTUNITY_AUDIT_SUMMARY,
      };
    },
  );
  const levels = [...levelOf].map(([painPointId, confidenceLevel]) => ({
    painPointId,
    confidenceLevel,
  }));

  let checkpoint = input.checkpoint;
  const units = Math.max(
    Math.ceil(audits.length / MAX_AUDITS_PER_UNIT),
    Math.ceil(levels.length / MAX_PAIN_POINTS_PER_UNIT),
  );
  for (let index = 0; index < units; index += 1) {
    checkpoint = advanceCheckpoint(checkpoint, attempt, {
      used: runtime.used(),
      cursor: { lastClaimKey: checkpoint.cursor.lastClaimKey, phase: "opportunities" },
    });
    await context.services.concurrencyLimiter.run(() =>
      ports.findings.persistOpportunityAudit(
        sessionId,
        {
          audits: audits.slice(index * MAX_AUDITS_PER_UNIT, (index + 1) * MAX_AUDITS_PER_UNIT),
          painPointConfidence: levels.slice(
            index * MAX_PAIN_POINTS_PER_UNIT,
            (index + 1) * MAX_PAIN_POINTS_PER_UNIT,
          ),
        },
        checkpoint,
      ),
    );
  }
  return { status: "done", checkpoint };
};
