"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import type { ClaimView, OpportunityDetail, SourceRef } from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { SourceLink } from "../../components/source-link/SourceLink";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { CreateWithKiro } from "../export/CreateWithKiro";
import { DownloadOpportunityFile } from "../export/DownloadOpportunityFile";
import { SessionGate } from "../research-session/SessionGate";
import { pickIdentity, requestWithSessionIdentity } from "../research-session/session-identity";
import { SaveAction } from "../save/SaveAction";
import { AuditSection } from "./AuditSection";
import { OpportunityPreview } from "./OpportunityPreview";
import { PersonaCard } from "./PersonaCard";
import { ScoreList } from "./ScoreList";

export const EXPORT_DISABLED_REASON =
  "Saving and exporting are available once the research has completed.";

export interface OpportunityPageProps {
  readonly sessionId: string;
  readonly opportunityId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

function Section({
  title,
  kind,
  children,
}: {
  readonly title: string;
  readonly kind?: "interpretation" | "hypothesis";
  readonly children: ReactNode;
}) {
  return (
    <section className="opportunity-field" aria-label={title}>
      <h3>
        {title} {kind !== undefined ? <KindMarker kind={kind} /> : null}
      </h3>
      {children}
    </section>
  );
}

function TextList({ items }: { readonly items: readonly string[] }) {
  if (items.length === 0) return <p>Nothing recorded.</p>;
  return (
    <ul>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

function SourceList({ sources }: { readonly sources: readonly SourceRef[] }) {
  if (sources.length === 0) return <p>No source recorded</p>;
  return (
    <ul>
      {sources.map((source) => (
        <li key={source.sourceId}>
          <SourceLink
            url={source.url}
            sourceType={source.sourceType}
            title={source.title}
            publishedAt={source.publishedAt}
            collectedAt={source.collectedAt}
            accessibility={source.accessibility}
          />
        </li>
      ))}
    </ul>
  );
}

/** Every source of the opportunity, deduplicated by `sourceId` (Requirement 18.8). */
function collectSources(detail: OpportunityDetail): readonly SourceRef[] {
  const bySource = new Map<string, SourceRef>();
  const all = [
    ...detail.evidence.map((item) => item.source),
    ...detail.competitors.flatMap((competitor) => competitor.sources),
    ...detail.marketGaps.flatMap((gap) => gap.sources),
  ];
  for (const source of all) {
    if (!bySource.has(source.sourceId)) bySource.set(source.sourceId, source);
  }
  return [...bySource.values()];
}

function ClaimItem({ claim }: { readonly claim: ClaimView }) {
  return (
    <li>
      <KindMarker kind={claim.claimType} /> <StatusBadge status={claim.auditStatus} />{" "}
      {claim.statement}
    </li>
  );
}

interface ActionsProps {
  readonly api: ApiClient;
  readonly hints: HintStore;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly completed: boolean;
}

function Actions({ api, hints, sessionId, opportunityId, completed }: ActionsProps) {
  const { signedIn } = useAuth();
  if (!completed) {
    return (
      <section className="opportunity-actions" aria-label="Actions">
        <p id="actions-disabled-reason">{EXPORT_DISABLED_REASON}</p>
        {["Save", "Create with Kiro", "Download the opportunity file"].map((label) => (
          <button key={label} type="button" disabled aria-describedby="actions-disabled-reason">
            {label}
          </button>
        ))}
        <span aria-disabled="true" aria-describedby="actions-disabled-reason">
          Product specification
        </span>
      </section>
    );
  }
  // Exports repeat nothing, so the identity that just read the page is reused (Requirement 10.10).
  const identity = pickIdentity(sessionId, hints, signedIn);
  return (
    <section className="opportunity-actions" aria-label="Actions">
      <SaveAction
        api={api}
        hints={hints}
        sessionId={sessionId}
        opportunityId={opportunityId}
        identity={identity}
      />
      <DownloadOpportunityFile
        api={api}
        sessionId={sessionId}
        opportunityId={opportunityId}
        identity={identity}
      />
      <CreateWithKiro
        api={api}
        sessionId={sessionId}
        opportunityId={opportunityId}
        identity={identity}
      />
      <Link href={`/research/${sessionId}/opportunities/${opportunityId}/specification`}>
        Product specification
      </Link>
    </section>
  );
}

function OpportunityContent({
  detail,
  completed,
  ...rest
}: {
  readonly detail: OpportunityDetail;
  readonly completed: boolean;
  readonly api: ApiClient;
  readonly hints: HintStore;
  readonly sessionId: string;
  readonly opportunityId: string;
}) {
  const { sessionId, opportunityId } = rest;
  const sources = collectSources(detail);
  return (
    <article className="opportunity-page">
      <p className="opportunity-overview">
        <StatusBadge status={detail.auditStatus} />{" "}
        <a className="research-pill" href="#audit">
          Audit view
        </a>{" "}
        <a className="research-pill" href="#legend">
          Legend
        </a>{" "}
        <Link
          className="research-pill"
          href={`/research/${sessionId}/evidence?opportunityId=${opportunityId}`}
        >
          Evidence for this opportunity
        </Link>
      </p>
      <Actions {...rest} completed={completed} />
      <Section title="Description" kind="interpretation">
        <p>{detail.description}</p>
      </Section>
      <Section title="Problem addressed">
        <p>
          <Link href={`/research/${sessionId}/pain-points/${detail.painPointId}`}>
            {detail.painPointTitle}
          </Link>
        </p>
      </Section>
      <Section title="Target customers" kind="interpretation">
        {detail.persona === null ? (
          <p>{detail.targetCustomers}</p>
        ) : (
          <PersonaCard persona={detail.persona} />
        )}
      </Section>
      <Section title="Proposed solution" kind="hypothesis">
        <p>{detail.proposedSolution}</p>
      </Section>
      <Section title="Value proposition" kind="hypothesis">
        <p>{detail.valueProposition}</p>
      </Section>
      <Section title="Main features">
        <TextList items={detail.mainFeatures} />
      </Section>
      <OpportunityPreview name={detail.name} mainFeatures={detail.mainFeatures} />
      <Section title="Differentiation" kind="hypothesis">
        <p>{detail.differentiation}</p>
      </Section>
      <Section title="Business model" kind="hypothesis">
        <p>{detail.businessModel}</p>
      </Section>
      <Section title="Monetization strategy" kind="hypothesis">
        <p>{detail.monetizationStrategy}</p>
      </Section>
      <Section title="Pricing hypotheses" kind="hypothesis">
        <p>{detail.pricingHypotheses}</p>
      </Section>
      <Section title="Go-to-market strategy" kind="hypothesis">
        <p>{detail.goToMarketStrategy}</p>
      </Section>
      <Section title="Initial release scope" kind="hypothesis">
        <p>{detail.initialReleaseScope}</p>
      </Section>
      <Section title="Preliminary feasibility" kind="hypothesis">
        <p>{detail.preliminaryFeasibility}</p>
      </Section>
      <Section title="Risks and assumptions" kind="hypothesis">
        <TextList items={detail.risksAndAssumptions} />
      </Section>
      <Section title="Success metrics" kind="hypothesis">
        <TextList items={detail.successMetrics} />
      </Section>
      <section aria-labelledby="scores-heading">
        <h2 id="scores-heading">Scores</h2>
        <p>Scores are AI estimates, not measurements. There is no overall score.</p>
        <ScoreList scores={detail.scores} />
      </section>
      <section aria-labelledby="competition-heading">
        <h2 id="competition-heading">Existing competition</h2>
        {detail.competitors.length === 0 ? (
          <p>No competitor recorded.</p>
        ) : (
          <ul>
            {detail.competitors.map((competitor) => (
              <li key={competitor.competitorId}>
                {competitor.name} ({competitor.competitorType}).{" "}
                {competitor.pricingStatus === "documented" && competitor.pricing !== null
                  ? `Pricing: ${competitor.pricing}`
                  : "Price not available"}
              </li>
            ))}
          </ul>
        )}
        <h2>Market gaps</h2>
        {detail.marketGaps.length === 0 ? (
          <p>No market gap recorded.</p>
        ) : (
          <ul>
            {detail.marketGaps.map((gap) => (
              <li key={gap.marketGapId}>
                <KindMarker kind="interpretation" /> {gap.title}: {gap.description}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="claims-heading">
        <h2 id="claims-heading">Claims</h2>
        {detail.claims.length === 0 ? (
          <p>No claim recorded.</p>
        ) : (
          <ul>
            {detail.claims.map((claim) => (
              <ClaimItem key={claim.claimId} claim={claim} />
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="evidence-heading">
        <h2 id="evidence-heading">Supporting evidence</h2>
        {detail.evidence.length === 0 ? (
          <p>No evidence recorded.</p>
        ) : (
          <ul>
            {detail.evidence.map((item) => (
              <li key={item.evidenceId}>
                <KindMarker kind="fact" /> Quoted from source
                <p>{item.excerpt}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <AuditSection
        sessionId={sessionId}
        opportunityId={opportunityId}
        api={rest.api}
        hints={rest.hints}
      />
      <section id="sources" aria-labelledby="sources-heading" className="opportunity-sources">
        <h2 id="sources-heading">Sources</h2>
        <SourceList sources={sources} />
      </section>
    </article>
  );
}

function OpportunityBody({
  sessionId,
  opportunityId,
  api,
  hints,
  onName,
}: Required<OpportunityPageProps> & { readonly onName: (name: string) => void }) {
  const { signedIn } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) =>
          api.getResults("opportunity-detail", { sessionId, opportunityId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: `${sessionId}:${opportunityId}` },
  );
  const loadedName = state.status === "success" ? state.data.data.name : null;
  // The page heading sits in the header band above the card, so the name is handed up.
  useEffect(() => {
    if (loadedName !== null) onName(loadedName);
  }, [loadedName, onName]);
  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading the opportunity" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  return (
    <OpportunityContent
      detail={state.data.data}
      completed={state.data.sessionStatus === "completed"}
      api={api}
      hints={hints}
      sessionId={sessionId}
      opportunityId={opportunityId}
    />
  );
}

export function OpportunityPage(props: OpportunityPageProps) {
  const services = useAppServices({ api: props.api, hints: props.hints });
  const [name, setName] = useState<string | null>(null);
  return (
    <ResearchPageShell
      className="opportunity-detail"
      eyebrow="Opportunity"
      title={name ?? "Opportunity"}
      back={{ href: `/research/${props.sessionId}/opportunities`, label: "All opportunities" }}
    >
      <SessionGate sessionId={props.sessionId} api={services.api} hints={services.hints}>
        <OpportunityBody
          sessionId={props.sessionId}
          opportunityId={props.opportunityId}
          api={services.api}
          hints={services.hints}
          onName={setName}
        />
      </SessionGate>
    </ResearchPageShell>
  );
}
