import { VALIDATION_STATUSES } from "@problem-hunter/contracts";
import type {
  ObservedFrequency,
  PainPointSummary,
  ValidationStatus,
} from "@problem-hunter/contracts";

export type ValidationFilter = ValidationStatus | "all";
export type FrequencySort = "none" | "most" | "least";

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

const FREQUENCY_RANK: Readonly<Record<ObservedFrequency, number>> = {
  isolated: 0,
  recurring: 1,
  widespread: 2,
};

export const INTENSITY_LEVEL_LABELS = { low: "Low", medium: "Medium", high: "High" } as const;

export function parseValidationFilter(value: string): ValidationFilter {
  return (VALIDATION_STATUSES as readonly string[]).includes(value)
    ? (value as ValidationStatus)
    : "all";
}

export function parseFrequencySort(value: string): FrequencySort {
  return value === "most" || value === "least" ? value : "none";
}

export function filterByValidation(
  items: readonly PainPointSummary[],
  filter: ValidationFilter,
): readonly PainPointSummary[] {
  return filter === "all" ? items : items.filter((item) => item.validationStatus === filter);
}

/** Stable sort by observed frequency; "none" keeps the server order. */
export function sortByFrequency(
  items: readonly PainPointSummary[],
  sort: FrequencySort,
): readonly PainPointSummary[] {
  if (sort === "none") return items;
  const sign = sort === "most" ? -1 : 1;
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        sign *
          (FREQUENCY_RANK[a.item.observedFrequency] - FREQUENCY_RANK[b.item.observedFrequency]) ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

export function painPointHref(sessionId: string, painPointId: string): string {
  return `/research/${sessionId}/pain-points/${painPointId}`;
}

export function claimEvidenceHref(sessionId: string, claimId: string): string {
  return `/research/${sessionId}/evidence?claimId=${claimId}`;
}
