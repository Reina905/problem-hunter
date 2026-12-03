export type ObservedFrequency = "isolated" | "recurring" | "widespread";
export type PainPointValidationStatus = "candidate" | "validated" | "weak";

/** Requirement 13 criterion 3. Never taken from an AI output. */
export function observedFrequency(independentSourceCount: number): ObservedFrequency {
  if (!Number.isInteger(independentSourceCount) || independentSourceCount < 1) {
    throw new RangeError("independentSourceCount must be an integer >= 1");
  }
  if (independentSourceCount >= 4) return "widespread";
  if (independentSourceCount >= 2) return "recurring";
  return "isolated";
}

/**
 * Requirement 13 criterion 4: `validated` from 2 independent sources, otherwise
 * `weak`. Before the validation stage has run, a Pain_Point stays `candidate`.
 */
export function validationStatus(
  independentSourceCount: number,
  validationCompleted = true,
): PainPointValidationStatus {
  if (independentSourceCount >= 2) return "validated";
  return validationCompleted ? "weak" : "candidate";
}
