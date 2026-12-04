"use client";
import type { AuditView, EvidenceView } from "@problem-hunter/contracts";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { KindMarker } from "../../components/labels/KindMarker";
import { SourceLink } from "../../components/source-link/SourceLink";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { useAuth } from "../auth/AuthProvider";
import { requestWithSessionIdentity } from "../research-session/session-identity";

export const NOT_AUDITED_MESSAGE = "This opportunity has not been audited";
export const AUDIT_DESCRIPTION =
  "The audit is an automated check. It does not guarantee that a claim is true, and human review remains possible.";

const FINDING_SENTENCES: Readonly<Record<string, string>> = {
  pain_point_not_validated: "The problem this opportunity addresses is not validated.",
  market_gap_other_pain_point: "A linked market gap belongs to a different problem.",
  competitor_other_pain_point: "A linked competitor belongs to a different problem.",
  hypothesis_not_assumption: "A hypothesis is not presented as an assumption to validate.",
  no_linked_claims: "No claim is linked to this opportunity.",
  contradicted_claim: "At least one linked claim is contradicted.",
  contradicting_evidence: "Some evidence contradicts a linked claim.",
  dependent_sources: "Some sources are duplicates of each other or depend on each other.",
};
const UNKNOWN_FINDING = "The audit recorded a finding that this page has no sentence for.";
const LEVEL_TEXT = { low: "Low", medium: "Medium", high: "High" } as const;

export interface AuditSectionProps {
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly api: Pick<ApiClient, "getResults">;
  readonly hints: HintStore;
}

function ContradictingEvidence({ item }: { readonly item: EvidenceView }) {
  return (
    <li>
      <p>{item.excerpt}</p>
      <SourceLink
        url={item.source.url}
        sourceType={item.source.sourceType}
        title={item.source.title}
        publishedAt={item.source.publishedAt}
        collectedAt={item.source.collectedAt}
        accessibility={item.source.accessibility}
      />
    </li>
  );
}

function AuditBody({ audit }: { readonly audit: AuditView }) {
  return (
    <>
      <p>
        <StatusBadge status={audit.auditStatus} /> Confidence: {LEVEL_TEXT[audit.confidenceLevel]}
      </p>
      <p>{AUDIT_DESCRIPTION}</p>
      <p>{audit.summary}</p>
      <h3>Findings</h3>
      {audit.findingCodes.length === 0 ? (
        <p>The audit recorded no findings.</p>
      ) : (
        <ul>
          {audit.findingCodes.map((code) => (
            <li key={code}>{FINDING_SENTENCES[code] ?? UNKNOWN_FINDING}</li>
          ))}
        </ul>
      )}
      <h3>Claims</h3>
      {audit.claims.length === 0 ? (
        <p>No claims were audited.</p>
      ) : (
        <ul>
          {audit.claims.map((claim) => (
            <li key={claim.claimId}>
              Claim <span className="id-text">{claim.claimId}</span>{" "}
              <StatusBadge status={claim.auditStatus} />
            </li>
          ))}
        </ul>
      )}
      <h3>Duplicate sources</h3>
      {audit.duplicateSources.length === 0 ? (
        <p>None found.</p>
      ) : (
        <ul>
          {audit.duplicateSources.map((pair) => (
            <li key={pair.sourceId}>
              Source {pair.sourceId} duplicates source {pair.duplicateOfSourceId}
            </li>
          ))}
        </ul>
      )}
      <h3>Dependent source groups</h3>
      {audit.dependentSourceGroups.length === 0 ? (
        <p>None found.</p>
      ) : (
        <ul>
          {audit.dependentSourceGroups.map((group, index) => (
            <li key={index}>Sources that depend on each other: {group.sourceIds.join(", ")}</li>
          ))}
        </ul>
      )}
      <h3>Contradicting evidence</h3>
      {audit.contradictingEvidence.length === 0 ? (
        <p>None found.</p>
      ) : (
        <ul>
          {audit.contradictingEvidence.map((item) => (
            <ContradictingEvidence key={item.evidenceId} item={item} />
          ))}
        </ul>
      )}
      <h3>Audit sources</h3>
      {audit.sources.length === 0 ? (
        <p>No source recorded</p>
      ) : (
        <ul>
          {audit.sources.map((source) => (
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
      )}
    </>
  );
}

/** Reads `opportunity-audit` only and composes nothing from another route (DD13, Requirement 19.6). */
export function AuditSection({ sessionId, opportunityId, api, hints }: AuditSectionProps) {
  const { signedIn } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) =>
          api.getResults("opportunity-audit", { sessionId, opportunityId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: `${sessionId}:${opportunityId}:audit` },
  );
  let body;
  if (state.status === "loading") {
    body = <ViewState state="loading" label="Loading the audit" variant="rows" count={4} />;
  } else if (state.status === "error") {
    // The detail view already succeeded, so a 404 here means "not audited yet" (Requirement 19.8).
    body =
      state.error.kind === "not_found" ? (
        <p>{NOT_AUDITED_MESSAGE}</p>
      ) : (
        <ViewState state="error" error={state.error} onRetry={retry} />
      );
  } else {
    body = <AuditBody audit={state.data.data} />;
  }
  return (
    <section id="audit" aria-labelledby="audit-heading" className="audit-section">
      <h2 id="audit-heading">
        Audit <KindMarker kind="interpretation" />
      </h2>
      {body}
    </section>
  );
}
