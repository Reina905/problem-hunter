import type { ScoreView } from "@problem-hunter/contracts";
import { KindMarker } from "../../components/labels/KindMarker";

const DIMENSION_LABELS: Readonly<Record<ScoreView["dimension"], string>> = {
  frequency: "Frequency",
  pain_intensity: "Pain intensity",
  existing_spending: "Existing spending",
  willingness_to_pay: "Willingness to pay",
  market_size: "Market size",
  competition: "Competition",
  accessibility: "Accessibility",
  feasibility: "Feasibility",
};

const DIRECTION_TEXT: Readonly<Record<ScoreView["direction"], string>> = {
  higher_is_better: "Higher is better",
  higher_is_worse: "Higher is worse",
};

export interface ScoreListProps {
  readonly scores: readonly ScoreView[];
}

/** One row per dimension. There is deliberately no combined overall score (Requirement 18.2). */
export function ScoreList({ scores }: ScoreListProps) {
  return (
    <ul className="score-list">
      {scores.map((score) => (
        <li key={score.dimension} className="score-row" data-dimension={score.dimension}>
          <h3>{DIMENSION_LABELS[score.dimension]}</h3>
          <p>
            <span className="score-value">
              {score.value === null ? "Not enough evidence" : `${score.value} out of 100`}
            </span>{" "}
            <KindMarker kind="estimate" />
          </p>
          <p className="score-direction">{DIRECTION_TEXT[score.direction]}</p>
          {score.rationale !== null ? <p className="score-rationale">{score.rationale}</p> : null}
        </li>
      ))}
    </ul>
  );
}
