/**
 * Score rules for Opportunity_Scores (Requirements 18.9, 18.10, 18.11, 18.13).
 *
 * HEURISTICS, NOT MEASUREMENTS. The numeric constants below (base values 20/55/85,
 * the step of 3, the cap of 6 sources, and the coverage values 90/55/15) are fixed
 * design choices of the Domain_Layer. They are labeled AI estimates in every
 * response and must never be presented as measured quantities.
 *
 * Every dimension is an integer from 0 to 100 or null. `competition` is the only
 * dimension where a higher value is less favorable (Decision D8).
 */
import type { Coverage, ObservedFrequency, ScoreDimension } from "@problem-hunter/contracts";

export type ScoreDirection = "higher_is_better" | "higher_is_worse";

/** Direction of each Score_Dimension (Requirement 18.9). */
export const SCORE_DIRECTION: Readonly<Record<ScoreDimension, ScoreDirection>> = {
  frequency: "higher_is_better",
  pain_intensity: "higher_is_better",
  existing_spending: "higher_is_better",
  willingness_to_pay: "higher_is_better",
  market_size: "higher_is_better",
  competition: "higher_is_worse",
  accessibility: "higher_is_better",
  feasibility: "higher_is_better",
};

const FREQUENCY_BASE: Readonly<Record<ObservedFrequency, number>> = {
  isolated: 20,
  recurring: 55,
  widespread: 85,
};

/** Smallest Independent_Source_Count that produces each Observed_Frequency (Requirement 13.2). */
const FREQUENCY_EXPECTED_COUNT: Readonly<Record<ObservedFrequency, number>> = {
  isolated: 1,
  recurring: 2,
  widespread: 4,
};

const INDEPENDENT_COUNT_CAP = 6;
const INDEPENDENT_COUNT_STEP = 3;

const COVERAGE_PRESSURE: Readonly<Record<Coverage, number>> = {
  full: 90,
  partial: 55,
  none: 15,
};

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * `frequency` from the Observed_Frequency and Independent_Source_Count only
 * (Requirement 18.10). Each independent source above or below the count that
 * defines the frequency moves the score by 3 points; the count is capped at 6.
 */
export function frequencyScore(observed: ObservedFrequency, independentCount: number): number {
  const count = Math.min(Math.max(0, Math.trunc(independentCount)), INDEPENDENT_COUNT_CAP);
  const steps = count - FREQUENCY_EXPECTED_COUNT[observed];
  return clampScore(FREQUENCY_BASE[observed] + steps * INDEPENDENT_COUNT_STEP);
}

/**
 * `competition` from the `coverage` of the linked Competitors only (Requirement 18.10).
 * The strongest Competitor sets the pressure. Null when no Competitor is linked.
 */
export function competitionScore(coverages: readonly Coverage[]): number | null {
  if (coverages.length === 0) return null;
  return Math.max(...coverages.map((coverage) => COVERAGE_PRESSURE[coverage]));
}

/**
 * `existing_spending` and `willingness_to_pay` may be non-null only when a linked
 * Claim has commercial supporting evidence (Requirement 18.11).
 */
export function commercialScoresAllowed(hasCommercialSupport: boolean): boolean {
  return hasCommercialSupport;
}
