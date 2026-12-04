import type {
  ObservedFrequency,
  PainPointSummary,
  ValidationStatus,
} from "@problem-hunter/contracts";

export type SourceSort = "none" | "most" | "least";

export const VALIDATION_LABELS: Readonly<Record<ValidationStatus, string>> = Object.freeze({
  candidate: "Candidate",
  validated: "Validated",
  weak: "Weak",
});

/** Observation wording; never a count of potential customers or a market size (Requirement 15.2). */
export const FREQUENCY_LABELS: Readonly<Record<ObservedFrequency, string>> = Object.freeze({
  isolated: "Isolated in the collected sources",
  recurring: "Recurring in the collected sources",
  widespread: "Widespread in the collected sources",
});

export const INTENSITY_LEVEL_LABELS = { low: "Low", medium: "Medium", high: "High" } as const;

/**
 * The list shows only validated pain points: at least two independent sources describe them.
 * Weak ones are listed apart (`weakOnly`) and candidate ones stay hidden.
 */
export function confirmedOnly(items: readonly PainPointSummary[]): readonly PainPointSummary[] {
  return items.filter((item) => item.validationStatus === "validated");
}

/** Weak pain points (one independent source), best supported first, stable. */
export function weakOnly(items: readonly PainPointSummary[]): readonly PainPointSummary[] {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.validationStatus === "weak")
    .sort(
      (a, b) => b.item.independentSourceCount - a.item.independentSourceCount || a.index - b.index,
    )
    .map(({ item }) => item);
}
export function parseSourceSort(value: string): SourceSort {
  return value === "most" || value === "least" ? value : "none";
}

/** Stable sort by independent source count; "none" keeps the server order. */
export function sortBySources(
  items: readonly PainPointSummary[],
  sort: SourceSort,
): readonly PainPointSummary[] {
  if (sort === "none") return items;
  const sign = sort === "most" ? -1 : 1;
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        sign * (a.item.independentSourceCount - b.item.independentSourceCount) || a.index - b.index,
    )
    .map(({ item }) => item);
}

export function painPointHref(sessionId: string, painPointId: string): string {
  return `/research/${sessionId}/pain-points/${painPointId}`;
}

export function claimEvidenceHref(sessionId: string, claimId: string): string {
  return `/research/${sessionId}/evidence?claimId=${claimId}`;
}
