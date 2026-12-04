export interface ExportPeriod {
  readonly start: Date;
  readonly end: Date;
  readonly secondsRemaining: number;
}

/**
 * The epoch-aligned UTC window of `periodSeconds` containing `nowMs`.
 * `secondsRemaining` is the whole seconds until `end`, rounded up and never below 1,
 * so a denied export always reports a positive retry delay.
 */
export function exportPeriod(nowMs: number, periodSeconds: number): ExportPeriod {
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("nowMs must be a finite number");
  }
  if (!Number.isInteger(periodSeconds) || periodSeconds <= 0) {
    throw new RangeError("periodSeconds must be a positive integer");
  }
  const startSeconds = Math.floor(Math.floor(nowMs / 1000) / periodSeconds) * periodSeconds;
  const startMs = startSeconds * 1000;
  const endMs = startMs + periodSeconds * 1000;
  return {
    start: new Date(startMs),
    end: new Date(endMs),
    secondsRemaining: Math.max(1, Math.ceil((endMs - nowMs) / 1000)),
  };
}
