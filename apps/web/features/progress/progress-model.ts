import type { ProgressView, SessionStatus } from "@problem-hunter/contracts";

export const STAGE_LABELS: Readonly<Record<SessionStatus, string>> = {
  pending: "Waiting to start",
  audience_research: "Audience research",
  pain_discovery: "Pain discovery",
  pain_validation: "Pain validation",
  market_research: "Market research",
  market_gap_analysis: "Market gap analysis",
  opportunity_generation: "Opportunity generation",
  opportunity_evaluation: "Opportunity evaluation",
  evidence_audit: "Evidence audit",
  completed: "Research completed",
  failed: "Research failed",
};

export function isTerminalStatus(status: SessionStatus): boolean {
  return status === "completed" || status === "failed";
}

/** Text for the polite live region when the status changes (Requirement 11.9). */
export function statusAnnouncement(progress: ProgressView): string {
  const label = STAGE_LABELS[progress.status];
  if (progress.currentStageIndex !== null && !isTerminalStatus(progress.status)) {
    return `Stage ${progress.currentStageIndex} of 8: ${label}`;
  }
  return label;
}

/** Returns the announcement for a change of status, or null when the status is unchanged. */
export function announcementForChange(
  previous: SessionStatus | null,
  progress: ProgressView,
): string | null {
  if (previous === null || previous === progress.status) return null;
  return statusAnnouncement(progress);
}

// ---------------------------------------------------------------------------
// Progress_Experience view model (Requirement 13)
// ---------------------------------------------------------------------------

type StageName = ProgressView["stages"][number]["stage"];
type StageState = ProgressView["stages"][number]["state"];
type ActiveAgent = NonNullable<ProgressView["activeAgentType"]>;
export type FailureCodeName = NonNullable<ProgressView["failureCode"]>;

/** Stage names in execution order (Requirement 13.1). */
export const STAGE_DISPLAY_NAMES: Readonly<Record<StageName, string>> = {
  audience_research: "Audience Research",
  pain_discovery: "Pain Discovery",
  pain_validation: "Pain Validation",
  market_research: "Market Research",
  market_gap_analysis: "Market Gap Analysis",
  opportunity_generation: "Opportunity Generation",
  opportunity_evaluation: "Opportunity Evaluation",
  evidence_audit: "Evidence Audit",
};

export const AGENT_DISPLAY_NAMES: Readonly<Record<ActiveAgent, string>> = {
  pain_hunter: "Pain Hunter",
  market_hunter: "Market Hunter",
  opportunity_architect: "Opportunity Architect",
  evidence_auditor: "Evidence Auditor",
};

/** State text and a distinct icon shape per state (Requirement 13.2). */
export const STAGE_STATE_PRESENTATION: Readonly<
  Record<
    StageState,
    {
      readonly text: string;
      readonly icon: "ring" | "ring-partial" | "check-filled" | "cross-square";
    }
  >
> = {
  pending: { text: "Pending", icon: "ring" },
  running: { text: "Running", icon: "ring-partial" },
  completed: { text: "Completed", icon: "check-filled" },
  failed: { text: "Failed", icon: "cross-square" },
};

export const PENDING_MESSAGE = "Your research is waiting to start. It will begin in a moment.";

/** Fixed message per failure code (Requirement 13.6). No server text is shown. */
export const FAILURE_MESSAGES: Readonly<Record<FailureCodeName, string>> = {
  provider_error: "A research service we depend on could not be reached, so the research stopped.",
  invalid_output: "An analysis step returned a result we could not use, so the research stopped.",
  timeout: "A research step took too long, so the research stopped.",
  limit_exceeded: "A usage limit was reached, so the research stopped.",
  internal_error: "Something went wrong on our side, so the research stopped.",
  cancelled: "You stopped this research.",
};

export const FAILURE_FALLBACK_MESSAGE = "The research stopped before it finished.";
export const FINDINGS_REMAIN_MESSAGE = "Findings gathered before the failure remain available.";

export function failureMessage(code: FailureCodeName | undefined): string {
  return code === undefined ? FAILURE_FALLBACK_MESSAGE : FAILURE_MESSAGES[code];
}

export const PRELIMINARY_HEADING = "Preliminary findings, research in progress";
/** The preliminary panel starts at this stage index (Requirement 13.8). */
export const PRELIMINARY_FROM_STAGE = 3;

export function showsPreliminaryFindings(progress: ProgressView): boolean {
  return (
    !isTerminalStatus(progress.status) &&
    progress.currentStageIndex !== null &&
    progress.currentStageIndex >= PRELIMINARY_FROM_STAGE
  );
}

export function isActiveStatus(status: SessionStatus): boolean {
  return !isTerminalStatus(status);
}

/** Name of the stage whose state is `failed`, or null. */
export function failedStageName(progress: ProgressView): string | null {
  const failed = progress.stages.find((entry) => entry.state === "failed");
  return failed === undefined ? null : STAGE_DISPLAY_NAMES[failed.stage];
}

/**
 * Remaining time of an anonymous session as text, from the server value
 * `anonymousExpiresAt` (Requirement 23.9).
 */
export function remainingTimeText(expiresAt: string, nowMs: number): string {
  const remainingMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "less than a minute";
  const minutes = Math.floor(remainingMs / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} days`;
}
