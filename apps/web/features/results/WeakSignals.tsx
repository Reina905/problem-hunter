import Link from "next/link";
import type { PainPointSummary } from "@problem-hunter/contracts";
import {
  WEAK_SIGNALS_HEADING,
  WEAK_SIGNALS_INTRO,
  WEAK_SIGNAL_LABEL,
  weakSignalSourcesText,
  painPointHref,
  painPointSourcesHref,
} from "./results-model.ts";
import "./results.css";
export interface WeakSignalsProps {
  readonly sessionId: string;
  readonly painPoints: readonly PainPointSummary[];
}
/**
 * Pain points with a single independent source. Listed apart from the confirmed problems,
 * labeled as not confirmed, and without solution ideas. Renders nothing when there are none.
 */
export function WeakSignals({ sessionId, painPoints }: WeakSignalsProps) {
  if (painPoints.length === 0) return null;
  return (
    <section className="results-weak-signals" aria-label={WEAK_SIGNALS_HEADING}>
      <h2>{WEAK_SIGNALS_HEADING}</h2>
      <p className="results-pain-points-intro">{WEAK_SIGNALS_INTRO}</p>
      <ul className="results-weak-list">
        {painPoints.map((painPoint) => (
          <li key={painPoint.painPointId}>
            <article className="results-pain-point" aria-label={painPoint.title}>
              <p className="results-weak-badge">{WEAK_SIGNAL_LABEL}</p>
              <h3 dir="auto">
                <Link href={painPointHref(sessionId, painPoint.painPointId)}>
                  {painPoint.title}
                </Link>
              </h3>
              <p className="results-pain-point-description" dir="auto">
                {painPoint.description}
              </p>
              <p className="results-pain-point-sources">
                <Link href={painPointSourcesHref(sessionId, painPoint.painPointId)}>
                  {weakSignalSourcesText(painPoint.independentSourceCount)}
                  <span className="visually-hidden">: {painPoint.title}</span>
                </Link>
              </p>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
