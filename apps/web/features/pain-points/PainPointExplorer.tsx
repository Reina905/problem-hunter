"use client";
import Link from "next/link";
import { useState } from "react";
import type { PainPointSummary } from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";
import { PageHeading } from "../../components/shell/PageHeading";
import { SOURCE_TYPE_LABELS } from "../../components/source-link/SourceLink";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { isUuid } from "../../lib/ids";
import { useAuth } from "../auth/AuthProvider";
import { SessionGate } from "../research-session/SessionGate";
import { requestWithSessionIdentity } from "../research-session/session-identity";
import {
  INSUFFICIENT_EVIDENCE_EXPLANATION,
  INSUFFICIENT_EVIDENCE_TITLE,
  independentSourcesText,
  painPointSourcesHref,
} from "../results/results-model";
import "../results/results.css";
import {
  FREQUENCY_LABELS,
  INTENSITY_LEVEL_LABELS,
  VALIDATION_LABELS,
  confirmedOnly,
  painPointHref,
  parseSourceSort,
  sortBySources,
  type SourceSort,
} from "./pain-point-model";

export interface PainPointExplorerProps {
  readonly sessionId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

/** Shared by the list and the detail view. */
export function PainPointFacts({ painPoint }: { readonly painPoint: PainPointSummary }) {
  const { confidence } = painPoint;
  return (
    <dl>
      <dt>Category</dt>
      <dd dir="auto">{painPoint.category}</dd>
      <dt>Observed frequency</dt>
      <dd>{FREQUENCY_LABELS[painPoint.observedFrequency]}</dd>
      <dt>Independent sources</dt>
      <dd>{painPoint.independentSourceCount}</dd>
      <dt>Estimated intensity</dt>
      <dd>
        {painPoint.estimatedIntensity === null ? (
          "Not estimated"
        ) : (
          <>
            {INTENSITY_LEVEL_LABELS[painPoint.estimatedIntensity.level]}{" "}
            <KindMarker kind="estimate" />
          </>
        )}
      </dd>
      <dt>Confidence</dt>
      <dd>
        {INTENSITY_LEVEL_LABELS[confidence.level]} ({confidence.independentSourceCount} independent{" "}
        {confidence.independentSourceCount === 1 ? "source" : "sources"},{" "}
        {confidence.sourceTypeCount} source {confidence.sourceTypeCount === 1 ? "type" : "types"})
      </dd>
      <dt>Validation status</dt>
      <dd>{VALIDATION_LABELS[painPoint.validationStatus]}</dd>
      <dt>Source types</dt>
      <dd>{painPoint.sourceTypes.map((type) => SOURCE_TYPE_LABELS[type]).join(", ") || "None"}</dd>
    </dl>
  );
}

function List({ sessionId, api, hints }: Required<PainPointExplorerProps>) {
  const { signedIn } = useAuth();
  const [sort, setSort] = useState<SourceSort>("none");
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getResults("pain-points", { sessionId }, identity, signal),
        hints,
        signedIn,
      ),
    {
      key: sessionId,
      isEmpty: (envelope) => confirmedOnly(envelope.data.painPoints).length === 0,
    },
  );
  if (state.status === "loading") return <ViewState state="loading" label="Loading pain points" />;
  if (state.status === "error")
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  if (state.status === "empty") {
    return (
      <div className="results-dashboard">
        <ViewState
          state="empty"
          title={INSUFFICIENT_EVIDENCE_TITLE}
          explanation={INSUFFICIENT_EVIDENCE_EXPLANATION}
          next={{ label: "Back to the research", href: `/research/${sessionId}` }}
        />
      </div>
    );
  }
  const confirmed = confirmedOnly(state.data.data.painPoints);
  const visible = sortBySources(confirmed, sort);
  return (
    <div className="results-dashboard pain-point-list-view">
      <div className="pain-point-toolbar">
        <p role="status">
          {confirmed.length} confirmed {confirmed.length === 1 ? "pain point" : "pain points"}
        </p>
        <label>
          Sort by independent sources{" "}
          <select value={sort} onChange={(event) => setSort(parseSourceSort(event.target.value))}>
            <option value="none">Original order</option>
            <option value="most">Most sources first</option>
            <option value="least">Fewest sources first</option>
          </select>
        </label>
      </div>
      <ul className="pain-point-list">
        {visible.map((painPoint) => (
          <li key={painPoint.painPointId}>
            <article className="results-pain-point" aria-label={painPoint.title}>
              <h2 dir="auto">
                <Link href={painPointHref(sessionId, painPoint.painPointId)}>
                  {painPoint.title}
                </Link>
              </h2>
              <p className="results-pain-point-description" dir="auto">
                {painPoint.description}
              </p>
              <p className="results-pain-point-sources">
                <Link href={painPointSourcesHref(sessionId, painPoint.painPointId)}>
                  {independentSourcesText(painPoint.independentSourceCount)}
                  <span className="visually-hidden">: {painPoint.title}</span>
                </Link>
              </p>
            </article>
          </li>
        ))}
      </ul>
      <p>
        <Link href={`/research/${sessionId}`}>Back to the research</Link>
      </p>
    </div>
  );
}

/** Pain_Point_Explorer list (Requirement 15.1 to 15.3). */
export function PainPointExplorer({ sessionId, api, hints }: PainPointExplorerProps) {
  const services = useAppServices({ api, hints });
  return (
    <div className="page-shell pain-point-explorer">
      <section className="page-hero" data-surface="dark">
        <span className="page-eyebrow">Confirmed problems</span>
        <PageHeading>Pain points</PageHeading>
        <p>Each problem here is described by at least two independent sources.</p>
      </section>
      <div className="page-card page-card-wide">
        {isUuid(sessionId) ? (
          <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
            <List sessionId={sessionId} api={services.api} hints={services.hints} />
          </SessionGate>
        ) : (
          <ViewState
            state="unavailable"
            title="Research not found"
            explanation="We could not find that, or you do not have access to it."
            next={{ label: "Discover a problem", href: "/discover" }}
          />
        )}
      </div>
    </div>
  );
}
