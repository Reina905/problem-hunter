import type {
  ExportLimiter,
  ExportUsageDecision,
  ExportUsageRequest,
} from "../application/ports/export-limiter.ts";
import type { Owner } from "../domain/owner.ts";

const ownerKey = (owner: Owner): string =>
  owner.kind === "user" ? `user:${owner.userId}` : `anonymous:${owner.anonymousSessionId}`;

/**
 * Test double of the ExportLimiter. Calls for one owner run one after another through a
 * promise chain, which mirrors the per-owner atomic step of `record_export_usage`.
 */
export class InMemoryExportLimiter implements ExportLimiter {
  /** owner key, then period start (ms), then the operation keys already recorded. */
  readonly #operations = new Map<string, Map<number, Set<string>>>();
  readonly #tails = new Map<string, Promise<unknown>>();

  record(request: ExportUsageRequest): Promise<ExportUsageDecision> {
    const key = ownerKey(request.owner);
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const run = previous.then(() => this.#apply(key, request));
    this.#tails.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  }

  #apply(key: string, request: ExportUsageRequest): ExportUsageDecision {
    let periods = this.#operations.get(key);
    if (periods === undefined) {
      periods = new Map();
      this.#operations.set(key, periods);
    }
    const period = request.periodStart.getTime();
    let recorded = periods.get(period);
    if (recorded === undefined) {
      recorded = new Set();
      periods.set(period, recorded);
    }
    const operation = JSON.stringify([request.sessionId, request.opportunityId, request.kind]);
    if (recorded.has(operation)) {
      return { decision: "allowed", repeat: true, count: recorded.size, limit: request.limit };
    }
    if (recorded.size >= request.limit) {
      return { decision: "denied", count: recorded.size, limit: request.limit };
    }
    recorded.add(operation);
    return { decision: "allowed", repeat: false, count: recorded.size, limit: request.limit };
  }
}
