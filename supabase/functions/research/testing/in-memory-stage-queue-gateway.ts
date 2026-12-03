import type {
  StageQueueGateway,
  StageQueueMessage,
} from "../application/ports/stage-queue-gateway.ts";
import { FixedClock } from "./fixed-clock.ts";

export type StageQueueOperationName = "readMessages" | "archiveMessage" | "delayMessage";

/**
 * Failure injection points. `before` is synchronous and runs strictly before an
 * operation's read; `after` runs strictly after its write and may delay or throw.
 */
export interface StageQueueFailureHooks {
  before(operation: StageQueueOperationName): void;
  after(operation: StageQueueOperationName): Promise<void> | void;
}

const noopHooks: StageQueueFailureHooks = { before: () => {}, after: () => {} };

interface QueueRow {
  readonly messageId: string;
  readonly raw: unknown;
  visibleAtMs: number;
  readCount: number;
}

/**
 * In-memory pgmq stand-in with a controllable clock. Each operation reads and
 * writes inside one synchronous block, so concurrent readers never receive the
 * same message.
 */
export class InMemoryStageQueueGateway implements StageQueueGateway {
  readonly #rows = new Map<string, QueueRow>();
  readonly #clock: FixedClock;
  readonly #hooks: StageQueueFailureHooks;
  #nextId = 1;
  /** Ids archived so far, in order. */
  readonly archivedIds: string[] = [];

  constructor(clock: FixedClock = new FixedClock(), hooks: StageQueueFailureHooks = noopHooks) {
    this.#clock = clock;
    this.#hooks = hooks;
  }

  /** Test-side producer (stands in for the StageScheduler). Visible immediately. */
  enqueue(raw: unknown, delaySeconds = 0): string {
    const messageId = String(this.#nextId++);
    this.#rows.set(messageId, {
      messageId,
      raw,
      visibleAtMs: this.#clock.now().getTime() + delaySeconds * 1000,
      readCount: 0,
    });
    return messageId;
  }

  /** Messages not yet archived, including invisible ones. */
  get pendingCount(): number {
    return this.#rows.size;
  }

  readCountOf(messageId: string): number | null {
    return this.#rows.get(messageId)?.readCount ?? null;
  }

  async readMessages(
    qty: number,
    visibilityTimeoutSeconds: number,
  ): Promise<readonly StageQueueMessage[]> {
    this.#hooks.before("readMessages");

    // --- synchronous compare-and-swap ---
    const nowMs = this.#clock.now().getTime();
    const delivered: StageQueueMessage[] = [];
    for (const row of this.#rows.values()) {
      if (delivered.length >= qty) break;
      if (row.visibleAtMs > nowMs) continue;
      row.readCount += 1;
      row.visibleAtMs = nowMs + visibilityTimeoutSeconds * 1000;
      delivered.push({ messageId: row.messageId, readCount: row.readCount, raw: row.raw });
    }
    // --- end synchronous block ---

    await this.#hooks.after("readMessages");
    return delivered;
  }

  async archiveMessage(messageId: string): Promise<void> {
    this.#hooks.before("archiveMessage");
    if (this.#rows.delete(messageId)) this.archivedIds.push(messageId);
    await this.#hooks.after("archiveMessage");
  }

  async delayMessage(messageId: string, delaySeconds: number): Promise<void> {
    this.#hooks.before("delayMessage");
    const row = this.#rows.get(messageId);
    if (row !== undefined) row.visibleAtMs = this.#clock.now().getTime() + delaySeconds * 1000;
    await this.#hooks.after("delayMessage");
  }
}

/** Harness shape required by the StageQueueGateway contract suite. */
export function createInMemoryStageQueueGatewayHarness(hooks?: StageQueueFailureHooks): {
  readonly gateway: InMemoryStageQueueGateway;
  readonly clock: FixedClock;
  enqueue(raw: unknown): Promise<void>;
  advanceSeconds(seconds: number): Promise<void>;
} {
  const clock = new FixedClock();
  const gateway = new InMemoryStageQueueGateway(clock, hooks);
  return {
    gateway,
    clock,
    enqueue: (raw) => {
      gateway.enqueue(raw);
      return Promise.resolve();
    },
    advanceSeconds: (seconds) => {
      clock.advanceSeconds(seconds);
      return Promise.resolve();
    },
  };
}
