"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  RESEARCH_STAGE_NAMES,
  type ProgressView,
  type ResultsOverview,
  type SessionView,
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
import { pickIdentity, requestWithSessionIdentity } from "../research-session/session-identity.ts";
import { submitResearch } from "../discover/discover-model.ts";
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
import "./progress.css";

export type ResultsResponse = ApiResult<ResultsEnvelope<ResultsOverview>>;

export interface ProgressExperienceProps {
  readonly sessionId: string;
  /** The state of `useResearchProgress`, held by the session view. */
  readonly progress: ResearchProgress;
  readonly api: Pick<ApiClient, "getResults"> &
    Partial<Pick<ApiClient, "cancelResearch" | "createResearch">>;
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

type ActiveAgent = NonNullable<ProgressView["activeAgentType"]>;

/** Same roles as the four agents on the landing page; the card gradient follows `data-agent`. */
const AGENT_ROLE: Readonly<Record<ActiveAgent, string>> = {
  pain_hunter: "Finds the problems",
  market_hunter: "Maps the market",
  opportunity_architect: "Designs the opportunity",
  evidence_auditor: "Checks every claim",
};

/** What the running stage is doing, in plain words. Fixed text, never server text. */
const STAGE_ACTIVITY: Readonly<Record<ProgressView["stages"][number]["stage"], string>> = {
  audience_research: "Learning who the audience is and where they talk",
  pain_discovery: "Reading conversations to find recurring problems",
  pain_validation: "Looking for independent sources that confirm each problem",
  market_research: "Finding the products that already address these problems",
  market_gap_analysis: "Comparing problems with what the market offers",
  opportunity_generation: "Turning confirmed problems into opportunities",
  opportunity_evaluation: "Scoring each opportunity on several dimensions",
  evidence_audit: "Checking every claim against its sources",
};

/**
 * The agent panel shown while research runs. The orb is decorative: the agent, the
 * activity, and the position are text next to it, so nothing depends on the motion.
 */
function AgentAtWork({
  agent,
  stage,
  position,
}: {
  readonly agent: ActiveAgent | null;
  readonly stage: ProgressView["stages"][number]["stage"] | null;
  readonly position: number | null;
}) {
  return (
    <section
      className="progress-agent-panel"
      aria-label="Agent at work"
      data-agent={agent ?? "none"}
    >
      <div className="agent-orb" aria-hidden="true">
        <span className="agent-orb-glow" />
        <span className="agent-orb-ring agent-orb-ring-outer" />
        <span className="agent-orb-ring agent-orb-ring-inner" />
        <span className="agent-orb-orbit agent-orb-orbit-1">
          <span className="agent-orb-particle" />
        </span>
        <span className="agent-orb-orbit agent-orb-orbit-2">
          <span className="agent-orb-particle" />
        </span>
        <span className="agent-orb-orbit agent-orb-orbit-3">
          <span className="agent-orb-particle" />
        </span>
        <span className="agent-orb-core" />
      </div>
      <div className="agent-copy">
        {agent === null ? null : <p className="agent-role">{AGENT_ROLE[agent]}</p>}
        {agent === null ? (
          <p className="progress-agent">Getting the agents ready</p>
        ) : (
          <p className="progress-agent">Agent at work: {AGENT_DISPLAY_NAMES[agent]}</p>
        )}
        {stage === null ? null : (
          <p className="agent-activity">
            {STAGE_ACTIVITY[stage]}
            <span className="agent-thinking-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </p>
        )}
        <div className="agent-scan" aria-hidden="true">
          <span />
        </div>
        {position === null ? null : <p className="progress-position">Stage {position} of 8</p>}
      </div>
    </section>
  );
}

/**
 * Stops the research after one confirmation. Findings saved before the stop stay available.
 * The click sends one request; the next status poll shows the stopped state.
 */
function StopResearch({ onStop }: { readonly onStop: () => Promise<boolean> }) {
  const [phase, setPhase] = useState<"idle" | "confirm" | "stopping" | "error">("idle");
  async function confirm(): Promise<void> {
    setPhase("stopping");
    setPhase((await onStop()) ? "stopping" : "error");
  }
  if (phase === "idle" || phase === "error") {
    return (
      <div className="progress-stop">
        <button type="button" className="progress-stop-button" onClick={() => setPhase("confirm")}>
          Stop research
        </button>
        {phase === "error" ? (
          <p role="alert">The research could not be stopped. Try again.</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="progress-stop" role="group" aria-label="Stop the research">
      <p>Stop this research? What the agents found so far stays available.</p>
      <button
        type="button"
        className="progress-stop-button"
        onClick={() => void confirm()}
        disabled={phase === "stopping"}
      >
        {phase === "stopping" ? "Stopping…" : "Yes, stop it"}
      </button>
      <button
        type="button"
        className="progress-keep-button"
        onClick={() => setPhase("idle")}
        disabled={phase === "stopping"}
      >
        Keep researching
      </button>
    </div>
  );
}

/**
 * After a stop: starts a new research with the stopped one's settings and opens it. The
 * stopped research and its findings stay where they are. Cached searches and analyses make
 * the new run faster; it does not continue the old one.
 */
function RunAgain({
  configuration,
  api,
  hints,
  signedIn,
}: {
  readonly configuration: SessionView["configuration"];
  readonly api: Pick<ApiClient, "createResearch">;
  readonly hints: HintStore;
  readonly signedIn: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function runAgain(): Promise<void> {
    if (pending) return;
    setPending(true);
    setMessage(null);
    const outcome = await submitResearch(configuration, {
      api,
      hints,
      identity: signedIn ? "user" : "anonymous",
      now: Date.now,
    });
    if (outcome.kind === "created") {
      router.push(`/research/${outcome.sessionId}`);
      return;
    }
    setPending(false);
    setMessage(outcome.message);
  }
  return (
    <>
      <button
        type="button"
        className="progress-run-again"
        onClick={() => void runAgain()}
        disabled={pending}
      >
        {pending ? "Starting…" : "Run again with the same settings"}
      </button>
      {message === null ? null : <p role="alert">{message}</p>}
    </>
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
        <ViewState state="loading" label="Loading research progress" variant="rows" count={8} />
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
      <LiveRegion message={announcement} className="visually-hidden" />
      {pollState?.phase === "error" && pollState.lastError !== null ? (
        <ViewState state="error" error={pollState.lastError} onRetry={retry} />
      ) : null}
      {connectionNotice}
      {active ? (
        <AgentAtWork
          agent={progress.activeAgentType}
          stage={stages.find((entry) => entry.state === "running")?.stage ?? null}
          position={progress.currentStageIndex}
        />
      ) : progress.activeAgentType !== null ? (
        <p className="progress-agent">
          Agent at work: {AGENT_DISPLAY_NAMES[progress.activeAgentType]}
        </p>
      ) : null}
      {active && api.cancelResearch !== undefined ? (
        <StopResearch
          onStop={async () => {
            const cancel = api.cancelResearch;
            if (cancel === undefined) return false;
            const result = await cancel(sessionId, pickIdentity(sessionId, hints, signedIn));
            // The page stays on the findings; the owner chooses what to do next.
            if (result.ok) retry();
            return result.ok;
          }}
        />
      ) : null}
      <AssemblyLine modules={modules} variant="progress" decorative />
      <StageList stages={stages} />

      {progress.status === "pending" ? <p className="progress-pending">{PENDING_MESSAGE}</p> : null}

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
          <p>
            {(progress.failureCode ?? view.session.failureCode) === "cancelled"
              ? "Findings gathered before you stopped it remain available."
              : FINDINGS_REMAIN_MESSAGE}
          </p>
          <p>
            <a href={`/research/${sessionId}`}>View the findings gathered so far</a>
          </p>
          {(progress.failureCode ?? view.session.failureCode) === "cancelled" ? (
            <div className="progress-stopped-actions" role="group" aria-label="What next">
              {api.createResearch === undefined ? null : (
                <RunAgain
                  configuration={view.session.configuration}
                  api={{ createResearch: api.createResearch }}
                  hints={hints}
                  signedIn={signedIn}
                />
              )}
              {/* The form reads this research's settings, so the owner can adjust and restart. */}
              <a href={`/discover?from=${sessionId}`}>Back to Discover a problem</a>
            </div>
          ) : null}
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
