"use client";

import { useEffect, useRef } from "react";
import {
  RESEARCH_STAGE_NAMES,
  type ProgressView,
  type ResultsOverview,
} from "@problem-hunter/contracts";
import {
  AssemblyLine,
  type AssemblyLineModule,
  type ModuleState,
} from "../../components/assembly-line/AssemblyLine";
import { Icon } from "../../components/icons/Icon";
import { LiveRegion } from "../../components/live-region/LiveRegion";
import { ViewState } from "../../components/view-state/ViewState";
import type { ApiClient, ApiResult, ResultsEnvelope } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { requestWithSessionIdentity } from "../research-session/session-identity.ts";
import { PreliminaryFindings } from "./PreliminaryFindings";
import {
  AGENT_DISPLAY_NAMES,
  FINDINGS_REMAIN_MESSAGE,
  PENDING_MESSAGE,
  STAGE_DISPLAY_NAMES,
  STAGE_STATE_PRESENTATION,
  failureMessage,
  isActiveStatus,
  isTerminalStatus,
  showsPreliminaryFindings,
} from "./progress-model.ts";
import type { ResearchProgress } from "./use-research-progress.ts";

export type ResultsResponse = ApiResult<ResultsEnvelope<ResultsOverview>>;

export interface ProgressExperienceProps {
  readonly sessionId: string;
  /** The state of `useResearchProgress`, held by the session view. */
  readonly progress: ResearchProgress;
  readonly api: Pick<ApiClient, "getResults">;
  readonly hints: HintStore;
  readonly signedIn: boolean;
  /**
   * Receives the one `research-results` response requested when the status
   * changes from active to terminal (Requirement 13.12).
   */
  readonly onResults?: (response: ResultsResponse) => void;
}

const MODULE_STATE: Record<ProgressView["stages"][number]["state"], ModuleState> = {
  pending: "idle",
  running: "active",
  completed: "done",
  failed: "failed",
};

function orderedStages(progress: ProgressView): ProgressView["stages"] {
  return RESEARCH_STAGE_NAMES.map(
    (stage) =>
      progress.stages.find((entry) => entry.stage === stage) ?? {
        stage,
        state: "pending" as const,
      },
  );
}

function StageList({ stages }: { readonly stages: ProgressView["stages"] }) {
  return (
    <ol className="progress-stages" aria-label="Research stages">
      {stages.map((entry) => {
        const presentation = STAGE_STATE_PRESENTATION[entry.state];
        return (
          <li
            key={entry.stage}
            data-state={entry.state}
            {...(entry.state === "running" ? { "aria-current": "step" as const } : {})}
          >
            <Icon id={presentation.icon} />
            <span className="progress-stage-name">{STAGE_DISPLAY_NAMES[entry.stage]}</span>
            <span className="progress-stage-state">{presentation.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Eight-stage progress view (Requirement 13). Realtime and polling deliver the
 * same values, so nothing here depends on the delivery mechanism (12.9). Without
 * animation the same information is shown: motion lives in the assembly line CSS.
 */
export function ProgressExperience({
  sessionId,
  progress: state,
  api,
  hints,
  signedIn,
  onResults,
}: ProgressExperienceProps) {
  const { view, pollState, announcement, retry } = state;
  const status = view?.progress.status ?? null;

  // One `research-results` request on the change from an active to a terminal status.
  const previousStatus = useRef(status);
  const latest = useRef({ api, hints, signedIn, onResults });
  useEffect(() => {
    latest.current = { api, hints, signedIn, onResults };
  });
  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = status;
    if (previous === null || status === null) return;
    if (!isActiveStatus(previous) || !isTerminalStatus(status)) return;
    const { api: client, hints: store, signedIn: isSignedIn, onResults: handOver } = latest.current;
    void requestWithSessionIdentity(
      sessionId,
      (identity) => client.getResults("research-results", { sessionId }, identity),
      store,
      isSignedIn,
    ).then((response) => handOver?.(response));
  }, [status, sessionId]);

  if (pollState?.phase === "unavailable") {
    const expired = pollState.lastError?.anonymousAccessExpired === true;
    return (
      <ViewState
        state="unavailable"
        title="This research is not available"
        explanation={
          expired
            ? "This research has expired, or it is not available in this browser."
            : "This research is not available. It may have expired, or it may not belong to this browser or account."
        }
        next={{ label: "Start a new research", href: "/discover" }}
      />
    );
  }

  const connectionNotice =
    pollState?.connectionNotice === true ? (
      <section role="alert" className="progress-connection-notice">
        <p>We are having trouble reaching the service. We keep trying in the background.</p>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </section>
    ) : null;

  if (view === null) {
    if (pollState?.phase === "error" && pollState.lastError !== null) {
      return <ViewState state="error" error={pollState.lastError} onRetry={retry} />;
    }
    return (
      <>
        <ViewState state="loading" label="Loading research progress" />
        {connectionNotice}
      </>
    );
  }

  const progress = view.progress;
  const stages = orderedStages(progress);
  const modules: AssemblyLineModule[] = stages.map((entry) => ({
    key: entry.stage,
    label: STAGE_DISPLAY_NAMES[entry.stage],
    glyph: "stage",
    state: MODULE_STATE[entry.state],
  }));
  const active = isActiveStatus(progress.status);

  return (
    <section className="progress-experience" aria-label="Research progress">
      <LiveRegion message={announcement} />
      {pollState?.phase === "error" && pollState.lastError !== null ? (
        <ViewState state="error" error={pollState.lastError} onRetry={retry} />
      ) : null}
      {connectionNotice}
      <AssemblyLine modules={modules} variant="progress" decorative />
      <StageList stages={stages} />

      {progress.status === "pending" ? <p className="progress-pending">{PENDING_MESSAGE}</p> : null}

      {active && progress.currentStageIndex !== null ? (
        <p className="progress-position">Stage {progress.currentStageIndex} of 8</p>
      ) : null}
      {progress.activeAgentType !== null ? (
        <p className="progress-agent">
          Agent at work: {AGENT_DISPLAY_NAMES[progress.activeAgentType]}
        </p>
      ) : null}
      <dl className="progress-sources">
        <div>
          <dt>Sources found</dt>
          <dd>{progress.sourcesFound}</dd>
        </div>
        <div>
          <dt>Sources reused from cache</dt>
          <dd>{progress.sourcesReusedFromCache}</dd>
        </div>
      </dl>

      {progress.status === "failed" ? (
        <section className="progress-failure" aria-label="Research stopped">
          <p>{failureMessage(progress.failureCode ?? view.session.failureCode)}</p>
          <p>{FINDINGS_REMAIN_MESSAGE}</p>
          <p>
            <a href={`/research/${sessionId}`}>View the findings gathered so far</a>
          </p>
        </section>
      ) : null}
      {progress.status === "completed" ? (
        <p className="progress-completed">Research completed.</p>
      ) : null}

      {showsPreliminaryFindings(progress) && progress.currentStageIndex !== null ? (
        <PreliminaryFindings
          sessionId={sessionId}
          currentStageIndex={progress.currentStageIndex}
          api={api}
          hints={hints}
          signedIn={signedIn}
        />
      ) : null}
    </section>
  );
}
