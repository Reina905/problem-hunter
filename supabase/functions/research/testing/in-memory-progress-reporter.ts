import type { ProgressReporter } from "../application/ports/progress-reporter.ts";

export type ProgressReporterOperationName = "reportStatusChanged" | "reportCountersChanged";

/**
 * Failure injection points. `before` is synchronous and runs strictly before the
 * operation's work; `after` runs strictly after it and may delay or throw.
 */
export interface ProgressReporterFailureHooks {
  before(operation: ProgressReporterOperationName): void;
  after(operation: ProgressReporterOperationName): Promise<void> | void;
}

const noopHooks: ProgressReporterFailureHooks = { before: () => {}, after: () => {} };

/** Test double: records every report in order. Publishing itself is not modeled. */
export class InMemoryProgressReporter implements ProgressReporter {
  readonly statusReports: string[] = [];
  readonly counterReports: string[] = [];
  readonly #hooks: ProgressReporterFailureHooks;

  constructor(hooks: ProgressReporterFailureHooks = noopHooks) {
    this.#hooks = hooks;
  }

  async reportStatusChanged(sessionId: string): Promise<void> {
    this.#hooks.before("reportStatusChanged");
    this.statusReports.push(sessionId);
    await this.#hooks.after("reportStatusChanged");
  }

  async reportCountersChanged(sessionId: string): Promise<void> {
    this.#hooks.before("reportCountersChanged");
    this.counterReports.push(sessionId);
    await this.#hooks.after("reportCountersChanged");
  }
}

/** Harness shape required by the ProgressReporter contract suite. */
export function createInMemoryProgressReporterHarness(hooks?: ProgressReporterFailureHooks): {
  readonly reporter: InMemoryProgressReporter;
  readonly anonymousSessionId: string;
} {
  return {
    reporter: new InMemoryProgressReporter(hooks),
    anonymousSessionId: "anonymous-session-1",
  };
}
