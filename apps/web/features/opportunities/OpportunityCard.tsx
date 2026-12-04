import Link from "next/link";
import type { OpportunityCard as OpportunityCardData } from "@problem-hunter/contracts";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { SOURCE_TYPE_LABELS } from "../../components/source-link/SourceLink";
import { opportunityEvidenceHref, opportunityHref, PRELIMINARY_MARKER } from "./opportunity-model";
import "./opportunity-card.css";

export interface OpportunityCardProps {
  readonly sessionId: string;
  readonly card: OpportunityCardData;
  readonly preliminary: boolean;
}

/** Summary of one Opportunity (Requirement 17.2, 17.3, 17.6). All text renders escaped. */
export function OpportunityCard({ sessionId, card, preliminary }: OpportunityCardProps) {
  const { sourceCount, sourceTypes } = card.sourceIndicator;
  const types = sourceTypes.map((type) => SOURCE_TYPE_LABELS[type]).join(", ");
  const indicator = `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}${types === "" ? "" : ` (${types})`}`;
  return (
    <article className="opportunity-card" aria-label={card.name}>
      <p className="opportunity-card-pain">
        Addresses: <span dir="auto">{card.painPointTitle}</span>
      </p>
      <h4 dir="auto">{card.name}</h4>
      <p dir="auto">{card.shortDescription}</p>
      <p>
        <StatusBadge status={card.auditStatus} />
        {preliminary ? <span className="preliminary-marker"> {PRELIMINARY_MARKER}</span> : null}
      </p>
      <p>
        <Link
          href={opportunityEvidenceHref(sessionId, card.opportunityId)}
          aria-label={`Sources for ${card.name}: ${indicator}`}
        >
          {indicator}
        </Link>
      </p>
      <p>
        <Link href={opportunityHref(sessionId, card.opportunityId)}>
          See more<span className="visually-hidden">: {card.name}</span>
        </Link>
      </p>
    </article>
  );
}
