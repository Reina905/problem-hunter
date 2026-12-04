"use client";

import {
  SPECIFICATION_SECTION_KEYS,
  type ProductSpecification,
  type SpecificationItem,
  type SpecificationSectionKey,
} from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { SourceLink } from "../../components/source-link/SourceLink";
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

export const SECTION_HEADINGS: Readonly<Record<SpecificationSectionKey, string>> = {
  product_overview: "Product Overview",
  problem_statement: "Problem Statement",
  target_users: "Target Users",
  value_proposition: "Value Proposition",
  user_personas: "User Personas",
  functional_requirements: "Functional Requirements",
  core_features: "Core Features",
  user_stories: "User Stories",
  acceptance_criteria: "Acceptance Criteria",
  main_workflows: "Main Workflows",
  non_functional_requirements: "Non-functional Requirements",
  technical_considerations: "Technical Considerations",
  evidence_and_assumptions: "Evidence and Assumptions",
};

export const HYPOTHESIS_LABEL = "Assumption to validate";
export const TEMPLATE_LABEL = "Generic scaffolding, not derived from research";
export const EMPTY_SECTION_TEXT = "The research holds no data for this section";
export const NOT_COMPLETE_REASON =
  "Downloads are available once the research has completed. This research is not finished.";

export interface SpecificationPageProps {
  readonly sessionId: string;
  readonly opportunityId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

function evidenceHref(sessionId: string, filter: "claimId" | "painPointId", id: string): string {
  return `/research/${sessionId}/evidence?${filter}=${id}`;
}

function References({
  sessionId,
  item,
  specification,
}: {
  readonly sessionId: string;
  readonly item: SpecificationItem;
  readonly specification: ProductSpecification;
}) {
  const { painPointId, claimIds, sourceIds } = item.references;
  const claims = new Map(specification.claims.map((claim) => [claim.claimId, claim]));
  const sources = new Map(specification.sources.map((source) => [source.sourceId, source]));
  const linkedSources = sourceIds.flatMap((id) => {
    const source = sources.get(id);
    return source === undefined ? [] : [source];
  });
  return (
    <div className="specification-references">
      <p>
        <a href={evidenceHref(sessionId, "painPointId", painPointId)}>
          Evidence for the pain point
        </a>
      </p>
      {claimIds.length > 0 || linkedSources.length > 0 ? (
        <details>
          <summary>{referenceSummary(claimIds.length, linkedSources.length)}</summary>
          {claimIds.length > 0 ? (
            <ul aria-label="Referenced claims">
              {claimIds.map((id, index) => {
                const claim = claims.get(id);
                return (
                  <li key={id}>
                    <a href={evidenceHref(sessionId, "claimId", id)}>
                      Evidence for claim {index + 1}
                    </a>
                    {claim !== undefined ? <StatusBadge status={claim.auditStatus} /> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {linkedSources.length > 0 ? (
            <ul aria-label="Referenced sources">
              {linkedSources.map((source) => (
                <li key={source.sourceId}>
                  <SourceLink
                    url={source.url}
                    sourceType={source.sourceType}
                    title={source.title}
                  />
                  {source.claimAuditStatuses.map((status) => (
                    <StatusBadge key={status} status={status} />
                  ))}
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}

function referenceSummary(claimCount: number, sourceCount: number): string {
  const parts = [
    claimCount > 0 ? `${claimCount} ${claimCount === 1 ? "claim" : "claims"}` : null,
    sourceCount > 0 ? `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}` : null,
  ].filter((part): part is string => part !== null);
  return `Evidence references: ${parts.join(", ")}`;
}

function Item({
  sessionId,
  item,
  specification,
}: {
  readonly sessionId: string;
  readonly item: SpecificationItem;
  readonly specification: ProductSpecification;
}) {
  return (
    <li className="specification-item" data-kind={item.kind} data-origin={item.origin}>
      <p dir="auto">{item.text}</p>
      <p>
        <KindMarker kind={item.kind} />
        {item.kind === "hypothesis" ? (
          <span className="specification-label"> {HYPOTHESIS_LABEL}</span>
        ) : null}
        {item.origin === "template" ? (
          <span className="specification-label"> {TEMPLATE_LABEL}</span>
        ) : null}
      </p>
      <References sessionId={sessionId} item={item} specification={specification} />
    </li>
  );
}

function SpecificationBody({
  sessionId,
  specification,
  actions,
}: {
  readonly sessionId: string;
  readonly specification: ProductSpecification;
  readonly actions: React.ReactNode;
}) {
  return (
    <>
      <p className="specification-status">
        Opportunity audit status: <StatusBadge status={specification.opportunityAuditStatus} />
      </p>
      {actions}
      {SPECIFICATION_SECTION_KEYS.map((key) => {
        const section = specification.sections.find((candidate) => candidate.key === key);
        const items = section?.items ?? [];
        const headingId = `specification-${key}`;
        return (
          <section key={key} aria-labelledby={headingId}>
            <h2 id={headingId}>{SECTION_HEADINGS[key]}</h2>
            {items.length === 0 ? (
              <p>{EMPTY_SECTION_TEXT}</p>
            ) : (
              <ul>
                {items.map((item, index) => (
                  <Item
                    key={`${key}-${index}`}
                    sessionId={sessionId}
                    item={item}
                    specification={specification}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

function DisabledActions() {
  return (
    <div className="specification-actions">
      <button type="button" disabled aria-describedby="specification-disabled-reason">
        Download opportunity file
      </button>
      <button type="button" disabled aria-describedby="specification-disabled-reason">
        Create with Kiro
      </button>
      <p id="specification-disabled-reason">{NOT_COMPLETE_REASON}</p>
    </div>
  );
}

function SpecificationContent({
  sessionId,
  opportunityId,
  api,
  hints,
}: {
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly api: ApiClient;
  readonly hints: HintStore;
}) {
  const { signedIn } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getSpecification(sessionId, opportunityId, identity, signal),
        hints,
        signedIn,
      ),
    { key: `${sessionId}:${opportunityId}` },
  );

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading the product specification" />;
  }
  if (state.status === "error") {
    if (state.error.kind === "not_complete") {
      return (
        <>
          <ViewState
            state="unavailable"
            title="The specification is not ready"
            explanation={state.error.message}
            next={{ label: "Follow the research progress", href: `/research/${sessionId}` }}
          />
          <DisabledActions />
        </>
      );
    }
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  const identity = pickIdentity(sessionId, hints, signedIn);
  return (
    <SpecificationBody
      sessionId={sessionId}
      specification={state.data.specification}
      actions={
        <div className="specification-actions">
          <DownloadOpportunityFile
            api={api}
            sessionId={sessionId}
            opportunityId={opportunityId}
            identity={identity}
            label="Download opportunity file"
          />
          <CreateWithKiro
            api={api}
            sessionId={sessionId}
            opportunityId={opportunityId}
            identity={identity}
          />
        </div>
      }
    />
  );
}

/** Product Specification of one opportunity, read as JSON from `generate-specification`. */
export function SpecificationPage({
  sessionId,
  opportunityId,
  api,
  hints,
}: SpecificationPageProps) {
  const services = useAppServices({ api, hints });
  return (
    <ResearchPageShell
      className="specification-page"
      eyebrow="Ready for Kiro"
      title="Product specification"
      subtitle="Requirements built from the research, each linked to the claims and sources behind it."
      back={{
        href: `/research/${sessionId}/opportunities/${opportunityId}`,
        label: "Back to the opportunity",
      }}
    >
      <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
        <SpecificationContent
          sessionId={sessionId}
          opportunityId={opportunityId}
          api={services.api}
          hints={services.hints}
        />
      </SessionGate>
    </ResearchPageShell>
  );
}
