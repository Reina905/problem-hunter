import type { ResearchStage, StageScheduler } from "../application/ports/stage-scheduler.ts";

export interface StageRequest {
  readonly sessionId: string;
  readonly stage: ResearchStage;
}

/** Test double: records every request in order; failure and rejection are injectable. */
export class InMemoryStageScheduler implements StageScheduler {
  readonly requests: StageRequest[] = [];
  private failure: { readonly cause: unknown } | null = null;
  private rejection: { readonly error: unknown } | null = null;

  /** Subsequent requests resolve `{ ok: false, cause }`; pass `null` to clear. */
  failWith(cause: unknown): void {
    this.failure = { cause };
  }

  /** Subsequent requests reject with `error`; pass `null` to clear. */
  rejectWith(error: unknown): void {
    this.rejection = { error };
  }

  clearInjection(): void {
    this.failure = null;
    this.rejection = null;
  }

  requestStage(
    sessionId: string,
    stage: ResearchStage,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly cause: unknown }> {
    this.requests.push({ sessionId, stage });
    if (this.rejection !== null) return Promise.reject(this.rejection.error);
    if (this.failure !== null) return Promise.resolve({ ok: false, cause: this.failure.cause });
    return Promise.resolve({ ok: true });
  }
}
