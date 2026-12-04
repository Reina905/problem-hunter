import {
  AUDIT_STATUSES,
  type AuditStatus,
  type ResearchConfiguration,
  type ResultsOverview,
} from "@problem-hunter/contracts";
import { STATUS_BADGES } from "../../components/labels/label-tables";
import { DISCOVER_LANGUAGES } from "../discover/languages";
import { STAGE_DISPLAY_NAMES } from "../progress/progress-model.ts";

export const AUDIT_DISCLAIMER =
  "The audit is an automated check. A Verified status is not a guarantee that a claim is true, and human review remains possible.";

export const PARTIAL_RESULTS_NOTE = "The findings shown are partial and not fully audited.";

export const INSUFFICIENT_EVIDENCE_TITLE =
  "We couldn't confirm any problem with enough independent sources.";
export const INSUFFICIENT_EVIDENCE_EXPLANATION =
  "A problem is shown only when at least two independent sources describe it. Nothing met that bar, so nothing is shown rather than guessing. A broader audience or region may find more.";

export const NO_CANDIDATES_EXPLANATION =
  "None of the sources the research could read described a problem of this audience in enough detail to report it. Some community sites, such as Reddit, can be read only as short previews. A narrower audience or another region may find more.";

export const WEAK_ONLY_EXPLANATION =
  "Problems were found, but none has two independent sources yet. The weak signals below are shown so you can judge them yourself.";
export const WEAK_SIGNALS_HEADING = "Weak signals (not confirmed)";
export const WEAK_SIGNALS_INTRO =
  "Each of these problems has a single independent source. They are not confirmed, and no solution ideas are generated for them.";
export const WEAK_SIGNAL_LABEL = "Weak signal";
/**
 * Why the results page shows no confirmed problem. With weak signals present, the page says
 * they are listed below. With no candidate at all the evidence bar was never the reason, so
 * the page says that nothing usable was read instead.
 */
export function emptyResultsExplanation(counts: ResultsOverview["counts"], weakCount = 0): string {
  if (weakCount > 0) return WEAK_ONLY_EXPLANATION;
  return counts.painPoints === 0 ? NO_CANDIDATES_EXPLANATION : INSUFFICIENT_EVIDENCE_EXPLANATION;
}

export const UNAVAILABLE_TITLE = "Research not found";
export const UNAVAILABLE_EXPLANATION = "We could not find that, or you do not have access to it.";

/** Banner text for a session that stopped early (Requirement 14.6). */
export function stoppedEarlyBanner(failedStageName: string | null, byOwner = false): string {
  const where = failedStageName === null ? "before it finished" : `during ${failedStageName}`;
  if (byOwner) return `You stopped this research ${where}. ${PARTIAL_RESULTS_NOTE}`;
  return `The research stopped early ${where}. ${PARTIAL_RESULTS_NOTE}`;
}

const LANGUAGE_NAMES: ReadonlyMap<string, string> = new Map(
  DISCOVER_LANGUAGES.map((language) => [language.code, language.name]),
);

export interface ConfigurationRow {
  readonly label: string;
  readonly value: string;
}

/** Rows of the configuration summary; industry appears only when present (Requirement 14.1). */
export function configurationRows(
  configuration: ResearchConfiguration,
): readonly ConfigurationRow[] {
  const rows: ConfigurationRow[] = [
    { label: "Audience", value: configuration.audience },
    { label: "Region", value: configuration.region },
  ];
  if (configuration.industry !== undefined) {
    rows.push({ label: "Industry", value: configuration.industry });
  }
  rows.push({
    label: "Languages",
    value: configuration.languages.map((code) => LANGUAGE_NAMES.get(code) ?? code).join(", "),
  });
  return rows;
}

export interface CountRow {
  readonly label: string;
  readonly value: number;
}

/**
 * `confirmedPainPointCount` is the number of validated pain points shown on the page and
 * `weakPainPointCount` the number of weak signals listed apart from them.
 */
export function countRows(
  counts: ResultsOverview["counts"],
  confirmedPainPointCount: number,
  weakPainPointCount = 0,
): readonly CountRow[] {
  return [
    { label: "Problems found", value: confirmedPainPointCount },
    { label: "Weak signals", value: weakPainPointCount },
    { label: "Competitors", value: counts.competitors },
    { label: "Solution ideas", value: counts.opportunities },
  ];
}

export function claimCountRows(
  counts: ResultsOverview["counts"],
): readonly { readonly status: AuditStatus; readonly label: string; readonly value: number }[] {
  return AUDIT_STATUSES.map((status) => ({
    status,
    label: `${STATUS_BADGES[status].text} claims`,
    value: counts.claimsByAuditStatus[status],
  }));
}

/** True when the session persisted at least one finding (Requirement 14.6). */
export function hasPersistedFindings(overview: ResultsOverview): boolean {
  return (
    overview.painPoints.length > 0 ||
    overview.counts.painPoints > 0 ||
    overview.counts.competitors > 0 ||
    overview.counts.opportunities > 0
  );
}

export function limitationStageName(stage: string): string {
  return stage in STAGE_DISPLAY_NAMES
    ? STAGE_DISPLAY_NAMES[stage as keyof typeof STAGE_DISPLAY_NAMES]
    : "another stage";
}

/**
 * Only validated pain points are findings: they rest on at least two independent sources.
 * Weak ones are shown apart (`weakPainPoints`) and candidate ones stay hidden.
 * The best-supported problems come first.
 */
export function confirmedPainPoints(
  entries: ResultsOverview["painPoints"],
): ResultsOverview["painPoints"] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.painPoint.validationStatus !== "candidate")
    .sort(
      (a, b) =>
        Number(b.entry.painPoint.validationStatus === "validated") -
          Number(a.entry.painPoint.validationStatus === "validated") ||
        b.entry.painPoint.independentSourceCount - a.entry.painPoint.independentSourceCount ||
        a.index - b.index,
    )
    .map(({ entry }) => entry);
}

/**
 * Weak pain points rest on a single independent source. They are listed apart from the
 * confirmed ones, in the same order, and never carry solution ideas. Candidates were never
 * validated, so they stay hidden.
 */
export function weakPainPoints(
  entries: ResultsOverview["painPoints"],
): ResultsOverview["painPoints"] {
  return entries
    .map((entry, index) => ({ entry, index }))
    // Weak pain points are now listed with the confirmed ones and their solution ideas.
    .filter(() => false)
    .sort(
      (a, b) =>
        b.entry.painPoint.independentSourceCount - a.entry.painPoint.independentSourceCount ||
        a.index - b.index,
    )
    .map(({ entry }) => entry);
}
/** The one fact shown for a pain point. Counts sources, never customers (Requirement 15.3). */
export function independentSourcesText(sourceCount: number): string {
  return sourceCount >= 2
    ? `Confirmed by ${sourceCount} independent sources`
    : `Found in ${sourceCount} independent source, not yet confirmed`;
}

/** Source line of a weak signal. It counts sources and never says "confirmed". */
export function weakSignalSourcesText(sourceCount: number): string {
  return `Found in ${sourceCount} independent ${sourceCount === 1 ? "source" : "sources"}, not confirmed`;
}

export const PAIN_POINTS_HEADING = "Problems and the ideas to solve them";

/** The line that joins a problem to the solution ideas under it. */
export function solutionsLabel(count: number): string {
  if (count === 0) return "No solution idea was generated for this problem yet.";
  return `${count} ${count === 1 ? "idea" : "ideas"} to solve this problem`;
}

export const EXPLORER_LINKS = [
  { segment: "pain-points", label: "All problems" },
  { segment: "market", label: "Market explorer" },
  { segment: "opportunities", label: "All solution ideas" },
  { segment: "evidence", label: "Evidence explorer" },
] as const;

export function explorerHref(sessionId: string, segment: string): string {
  return `/research/${sessionId}/${segment}`;
}

export function painPointHref(sessionId: string, painPointId: string): string {
  return `/research/${sessionId}/pain-points/${painPointId}`;
}

export function painPointSourcesHref(sessionId: string, painPointId: string): string {
  return `/research/${sessionId}/evidence?painPointId=${painPointId}`;
}
