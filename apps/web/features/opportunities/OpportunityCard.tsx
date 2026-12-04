import Link from "next/link";
import type { OpportunityCard as OpportunityCardData } from "@problem-hunter/contracts";
import { Icon } from "../../components/icons/Icon";
import { StatusBadge } from "../../components/labels/StatusBadge";
import { SOURCE_TYPE_LABELS } from "../../components/source-link/SourceLink";
import { opportunityEvidenceHref, opportunityHref, PRELIMINARY_MARKER } from "./opportunity-model";
import "./opportunity-card.css";

export interface OpportunityCardProps {
  readonly sessionId: string;
  readonly card: OpportunityCardData;
  readonly preliminary: boolean;
  /**
   * Set when the card sits under its own pain point: the card then reads as "Solution idea N"
   * instead of repeating the pain point title.
   */
  readonly solutionNumber?: number;
}

/** Summary of one Opportunity (Requirement 17.2, 17.3, 17.6). All text renders escaped. */
export function OpportunityCard({
  sessionId,
  card,
  preliminary,
  solutionNumber,
}: OpportunityCardProps) {
  const { sourceCount, sourceTypes } = card.sourceIndicator;
  const types = sourceTypes.map((type) => SOURCE_TYPE_LABELS[type]).join(", ");
  const indicator = `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}${types === "" ? "" : ` (${types})`}`;
  return (
    <article className="opportunity-card" aria-label={card.name}>
      {solutionNumber === undefined ? (
        <p className="opportunity-card-pain">
          Solves: <span dir="auto">{card.painPointTitle}</span>
        </p>
      ) : (
        <p className="opportunity-card-tag">
          <Icon id="stage-opportunity" size={14} /> Solution idea {solutionNumber}
        </p>
      )}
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
