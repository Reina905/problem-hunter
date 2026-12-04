import { isUuid } from "../../lib/ids.ts";

export const EVIDENCE_PAGE_SIZE = 20;

export const EVIDENCE_FILTER_KEYS = ["claimId", "painPointId", "opportunityId"] as const;
export type EvidenceFilterKey = (typeof EVIDENCE_FILTER_KEYS)[number];

export type EvidenceFilter = { readonly key: EvidenceFilterKey; readonly id: string } | null;

/** Next.js page `searchParams` shape: a repeated key arrives as an array. */
export type RawQuery = Readonly<Record<string, string | readonly string[] | undefined>>;

/**
 * Keeps a filter only when exactly one of `claimId`, `painPointId`, and
 * `opportunityId` is present and its single value is a UUID. Anything else
 * (two filters, a repeated key, a non-UUID) yields the unfiltered list, so
 * only valid parameters are ever sent (Requirement 19.5).
 */
export function parseEvidenceFilter(query: RawQuery): EvidenceFilter {
  const present = EVIDENCE_FILTER_KEYS.filter((key) => query[key] !== undefined);
  const [key, ...rest] = present;
  if (key === undefined || rest.length > 0) return null;
  const value = query[key];
  if (typeof value !== "string" || !isUuid(value)) return null;
  return { key, id: value };
}

/** The filter as `evidence` route parameters. */
export function filterParams(filter: EvidenceFilter): Partial<Record<EvidenceFilterKey, string>> {
  return filter === null ? {} : { [filter.key]: filter.id };
}

export const FILTER_DESCRIPTIONS: Readonly<Record<EvidenceFilterKey, string>> = {
  claimId: "Showing the sources of one claim.",
  painPointId: "Showing the sources of one pain point.",
  opportunityId: "Showing the sources of one opportunity.",
};
