import { AUDIT_STATUSES } from "@problem-hunter/contracts";
import type { AuditStatus, OpportunityCard, SessionStatus } from "@problem-hunter/contracts";

export const PRELIMINARY_MARKER = "Preliminary, not fully audited";

export type AuditStatusFilter = AuditStatus | "all";

export interface PainPointGroup {
  readonly painPointId: string;
  readonly painPointTitle: string;
  readonly opportunities: readonly OpportunityCard[];
}

/** True for a session that ended in `failed`; its opportunities are preliminary (Requirement 17.5). */
export function isPreliminarySession(sessionStatus: SessionStatus): boolean {
  return sessionStatus === "failed";
}

/** Export actions are offered only when the session is not `failed` (Requirement 17.5). */
export function offersExportActions(sessionStatus: SessionStatus): boolean {
  return !isPreliminarySession(sessionStatus);
}

/** Narrows a form value to a filter; anything unknown means "all". */
export function parseAuditStatusFilter(value: string): AuditStatusFilter {
  return (AUDIT_STATUSES as readonly string[]).includes(value) ? (value as AuditStatus) : "all";
}

export function filterByAuditStatus(
  cards: readonly OpportunityCard[],
  filter: AuditStatusFilter,
): readonly OpportunityCard[] {
  return filter === "all" ? cards : cards.filter((card) => card.auditStatus === filter);
}

/** Groups cards by Pain_Point, keeping the order in which each Pain_Point first appears. */
export function groupByPainPoint(cards: readonly OpportunityCard[]): readonly PainPointGroup[] {
  const groups = new Map<string, { title: string; items: OpportunityCard[] }>();
  for (const card of cards) {
    const group = groups.get(card.painPointId);
    if (group === undefined) {
      groups.set(card.painPointId, { title: card.painPointTitle, items: [card] });
    } else {
      group.items.push(card);
    }
  }
  return [...groups].map(([painPointId, group]) => ({
    painPointId,
    painPointTitle: group.title,
    opportunities: group.items,
  }));
}

export function opportunityHref(sessionId: string, opportunityId: string): string {
  return `/research/${sessionId}/opportunities/${opportunityId}`;
}

export function opportunityEvidenceHref(sessionId: string, opportunityId: string): string {
  return `/research/${sessionId}/evidence?opportunityId=${opportunityId}`;
}
