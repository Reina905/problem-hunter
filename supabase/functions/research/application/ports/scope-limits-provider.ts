export interface ScopeLimits {
  readonly maxSources: number;
  readonly maxQueries: number;
  readonly maxExtractions: number;
  readonly maxAnalyses: number;
  readonly maxConcurrency: number;
}

/** Read-only. Enforcement of the limits belongs to the pipeline (Spec 04). */
export interface ScopeLimitsProvider {
  getLimits(scope: "standard"): ScopeLimits;
}
