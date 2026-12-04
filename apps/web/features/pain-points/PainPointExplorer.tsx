"use client";
import Link from "next/link";
import { useState } from "react";
import { VALIDATION_STATUSES } from "@problem-hunter/contracts";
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
  FREQUENCY_LABELS,
  INTENSITY_LEVEL_LABELS,
  VALIDATION_LABELS,
  filterByValidation,
  painPointHref,
  parseFrequencySort,
  parseValidationFilter,
  sortByFrequency,
  type FrequencySort,
  type ValidationFilter,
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
  const [filter, setFilter] = useState<ValidationFilter>("all");
  const [sort, setSort] = useState<FrequencySort>("none");
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getResults("pain-points", { sessionId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: sessionId, isEmpty: (envelope) => envelope.data.painPoints.length === 0 },
  );
  if (state.status === "loading") return <ViewState state="loading" label="Loading pain points" />;
  if (state.status === "error")
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title="No pain points yet"
        explanation="This research did not find a problem that the evidence supports."
        next={{ label: "Back to the research", href: `/research/${sessionId}` }}
      />
    );
  }
  const all = state.data.data.painPoints;
  const visible = sortByFrequency(filterByValidation(all, filter), sort);
  return (
    <>
      <p>
        <label>
          Validation status{" "}
          <select
            value={filter}
            onChange={(event) => setFilter(parseValidationFilter(event.target.value))}
          >
            <option value="all">All statuses</option>
            {VALIDATION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {VALIDATION_LABELS[status]}
              </option>
            ))}
          </select>
        </label>{" "}
        <label>
          Sort by observed frequency{" "}
          <select
            value={sort}
            onChange={(event) => setSort(parseFrequencySort(event.target.value))}
          >
            <option value="none">Original order</option>
            <option value="most">Most frequent first</option>
            <option value="least">Least frequent first</option>
          </select>
        </label>
      </p>
      <p role="status">
        Showing {visible.length} of {all.length} pain points
      </p>
      {visible.length === 0 ? (
        <p>No pain point has this validation status.</p>
      ) : (
        <ul className="pain-point-list">
          {visible.map((painPoint) => (
            <li key={painPoint.painPointId}>
              <article aria-label={painPoint.title}>
                <h2 dir="auto">
                  <Link href={painPointHref(sessionId, painPoint.painPointId)}>
                    {painPoint.title}
                  </Link>
                </h2>
                <p dir="auto">{painPoint.description}</p>
                <PainPointFacts painPoint={painPoint} />
              </article>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Pain_Point_Explorer list (Requirement 15.1 to 15.3). */
export function PainPointExplorer({ sessionId, api, hints }: PainPointExplorerProps) {
  const services = useAppServices({ api, hints });
  return (
    <div className="pain-point-explorer">
      <PageHeading>Pain points</PageHeading>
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
  );
}
