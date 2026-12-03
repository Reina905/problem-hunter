import { describe, expect, it } from "vitest";
import type { ProgressReporter } from "../../application/ports/progress-reporter.ts";

/**
 * A reporter plus an existing session id to report on. The Port exposes no
 * read of what was published, so the harness supplies the session.
 */
export interface ProgressReporterHarness {
  readonly reporter: ProgressReporter;
  /** An existing session owned by an anonymous visitor (publishing is a no-op). */
  readonly anonymousSessionId: string;
}

/**
 * Behavior every ProgressReporter implementation must satisfy (Requirement 4.6).
 * Reporting is best effort and idempotent: it resolves and never throws to the caller
 * for a valid session, however often it is called.
 */
export function runProgressReporterContractSuite(
  createImplementation: () => ProgressReporterHarness | Promise<ProgressReporterHarness>,
): void {
  describe("ProgressReporter contract", () => {
    it("resolves when reporting a status change for an anonymous owner", async () => {
      const { reporter, anonymousSessionId } = await createImplementation();
      await expect(reporter.reportStatusChanged(anonymousSessionId)).resolves.toBeUndefined();
    });

    it("resolves when reporting a counters change for an anonymous owner", async () => {
      const { reporter, anonymousSessionId } = await createImplementation();
      await expect(reporter.reportCountersChanged(anonymousSessionId)).resolves.toBeUndefined();
    });

    it("tolerates repeated and rapid reports", async () => {
      const { reporter, anonymousSessionId } = await createImplementation();
      const calls = [
        reporter.reportStatusChanged(anonymousSessionId),
        reporter.reportStatusChanged(anonymousSessionId),
        reporter.reportCountersChanged(anonymousSessionId),
        reporter.reportCountersChanged(anonymousSessionId),
        reporter.reportCountersChanged(anonymousSessionId),
      ];
      await expect(Promise.all(calls)).resolves.toHaveLength(5);
    });
  });
}
