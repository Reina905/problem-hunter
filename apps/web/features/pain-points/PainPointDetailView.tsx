"use client";
import Link from "next/link";
import type { EvidenceView, PainPointDetail } from "@problem-hunter/contracts";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { KindMarker } from "../../components/labels/KindMarker";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { SourceLink } from "../../components/source-link/SourceLink";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { isUuid } from "../../lib/ids";
import { useAuth } from "../auth/AuthProvider";
import { CompetitorCard } from "../market/CompetitorCard";
import { OpportunityCard } from "../opportunities/OpportunityCard";
import { SessionGate } from "../research-session/SessionGate";
import { requestWithSessionIdentity } from "../research-session/session-identity";
import { PainPointFacts } from "./PainPointExplorer";
import { claimEvidenceHref } from "./pain-point-model";
import { independentSourcesText } from "../results/results-model";
import "../results/results.css";

export interface PainPointDetailViewProps {
  readonly sessionId: string;
  readonly painPointId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

const STANCE_TEXT = { supports: "Supports", contradicts: "Contradicts" } as const;

function EvidenceItem({ evidence }: { readonly evidence: EvidenceView }) {
  const { source } = evidence;
  return (
    <li>
      {evidence.stance !== undefined ? <strong>{STANCE_TEXT[evidence.stance]}: </strong> : null}
      <blockquote dir="auto">{evidence.excerpt}</blockquote>
      <SourceLink
        url={source.url}
        sourceType={source.sourceType}
        title={source.title}
        publishedAt={source.publishedAt}
        collectedAt={source.collectedAt}
        accessibility={source.accessibility}
      />
    </li>
  );
}

function Detail({
  sessionId,
  detail,
  sessionStatus,
}: {
  readonly sessionId: string;
  readonly detail: PainPointDetail;
  readonly sessionStatus: string;
}) {
  const preliminary = sessionStatus === "failed";
  return (
    <>
      <section className="pain-point-detail-summary" aria-label="Summary">
        <h2 dir="auto">{detail.summary.title}</h2>
        <p dir="auto">{detail.summary.description}</p>
        <p className="results-pain-point-sources">
          <Link href={`/research/${sessionId}/evidence?painPointId=${detail.summary.painPointId}`}>
            {independentSourcesText(detail.summary.independentSourceCount)}
          </Link>
        </p>
        <PainPointFacts painPoint={detail.summary} />
      </section>

      <section className="pain-point-detail-section" aria-label="Claims">
        <h3>Claims</h3>
        {detail.claims.length === 0 ? (
          <p>No claims were recorded for this pain point.</p>
        ) : (
          <ul>
            {detail.claims.map((claim) => (
              <li key={claim.claimId}>
                <span dir="auto">{claim.statement}</span> <KindMarker kind={claim.claimType} />{" "}
                <StatusBadge status={claim.auditStatus} />{" "}
                <Link
                  href={claimEvidenceHref(sessionId, claim.claimId)}
                  aria-label={`Evidence for claim: ${claim.statement}`}
                >
                  View evidence
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pain-point-detail-section" aria-label="Evidence">
        <h3>Evidence</h3>
        {detail.evidence.length === 0 ? (
          <p>No evidence records were collected for this pain point.</p>
        ) : (
          <ul>
            {detail.evidence.map((evidence) => (
              <EvidenceItem key={evidence.evidenceId} evidence={evidence} />
            ))}
          </ul>
        )}
      </section>

      <section className="pain-point-detail-section" aria-label="Competitors">
        <h3>Competitors</h3>
        {detail.competitors.length === 0 ? (
          <p>No competitors were documented for this pain point.</p>
        ) : (
          detail.competitors.map((competitor) => (
            <CompetitorCard key={competitor.competitorId} competitor={competitor} />
          ))
        )}
      </section>

      <section className="pain-point-detail-section" aria-label="Market gaps">
        <h3>Market gaps</h3>
        {detail.marketGaps.length === 0 ? (
          <p>No market gaps were identified for this pain point.</p>
        ) : (
          <ul className="pain-point-gaps">
            {detail.marketGaps.map((gap) => (
              <li key={gap.marketGapId} className="pain-point-detail-gap">
                <h4 dir="auto">{gap.title}</h4>
                <p>
                  <KindMarker kind="interpretation" />
                </p>
                <p dir="auto">{gap.description}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="pain-point-detail-section pain-point-detail-opportunities"
        aria-label="Opportunities"
      >
        <h3>Opportunities</h3>
        {detail.opportunities.length === 0 ? (
          <p>No opportunities were generated for this pain point.</p>
        ) : (
          detail.opportunities.map((card) => (
            <OpportunityCard
              key={card.opportunityId}
              sessionId={sessionId}
              card={card}
              preliminary={preliminary}
            />
          ))
        )}
      </section>
    </>
  );
}

function Content({ sessionId, painPointId, api, hints }: Required<PainPointDetailViewProps>) {
  const { signedIn } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) =>
          api.getResults("pain-point-detail", { sessionId, painPointId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: `${sessionId}/${painPointId}` },
  );
  if (state.status === "loading") return <ViewState state="loading" label="Loading pain point" />;
  if (state.status === "error")
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title="Nothing to show"
        explanation="This pain point has no details."
        next={{ label: "All pain points", href: `/research/${sessionId}/pain-points` }}
      />
    );
  }
  return (
    <Detail
      sessionId={sessionId}
      detail={state.data.data}
      sessionStatus={state.data.sessionStatus}
    />
  );
}

/** Pain_Point detail (Requirement 15.4 to 15.7). Sends nothing unless both ids are UUIDs. */
export function PainPointDetailView({
  sessionId,
  painPointId,
  api,
  hints,
}: PainPointDetailViewProps) {
  const services = useAppServices({ api, hints });
  return (
    <ResearchPageShell
      className="pain-point-detail"
      eyebrow="Pain Hunter"
      title="Pain point"
      subtitle="The problem, what supports it, who already addresses it, and the opportunities built on it."
      back={{ href: `/research/${sessionId}/pain-points`, label: "All pain points" }}
    >
      {isUuid(sessionId) && isUuid(painPointId) ? (
        <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
          <Content
            sessionId={sessionId}
            painPointId={painPointId}
            api={services.api}
            hints={services.hints}
          />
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
