"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import type { ProgressView, ResultsOverview } from "@problem-hunter/contracts";
import { Icon } from "../../components/icons/Icon";
import { KindMarker } from "../../components/labels/KindMarker";
import { Legend } from "../../components/labels/Legend";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { OpportunityCard } from "../opportunities/OpportunityCard";
import { failedStageName, isActiveStatus } from "../progress/progress-model.ts";
import type { ResultsResponse } from "../progress/ProgressExperience";
import { requestWithSessionIdentity } from "../research-session/session-identity.ts";
import { limitationMessage } from "./limitation-messages.ts";
import {
  AUDIT_DISCLAIMER,
  EXPLORER_LINKS,
  INSUFFICIENT_EVIDENCE_TITLE,
  UNAVAILABLE_EXPLANATION,
  UNAVAILABLE_TITLE,
  claimCountRows,
  configurationRows,
  confirmedPainPoints,
  countRows,
  emptyResultsExplanation,
  explorerHref,
  hasPersistedFindings,
  independentSourcesText,
  PAIN_POINTS_HEADING,
  solutionsLabel,
  limitationStageName,
  painPointHref,
  painPointSourcesHref,
  stoppedEarlyBanner,
  weakPainPoints,
} from "./results-model.ts";
import { WeakSignals } from "./WeakSignals.tsx";
import "./results.css";

export interface ResultsDashboardProps {
  readonly sessionId: string;
  readonly api: Pick<ApiClient, "getResults">;
  readonly hints: HintStore;
  /** The Progress_View of `research-status`; names the stage that failed. */
  readonly progress: ProgressView | null;
  /**
   * The `research-results` response the Progress_Experience requested on the
   * change to a terminal status. When present the dashboard does not repeat
   * that request (Requirement 13.12). Only a retry sends a new one.
   */
  readonly initialResponse?: ResultsResponse;
}

const START_NEW_RESEARCH = { label: "Start a new research", href: "/discover" } as const;

function Configuration({ overview }: { readonly overview: ResultsOverview }) {
  return (
    <section className="results-configuration" aria-label="Research configuration">
      <h2>Research configuration</h2>
      <dl>
        {configurationRows(overview.session.configuration).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd dir="auto">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Counts({
  overview,
  confirmedCount,
  weakCount,
}: {
  readonly overview: ResultsOverview;
  readonly confirmedCount: number;
  readonly weakCount: number;
}) {
  return (
    <section className="results-counts" aria-label="Counts">
      <h2>What was found</h2>
      <dl>
        {countRows(overview.counts, confirmedCount, weakCount).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <h3>Claims by audit status</h3>
      <dl>
        {claimCountRows(overview.counts).map((row) => (
          <div key={row.status}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Audience({
  profile,
}: {
  readonly profile: NonNullable<ResultsOverview["audienceProfile"]>;
}) {
  return (
    <section className="results-audience" aria-label="Audience profile">
      <h2>Audience profile</h2>
      <p>
        <KindMarker kind="interpretation" /> <span>AI-synthesized</span>
      </p>
      {profile.builtWithoutEvidence ? (
        <p>This profile was built without supporting evidence.</p>
      ) : null}
      <p dir="auto">{profile.summary}</p>
      {profile.segments.length > 0 ? (
        <>
          <h3>Segments</h3>
          <ul>
            {profile.segments.map((segment, index) => (
              <li key={`${index}-${segment}`} dir="auto">
                {segment}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {profile.communities.length > 0 ? (
        <>
          <h3>Communities</h3>
          <ul>
            {profile.communities.map((community, index) => (
              <li key={`${index}-${community}`} dir="auto">
                {community}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function PainPoints({
  sessionId,
  entries,
  preliminary,
}: {
  readonly sessionId: string;
  readonly entries: ResultsOverview["painPoints"];
  readonly preliminary: boolean;
}) {
  return (
    <section className="results-pain-points" aria-label={PAIN_POINTS_HEADING}>
      <h2>{PAIN_POINTS_HEADING}</h2>
      <p className="results-pain-points-intro">
        Each card is a problem the research confirmed. Under it are the ideas to solve it.
      </p>
      {entries.map(({ painPoint, opportunities }) => (
        <article
          key={painPoint.painPointId}
          className="results-pain-point"
          aria-label={painPoint.title}
        >
          <p className="results-problem-tag">
            <Icon id="stage-discovery" size={14} /> Problem
          </p>
          <h3 dir="auto">
            <Link href={painPointHref(sessionId, painPoint.painPointId)}>{painPoint.title}</Link>
          </h3>
          <p className="results-pain-point-description" dir="auto">
            {painPoint.description}
          </p>
          <p className="results-pain-point-sources">
            <Link href={painPointSourcesHref(sessionId, painPoint.painPointId)}>
              {independentSourcesText(painPoint.independentSourceCount)}
              <span className="visually-hidden">: {painPoint.title}</span>
            </Link>
          </p>
          <div className="results-solutions">
            <p className="results-solutions-label">
              <Icon id="stage-opportunity" size={16} />
              {solutionsLabel(opportunities.length)}
            </p>
            {opportunities.length === 0 ? null : (
              <ul aria-label={`Ideas to solve: ${painPoint.title}`}>
                {opportunities.map((card, index) => (
                  <li key={card.opportunityId}>
                    <OpportunityCard
                      sessionId={sessionId}
                      card={card}
                      preliminary={preliminary}
                      solutionNumber={index + 1}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}

function Limitations({ limitations }: { readonly limitations: ResultsOverview["limitations"] }) {
  if (limitations.length === 0) return null;
  return (
    <section className="results-limitations" aria-label="Research limitations">
      <h2>Limitations of this research</h2>
      <ul>
        {limitations.map((limitation, index) => (
          <li key={`${limitation.code}-${limitation.stage}-${index}`}>
            {limitationMessage(limitation.code)} Stage: {limitationStageName(limitation.stage)}.
            Count: {limitation.count}.
          </li>
        ))}
      </ul>
    </section>
  );
}

function Navigation({ sessionId }: { readonly sessionId: string }) {
  return (
    <nav className="results-navigation" aria-label="Explore this research">
      <ul>
        {EXPLORER_LINKS.map((link) => (
          <li key={link.segment}>
            <Link href={explorerHref(sessionId, link.segment)}>{link.label}</Link>
          </li>
        ))}
        <li>
          <a href="#legend">Legend</a>
        </li>
      </ul>
    </nav>
  );
}

function Dashboard({
  sessionId,
  overview,
  progress,
}: {
  readonly sessionId: string;
  readonly overview: ResultsOverview;
  readonly progress: ProgressView | null;
}) {
  const failed = overview.session.status === "failed";
  const banner = failed
    ? stoppedEarlyBanner(
        progress === null ? null : failedStageName(progress),
        overview.session.failureCode === "cancelled",
      )
    : null;

  if (isActiveStatus(overview.session.status)) {
    return (
      <section className="session-gate-notice" aria-label="Research in progress">
        <h2>Research in progress</h2>
        <p>The research is still running, so there is nothing to explore here yet.</p>
      </section>
    );
  }

  if (failed && !hasPersistedFindings(overview)) {
    return (
      <ViewState
        state="unavailable"
        title="The research stopped early"
        explanation={banner ?? ""}
        next={START_NEW_RESEARCH}
      />
    );
  }

  const confirmed = confirmedPainPoints(overview.painPoints);
  const weak = weakPainPoints(overview.painPoints);
  const empty = confirmed.length === 0;
  return (
    <div className="results-dashboard">
      {banner === null ? null : (
        <section role="status" className="results-partial-banner" aria-label="Partial results">
          <p>{banner}</p>
          <p>
            <a href={START_NEW_RESEARCH.href}>{START_NEW_RESEARCH.label}</a>
          </p>
        </section>
      )}
      {/* An empty result is explained first, so the counts below are read as a consequence. */}
      {empty ? (
        <ViewState
          state="empty"
          title={INSUFFICIENT_EVIDENCE_TITLE}
          explanation={emptyResultsExplanation(overview.counts, weak.length)}
          next={START_NEW_RESEARCH}
        />
      ) : null}
      <Configuration overview={overview} />
      <Counts overview={overview} confirmedCount={confirmed.length} weakCount={weak.length} />
      {overview.audienceProfile === null ? null : <Audience profile={overview.audienceProfile} />}
      {empty ? null : <PainPoints sessionId={sessionId} entries={confirmed} preliminary={failed} />}
      <WeakSignals sessionId={sessionId} painPoints={weak.map((entry) => entry.painPoint)} />
      <Limitations limitations={overview.limitations} />
      <Navigation sessionId={sessionId} />
      <p className="results-audit-disclaimer">{AUDIT_DISCLAIMER}</p>
      <Legend />
    </div>
  );
}

/**
 * The Results_Dashboard (Requirement 14). It reads `research-results` once,
 * unless the Progress_Experience already handed over that response.
 */
export function ResultsDashboard({
  sessionId,
  api,
  hints,
  progress,
  initialResponse,
}: ResultsDashboardProps) {
  const { signedIn } = useAuth();
  const [retries, setRetries] = useState(0);
  const retry = useCallback(() => setRetries((value) => value + 1), []);
  const { state } = useApiResource(
    (signal) =>
      retries === 0 && initialResponse !== undefined
        ? Promise.resolve(initialResponse)
        : requestWithSessionIdentity(
            sessionId,
            (identity) => api.getResults("research-results", { sessionId }, identity, signal),
            hints,
            signedIn,
          ),
    { key: `${sessionId}:${retries}` },
  );

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading results" variant="cards" />;
  }
  if (state.status === "error") {
    if (state.error.kind === "not_found" || state.error.kind === "authentication") {
      return (
        <ViewState
          state="unavailable"
          title={UNAVAILABLE_TITLE}
          explanation={UNAVAILABLE_EXPLANATION}
          next={{ label: "Discover a problem", href: "/discover" }}
          home
        />
      );
    }
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  if (state.status === "empty") return null;
  return <Dashboard sessionId={sessionId} overview={state.data.data} progress={progress} />;
}
