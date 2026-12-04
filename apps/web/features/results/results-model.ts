import {
  AUDIT_STATUSES,
  type AuditStatus,
  type ObservedFrequency,
  type ResearchConfiguration,
  type ResultsOverview,
  type ValidationStatus,
} from "@problem-hunter/contracts";
import { STATUS_BADGES } from "../../components/labels/label-tables";
import { DISCOVER_LANGUAGES } from "../discover/languages";
import { STAGE_DISPLAY_NAMES } from "../progress/progress-model.ts";

export const AUDIT_DISCLAIMER =
  "The audit is an automated check. A Verified status is not a guarantee that a claim is true, and human review remains possible.";

export const PARTIAL_RESULTS_NOTE = "The findings shown are partial and not fully audited.";

export const INSUFFICIENT_EVIDENCE_TITLE = "Not enough evidence";
export const INSUFFICIENT_EVIDENCE_EXPLANATION =
  "The research finished, but the evidence collected did not support any pain point. No findings are shown rather than inventing them.";

export const UNAVAILABLE_TITLE = "Research not found";
export const UNAVAILABLE_EXPLANATION = "We could not find that, or you do not have access to it.";

/** Banner text for a session that stopped early (Requirement 14.6). */
export function stoppedEarlyBanner(failedStageName: string | null): string {
  const where = failedStageName === null ? "before it finished" : `during ${failedStageName}`;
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

export function countRows(counts: ResultsOverview["counts"]): readonly CountRow[] {
  return [
    { label: "Pain points", value: counts.painPoints },
    { label: "Competitors", value: counts.competitors },
    { label: "Opportunities", value: counts.opportunities },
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

/** Frequency is worded as an observation in sources, never as customers or market size (Requirement 15.3). */
export function observedFrequencyText(frequency: ObservedFrequency, sourceCount: number): string {
  const sources = `${sourceCount} independent ${sourceCount === 1 ? "source" : "sources"}`;
  return `${frequency.charAt(0).toUpperCase()}${frequency.slice(1)}, observed in ${sources}`;
}

export const VALIDATION_STATUS_TEXT: Readonly<Record<ValidationStatus, string>> = {
  candidate: "Candidate",
  validated: "Validated",
  weak: "Weak",
};

export const EXPLORER_LINKS = [
  { segment: "pain-points", label: "Pain point explorer" },
  { segment: "market", label: "Market explorer" },
  { segment: "opportunities", label: "Opportunity explorer" },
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
