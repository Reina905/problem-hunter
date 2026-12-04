"use client";
import { useState } from "react";
import { STATUS_BADGES, STATUS_ORDER } from "../../components/labels/label-tables";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import { isUuid } from "../../lib/ids";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { SessionGate } from "../research-session/SessionGate";
import { requestWithSessionIdentity } from "../research-session/session-identity";
import { OpportunityCard } from "./OpportunityCard";
import {
  filterByAuditStatus,
  groupByPainPoint,
  isPreliminarySession,
  parseAuditStatusFilter,
  PRELIMINARY_MARKER,
  type AuditStatusFilter,
} from "./opportunity-model";

export interface OpportunityExplorerProps {
  readonly sessionId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

function Explorer({ sessionId, api, hints }: Required<OpportunityExplorerProps>) {
  const { signedIn } = useAuth();
  const [filter, setFilter] = useState<AuditStatusFilter>("all");
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getResults("opportunities", { sessionId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: sessionId, isEmpty: (envelope) => envelope.data.opportunities.length === 0 },
  );

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading opportunities" variant="cards" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title="No opportunities yet"
        explanation="This research found no opportunity that the evidence supports."
        next={{ label: "Back to the research", href: `/research/${sessionId}` }}
      />
    );
  }

  const { sessionStatus, data } = state.data;
  const preliminary = isPreliminarySession(sessionStatus);
  const visible = filterByAuditStatus(data.opportunities, filter);
  const groups = groupByPainPoint(visible);
  return (
    <>
      {preliminary ? (
        <p role="note" className="preliminary-marker">
          {PRELIMINARY_MARKER}
        </p>
      ) : null}
      <div className="research-toolbar">
        <p role="status">
          Showing {visible.length} of {data.opportunities.length} opportunities
        </p>
        <label>
          Audit status{" "}
          <select
            value={filter}
            onChange={(event) => setFilter(parseAuditStatusFilter(event.target.value))}
          >
            <option value="all">All statuses</option>
            {STATUS_ORDER.map((status) => (
              <option key={status} value={status}>
                {STATUS_BADGES[status].text}
              </option>
            ))}
          </select>
        </label>
      </div>
      {groups.length === 0 ? (
        <p>No opportunity has this audit status.</p>
      ) : (
        <>
          {/* Keeps the heading hierarchy h1 > h2 > h3 > h4 unbroken (Requirement 30.1). */}
          <h2 className="visually-hidden">Opportunities by pain point</h2>
          {groups.map((group) => (
            <section key={group.painPointId} aria-labelledby={`pain-${group.painPointId}`}>
              <h3 id={`pain-${group.painPointId}`} dir="auto">
                {group.painPointTitle}
              </h3>
              {group.opportunities.map((card) => (
                <OpportunityCard
                  key={card.opportunityId}
                  sessionId={sessionId}
                  card={card}
                  preliminary={preliminary}
                />
              ))}
            </section>
          ))}
        </>
      )}
    </>
  );
}

/** Opportunity_Explorer: cards grouped by Pain_Point with an Audit_Status filter (Requirement 17). */
export function OpportunityExplorer({ sessionId, api, hints }: OpportunityExplorerProps) {
  const services = useAppServices({ api, hints });
  return (
    <ResearchPageShell
      className="opportunity-explorer"
      eyebrow="Opportunity Architect"
      title="Opportunities"
      subtitle="Business ideas built on the confirmed problems, each checked by the Evidence Auditor."
      back={{ href: `/research/${sessionId}`, label: "Back to the research" }}
    >
      {isUuid(sessionId) ? (
        <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
          <Explorer sessionId={sessionId} api={services.api} hints={services.hints} />
        </SessionGate>
      ) : (
        <ViewState
          state="error"
          error={{ kind: "not_found", message: "Not found" }}
          onRetry={() => undefined}
        />
      )}
    </ResearchPageShell>
  );
}
