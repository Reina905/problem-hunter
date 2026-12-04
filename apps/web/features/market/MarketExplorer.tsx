"use client";

import Link from "next/link";
import type { MarketAnalysisView, MarketGapView, SourceRef } from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { ResearchPageShell } from "../../components/shell/ResearchPageShell";
import { SourceLink } from "../../components/source-link/SourceLink";
import { ViewState } from "../../components/view-state/ViewState";
import { useApiResource } from "../../hooks/use-api-resource";
import { useAppServices } from "../../hooks/use-app-services";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { isUuid } from "../../lib/ids";
import { useAuth } from "../auth/AuthProvider";
import { SessionGate } from "../research-session/SessionGate";
import { requestWithSessionIdentity } from "../research-session/session-identity";
import { CompetitorCard } from "./CompetitorCard";
import {
  NO_MARKET_CONTEXT_TEXT,
  indicatorValueText,
  indicatorYearText,
  isMarketEmpty,
} from "./market-model";

type CompetitorAnalysisView = MarketAnalysisView["analyses"][number];
type MarketContextView = NonNullable<MarketAnalysisView["marketContext"]>;

export interface MarketExplorerProps {
  readonly sessionId: string;
  /** Test seams. The defaults use the browser modules. */
  readonly api?: ApiClient;
  readonly hints?: HintStore;
}

function SourceItems({ sources }: { readonly sources: readonly SourceRef[] }) {
  if (sources.length === 0) return null;
  return (
    <ul aria-label="Sources">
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

function Gap({ gap }: { readonly gap: MarketGapView }) {
  return (
    <li className="market-gap">
      <h4 dir="auto">{gap.title}</h4>
      <p>
        <KindMarker kind="interpretation" />
      </p>
      <p dir="auto">{gap.description}</p>
      {gap.claims.length > 0 ? (
        <ul aria-label={`Claims for ${gap.title}`}>
          {gap.claims.map((claim) => (
            <li key={claim.claimId}>
              <span dir="auto">{claim.statement}</span> <StatusBadge status={claim.auditStatus} />
            </li>
          ))}
        </ul>
      ) : null}
      <SourceItems sources={gap.sources} />
    </li>
  );
}

function Analysis({
  analysis,
  sessionId,
}: {
  readonly analysis: CompetitorAnalysisView;
  readonly sessionId: string;
}) {
  return (
    <section className="market-analysis" aria-label="Competitive analysis of a pain point">
      <h2>
        <Link href={`/research/${sessionId}/pain-points/${analysis.painPointId}`}>
          Pain point analysis
        </Link>
      </h2>
      <p dir="auto">{analysis.summary ?? "No competitive analysis summary was produced."}</p>
      <h3>Competitors</h3>
      {analysis.competitors.length === 0 ? (
        <p>No competitors were documented for this pain point.</p>
      ) : (
        analysis.competitors.map((competitor) => (
          <CompetitorCard key={competitor.competitorId} competitor={competitor} />
        ))
      )}
      <h3>Market gaps</h3>
      {analysis.marketGaps.length === 0 ? (
        <p>No market gaps were identified for this pain point.</p>
      ) : (
        <ul>
          {analysis.marketGaps.map((gap) => (
            <Gap key={gap.marketGapId} gap={gap} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Context({ context }: { readonly context: MarketContextView | null }) {
  return (
    <section className="market-context" aria-label="Economic context">
      <h2>Economic context</h2>
      {context === null ? (
        <p>{NO_MARKET_CONTEXT_TEXT}.</p>
      ) : (
        <>
          {context.indicators.length === 0 ? <p>No indicators were collected.</p> : null}
          <ul>
            {context.indicators.map((indicator) => (
              <li
                key={`${indicator.source.sourceId}-${indicator.indicatorCode}-${indicator.countryCode}-${indicator.year ?? "none"}`}
              >
                <dl>
                  <dt>Indicator</dt>
                  <dd>{indicator.indicatorCode}</dd>
                  <dt>Country</dt>
                  <dd>{indicator.countryCode}</dd>
                  <dt>Year</dt>
                  <dd>{indicatorYearText(indicator.year)}</dd>
                  <dt>Value</dt>
                  <dd data-unavailable={indicator.value === null ? "true" : undefined}>
                    {indicatorValueText(indicator.value)}
                  </dd>
                </dl>
                <SourceItems sources={[indicator.source]} />
              </li>
            ))}
          </ul>
          {context.claims.length > 0 ? (
            <ul aria-label="Economic context claims">
              {context.claims.map((claim) => (
                <li key={claim.claimId}>
                  <span dir="auto">{claim.statement}</span>{" "}
                  <StatusBadge status={claim.auditStatus} />
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

function MarketContent({
  sessionId,
  api,
  hints,
}: {
  readonly sessionId: string;
  readonly api: ApiClient;
  readonly hints: HintStore;
}) {
  const { signedIn } = useAuth();
  const { state, retry } = useApiResource(
    (signal) =>
      requestWithSessionIdentity(
        sessionId,
        (identity) => api.getResults("market-analysis", { sessionId }, identity, signal),
        hints,
        signedIn,
      ),
    { key: sessionId, isEmpty: (envelope) => isMarketEmpty(envelope.data) },
  );

  if (state.status === "loading") {
    return <ViewState state="loading" label="Loading market intelligence" variant="cards" />;
  }
  if (state.status === "error") {
    return <ViewState state="error" error={state.error} onRetry={retry} />;
  }
  if (state.status === "empty") {
    return (
      <ViewState
        state="empty"
        title="No market intelligence yet"
        explanation="This research did not collect competitors, market gaps, or economic context."
        next={{ label: "Back to the research", href: `/research/${sessionId}` }}
      />
    );
  }
  const { data } = state.data;
  return (
    <>
      {data.analyses.map((analysis) => (
        <Analysis key={analysis.painPointId} analysis={analysis} sessionId={sessionId} />
      ))}
      <Context context={data.marketContext} />
    </>
  );
}

const MARKET_SUBTITLE =
  "The products that already address each problem, where they fall short, and the economic context.";

export function MarketExplorer({ sessionId, api, hints }: MarketExplorerProps) {
  const services = useAppServices({ api, hints });
  if (!isUuid(sessionId)) {
    return (
      <ResearchPageShell
        className="market-explorer"
        eyebrow="Market Hunter"
        title="Market intelligence"
        subtitle={MARKET_SUBTITLE}
      >
        <ViewState
          state="unavailable"
          title="Research not found"
          explanation="We could not find that, or you do not have access to it."
          next={{ label: "Discover a problem", href: "/discover" }}
        />
      </ResearchPageShell>
    );
  }
  return (
    <ResearchPageShell
      className="market-explorer"
      eyebrow="Market Hunter"
      title="Market intelligence"
      subtitle={MARKET_SUBTITLE}
      back={{ href: `/research/${sessionId}`, label: "Back to the research" }}
    >
      <SessionGate sessionId={sessionId} api={services.api} hints={services.hints}>
        <MarketContent sessionId={sessionId} api={services.api} hints={services.hints} />
      </SessionGate>
    </ResearchPageShell>
  );
}
