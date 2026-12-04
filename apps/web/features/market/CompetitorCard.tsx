import type { CompetitorView, SourceRef } from "@problem-hunter/contracts";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { SourceLink } from "../../components/source-link/SourceLink";
import { COMPETITOR_TYPE_LABELS, COVERAGE_LABELS, pricingDisplay } from "./market-model";

function Source({ source }: { readonly source: SourceRef }) {
  return (
    <SourceLink
      url={source.url}
      sourceType={source.sourceType}
      title={source.title}
      publishedAt={source.publishedAt}
      collectedAt={source.collectedAt}
      accessibility={source.accessibility}
    />
  );
}

function TextList({ items }: { readonly items: readonly string[] }) {
  return (
    <ul>
      {items.map((item, index) => (
        <li key={`${index}-${item}`} dir="auto">
          {item}
        </li>
      ))}
    </ul>
  );
}

export function CompetitorCard({ competitor }: { readonly competitor: CompetitorView }) {
  const price = pricingDisplay(competitor);
  const priceSource = competitor.sources[0];
  return (
    <article className="competitor-card" aria-label={competitor.name}>
      <h4 dir="auto">{competitor.name}</h4>
      <p>{COMPETITOR_TYPE_LABELS[competitor.competitorType]}</p>
      {competitor.websiteUrl !== null ? (
        <p>
          Website: <SourceLink url={competitor.websiteUrl} sourceType="web" title={null} />
        </p>
      ) : null}
      <dl>
        <dt>Pricing</dt>
        <dd data-pricing-status={price.kind}>
          <span dir="auto">{price.text}</span>
          {price.kind === "documented" && priceSource !== undefined ? (
            <>
              {" "}
              <Source source={priceSource} />
            </>
          ) : null}
        </dd>
        <dt>Business model</dt>
        <dd dir="auto">{competitor.businessModel ?? "Not documented"}</dd>
        <dt>Coverage</dt>
        <dd>
          {COVERAGE_LABELS[competitor.coverage]}
          {competitor.limitationNote !== null ? (
            <span dir="auto"> {competitor.limitationNote}</span>
          ) : null}
        </dd>
      </dl>
      {competitor.features.length > 0 ? (
        <section aria-label={`Features of ${competitor.name}`}>
          <h5>Features</h5>
          <TextList items={competitor.features} />
        </section>
      ) : null}
      {competitor.limitations.length > 0 ? (
        <section aria-label={`Limitations of ${competitor.name}`}>
          <h5>Limitations</h5>
          <TextList items={competitor.limitations} />
        </section>
      ) : null}
      {competitor.claims.length > 0 ? (
        <section aria-label={`Claims about ${competitor.name}`}>
          <h5>Claims</h5>
          <ul>
            {competitor.claims.map((claim) => (
              <li key={claim.claimId}>
                <span dir="auto">{claim.statement}</span> <StatusBadge status={claim.auditStatus} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {competitor.sources.length > 0 ? (
        <section aria-label={`Sources of ${competitor.name}`}>
          <h5>Sources</h5>
          <ul>
            {competitor.sources.map((source) => (
              <li key={source.sourceId}>
                <Source source={source} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}
