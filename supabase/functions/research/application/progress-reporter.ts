import { buildProgressView } from "./progress-view.ts";
import type {
  ProgressPublisher,
  ProgressReporter,
  ProgressStateReader,
} from "./ports/progress-reporter.ts";
import type { Clock } from "./ports/clock.ts";

/** A structured log entry. Carries identifiers and kinds only, never values. */
export interface ProgressLogEntry {
  readonly event: "progress_publish_failed";
  readonly operation: "status_changed" | "counters_changed";
  readonly sessionId: string;
}

export interface ProgressReporterDeps {
  readonly reader: ProgressStateReader;
  readonly publisher: ProgressPublisher;
  readonly clock: Clock;
  /** `PROGRESS_MIN_INTERVAL_MS`. */
  readonly minIntervalMs: number;
  readonly log: (entry: ProgressLogEntry) => void;
}

/**
 * Publishes only for a registered owner. A publication or read failure is
 * logged without values and never propagates: progress must not fail a stage.
 */
export function makeProgressReporter(deps: ProgressReporterDeps): ProgressReporter {
  const lastCounterPublishMs = new Map<string, number>();

  async function publishCurrent(
    sessionId: string,
    operation: ProgressLogEntry["operation"],
  ): Promise<void> {
    try {
      const state = await deps.reader.read(sessionId);
      if (state === null || state.session.owner.kind !== "user") return;
      await deps.publisher.publish(sessionId, buildProgressView(state));
    } catch {
      try {
        deps.log({ event: "progress_publish_failed", operation, sessionId });
      } catch {
        // Logging must never fail the caller either.
      }
    }
  }

  return {
    reportStatusChanged: (sessionId) => publishCurrent(sessionId, "status_changed"),

    async reportCountersChanged(sessionId) {
      const nowMs = deps.clock.now().getTime();
      const last = lastCounterPublishMs.get(sessionId);
      if (last !== undefined && nowMs - last < deps.minIntervalMs) return;
      // Claimed before awaiting so concurrent calls cannot both publish.
      lastCounterPublishMs.set(sessionId, nowMs);
      await publishCurrent(sessionId, "counters_changed");
    },
  };
}
