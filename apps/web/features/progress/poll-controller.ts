import type { ResearchCreateClientResponse } from "@problem-hunter/contracts";

import type { ApiResult, Identity } from "../../lib/api-client.ts";
import type { ClientError } from "../../lib/client-error.ts";

/** Success cadence without a Realtime subscription: `2000 + floor(random × 1000)` ms (Requirement 11.1). */
export const POLL_MIN_DELAY_MS = 2000;
export const POLL_JITTER_MS = 1000;
/** Reconciliation cadence while a Realtime channel is subscribed (Requirement 12.5). */
export const RECONCILE_DELAY_MS = 20_000;
/** Failure backoff: starts at 3 s, doubles, capped at 30 s (Requirement 11.4). */
export const BACKOFF_BASE_MS = 3000;
export const BACKOFF_CAP_MS = 30_000;
/** A valid `Retry-After` longer than the computed delay wins, up to 60 s. */
export const RETRY_AFTER_CAP_MS = 60_000;
/** Consecutive failures that raise the connection notice (Requirement 11.5). */
export const CONNECTION_NOTICE_FAILURES = 5;

export interface PollControllerDeps {
  readonly fetchStatus: (
    identity: Identity,
    signal: AbortSignal,
  ) => Promise<ApiResult<ResearchCreateClientResponse>>;
  readonly timers: {
    set(callback: () => void, ms: number): number;
    clear(handle: number): void;
  };
  /** Returns a value in [0, 1). */
  readonly random: () => number;
  readonly visibility: {
    isHidden(): boolean;
    subscribe(listener: () => void): () => void;
  };
  readonly onView: (view: ResearchCreateClientResponse) => void;
  readonly onState: (state: PollState) => void;
}

export interface PollState {
  readonly phase: "running" | "terminal" | "unavailable" | "error";
  readonly consecutiveFailures: number;
  /** True after five consecutive failures. */
  readonly connectionNotice: boolean;
  readonly lastError: ClientError | null;
}

export interface PollController {
  start(identity: Identity): void;
  /** Visibility, SUBSCRIBED, a Realtime event, or a user retry. */
  requestNow(): void;
  setRealtimeSubscribed(subscribed: boolean): void;
  /** After a completed save. */
  switchIdentity(identity: Identity): void;
  dispose(): void;
}

/** Failure kinds that back off and keep retrying. `server` is retried because the Client_Error does not carry the status. */
const RETRYABLE_KINDS: ReadonlySet<ClientError["kind"]> = new Set([
  "network",
  "timeout",
  "limit_exceeded",
  "server",
]);

/** Delay after the `failures`-th consecutive failure (Requirement 11.4). */
export function failureDelayMs(failures: number, retryAfterSeconds?: number): number {
  const exponent = Math.min(Math.max(failures - 1, 0), 10);
  const computed = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** exponent);
  if (retryAfterSeconds !== undefined && retryAfterSeconds * 1000 > computed) {
    return Math.min(retryAfterSeconds * 1000, RETRY_AFTER_CAP_MS);
  }
  return computed;
}

export function createPollController(deps: PollControllerDeps): PollController {
  let identity: Identity = "anonymous";
  let started = false;
  let disposed = false;
  let phase: PollState["phase"] = "running";
  let consecutiveFailures = 0;
  let lastError: ClientError | null = null;
  let subscribed = false;
  let timerHandle: number | null = null;
  let inFlight: AbortController | null = null;
  let removeVisibilityListener: (() => void) | null = null;

  function emitState(): void {
    deps.onState({
      phase,
      consecutiveFailures,
      connectionNotice: consecutiveFailures >= CONNECTION_NOTICE_FAILURES,
      lastError,
    });
  }

  function clearTimer(): void {
    if (timerHandle !== null) {
      deps.timers.clear(timerHandle);
      timerHandle = null;
    }
  }

  function schedule(ms: number): void {
    clearTimer();
    timerHandle = deps.timers.set(onTimer, ms);
  }

  function successDelay(): number {
    return subscribed
      ? RECONCILE_DELAY_MS
      : POLL_MIN_DELAY_MS + Math.floor(deps.random() * POLL_JITTER_MS);
  }

  function onTimer(): void {
    timerHandle = null;
    if (disposed || phase !== "running") return;
    if (deps.visibility.isHidden()) {
      return;
    }
    void send();
  }

  async function send(): Promise<void> {
    if (disposed || inFlight !== null) return;
    clearTimer();
    const controller = new AbortController();
    inFlight = controller;
    const sentIdentity = identity;
    let result: ApiResult<ResearchCreateClientResponse>;
    try {
      result = await deps.fetchStatus(sentIdentity, controller.signal);
    } catch {
      result = {
        ok: false,
        error: { kind: "network", message: "" },
      };
    }
    if (disposed || inFlight !== controller) return;
    inFlight = null;
    if (result.ok) {
      handleSuccess(result.value);
    } else {
      handleFailure(result.error, sentIdentity);
    }
  }

  function handleSuccess(view: ResearchCreateClientResponse): void {
    consecutiveFailures = 0;
    lastError = null;
    const status = view.session.status;
    deps.onView(view);
    if (status === "completed" || status === "failed") {
      phase = "terminal";
      clearTimer();
      emitState();
      return;
    }
    phase = "running";
    emitState();
    schedule(successDelay());
  }

  function handleFailure(error: ClientError, sentIdentity: Identity): void {
    lastError = error;
    if (error.kind === "authentication" || error.kind === "not_found") {
      if (sentIdentity !== identity) {
        // The identity changed while this request was in flight: retry once, silently.
        void send();
        return;
      }
      phase = "unavailable";
      clearTimer();
      emitState();
      return;
    }
    if (RETRYABLE_KINDS.has(error.kind)) {
      consecutiveFailures += 1;
      phase = "running";
      emitState();
      schedule(failureDelayMs(consecutiveFailures, error.retryAfterSeconds));
      return;
    }
    phase = "error";
    clearTimer();
    emitState();
  }

  function requestNow(): void {
    if (disposed || !started || inFlight !== null) return;
    if (phase === "terminal" || phase === "unavailable") return;
    if (phase === "error") {
      phase = "running";
      emitState();
    }
    if (deps.visibility.isHidden()) {
      clearTimer();
      return;
    }
    void send();
  }

  function onVisibilityChange(): void {
    if (disposed || deps.visibility.isHidden() || phase !== "running") return;
    requestNow();
  }

  return {
    start(initialIdentity: Identity): void {
      if (disposed || started) return;
      started = true;
      identity = initialIdentity;
      phase = "running";
      removeVisibilityListener = deps.visibility.subscribe(onVisibilityChange);
      emitState();
      requestNow();
    },
    requestNow,
    setRealtimeSubscribed(next: boolean): void {
      if (disposed || subscribed === next) return;
      subscribed = next;
      // Move a pending success-cadence timer to the new cadence. A backoff timer is kept.
      if (timerHandle !== null && consecutiveFailures === 0 && phase === "running") {
        schedule(successDelay());
      }
    },
    switchIdentity(next: Identity): void {
      if (disposed) return;
      identity = next;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearTimer();
      inFlight?.abort();
      inFlight = null;
      removeVisibilityListener?.();
      removeVisibilityListener = null;
    },
  };
}
