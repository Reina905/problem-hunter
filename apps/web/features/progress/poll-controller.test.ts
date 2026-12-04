import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { ResearchCreateClientResponse } from "@problem-hunter/contracts";

import type { ApiResult, Identity } from "../../lib/api-client.ts";
import type { ClientError, ClientErrorKind } from "../../lib/client-error.ts";
import {
  createPollController,
  failureDelayMs,
  type PollController,
  type PollState,
} from "./poll-controller.ts";

/** Only `session.status` is read by the controller, so the rest of the view is left out. */
function view(status: string): ResearchCreateClientResponse {
  return { session: { status } } as unknown as ResearchCreateClientResponse;
}

function failure(kind: ClientErrorKind, retryAfterSeconds?: number): ApiResult<never> {
  const error: ClientError = {
    kind,
    message: "fixed",
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
  return { ok: false, error };
}

interface PendingRequest {
  readonly identity: Identity;
  readonly signal: AbortSignal;
  resolve(result: ApiResult<ResearchCreateClientResponse>): void;
}

function makeHarness(options: { hidden?: boolean; random?: number } = {}) {
  let hidden = options.hidden ?? false;
  let nextHandle = 1;
  const timers = new Map<number, { ms: number; callback: () => void }>();
  const requests: PendingRequest[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let listener: (() => void) | null = null;
  const views: ResearchCreateClientResponse[] = [];
  const states: PollState[] = [];
  let random = options.random ?? 0;

  const controller: PollController = createPollController({
    fetchStatus: (identity, signal) =>
      new Promise((resolve) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        requests.push({
          identity,
          signal,
          resolve: (result) => {
            inFlight -= 1;
            resolve(result);
          },
        });
      }),
    timers: {
      set: (callback, ms) => {
        const handle = nextHandle++;
        timers.set(handle, { ms, callback });
        return handle;
      },
      clear: (handle) => {
        timers.delete(handle);
      },
    },
    random: () => random,
    visibility: {
      isHidden: () => hidden,
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    },
    onView: (next) => views.push(next),
    onState: (next) => states.push(next),
  });

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  return {
    controller,
    requests,
    views,
    states,
    get maxInFlight() {
      return maxInFlight;
    },
    get lastState(): PollState {
      return states[states.length - 1] as PollState;
    },
    get pendingDelays(): number[] {
      return [...timers.values()].map((timer) => timer.ms);
    },
    get hasListener(): boolean {
      return listener !== null;
    },
    setRandom(value: number): void {
      random = value;
    },
    setHidden(value: boolean): void {
      hidden = value;
      listener?.();
    },
    /** Answers the oldest unanswered request. */
    async answer(result: ApiResult<ResearchCreateClientResponse>): Promise<PendingRequest> {
      const request = requests[answered.count] as PendingRequest;
      answered.count += 1;
      request.resolve(result);
      await flush();
      return request;
    },
    /** Fires the single pending timer. */
    async fire(): Promise<void> {
      const entries = [...timers.entries()];
      expect(entries).toHaveLength(1);
      const [handle, timer] = entries[0] as [number, { callback: () => void }];
      timers.delete(handle);
      timer.callback();
      await flush();
    },
    flush,
  };
}

// Shared counter of answered requests per harness: harness objects are created per test.
const answered = { count: 0 };
function harness(options?: { hidden?: boolean; random?: number }) {
  answered.count = 0;
  return makeHarness(options);
}

describe("Poll_Controller cadence", () => {
  it("sends the first request on start and polls every 2000..2999 ms after success", async () => {
    const h = harness({ random: 0.5 });
    h.controller.start("anonymous");
    await h.flush();
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]?.identity).toBe("anonymous");

    await h.answer({ ok: true, value: view("pain_discovery") });
    expect(h.pendingDelays).toEqual([2500]);
    h.setRandom(0.9999);
    await h.fire();
    await h.answer({ ok: true, value: view("pain_validation") });
    expect(h.pendingDelays).toEqual([2999]);
    expect(h.views).toHaveLength(2);
    expect(h.maxInFlight).toBe(1);
  });

  it("uses a 20 s reconciliation delay while Realtime is subscribed and returns to 2..3 s when it drops", async () => {
    const h = harness({ random: 0 });
    h.controller.start("user");
    await h.flush();
    h.controller.setRealtimeSubscribed(true);
    await h.answer({ ok: true, value: view("pain_discovery") });
    expect(h.pendingDelays).toEqual([20_000]);
    h.controller.setRealtimeSubscribed(false);
    expect(h.pendingDelays).toEqual([2000]);
  });

  it("stops after a completed or failed status", async () => {
    for (const status of ["completed", "failed"]) {
      const h = harness();
      h.controller.start("anonymous");
      await h.flush();
      await h.answer({ ok: true, value: view(status) });
      expect(h.pendingDelays).toEqual([]);
      expect(h.lastState.phase).toBe("terminal");
      h.controller.requestNow();
      await h.flush();
      expect(h.requests).toHaveLength(1);
    }
  });
});

describe("Poll_Controller failures", () => {
  it("doubles the delay from 3000 ms up to 30000 ms and resets after one success", async () => {
    const h = harness({ random: 0 });
    h.controller.start("anonymous");
    await h.flush();
    const delays: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      await h.answer(failure("network"));
      delays.push(...h.pendingDelays);
      await h.fire();
    }
    expect(delays).toEqual([3000, 6000, 12_000, 24_000, 30_000, 30_000]);
    await h.answer({ ok: true, value: view("pain_discovery") });
    expect(h.pendingDelays).toEqual([2000]);
    expect(h.lastState.consecutiveFailures).toBe(0);
  });

  it("retries timeouts, 429, and server errors with backoff", async () => {
    for (const kind of ["timeout", "limit_exceeded", "server"] as const) {
      const h = harness();
      h.controller.start("anonymous");
      await h.flush();
      await h.answer(failure(kind));
      expect(h.pendingDelays).toEqual([3000]);
      expect(h.lastState.phase).toBe("running");
    }
  });

  it("honors a longer Retry-After capped at 60 s and ignores a shorter one", async () => {
    const longer = harness();
    longer.controller.start("anonymous");
    await longer.flush();
    await longer.answer(failure("limit_exceeded", 45));
    expect(longer.pendingDelays).toEqual([45_000]);

    const capped = harness();
    capped.controller.start("anonymous");
    await capped.flush();
    await capped.answer(failure("server", 3600));
    expect(capped.pendingDelays).toEqual([60_000]);

    const shorter = harness();
    shorter.controller.start("anonymous");
    await shorter.flush();
    await shorter.answer(failure("limit_exceeded", 1));
    expect(shorter.pendingDelays).toEqual([3000]);
  });

  it("raises the connection notice on the fifth consecutive failure and keeps retrying at the cap", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    for (let i = 0; i < 4; i += 1) {
      await h.answer(failure("network"));
      expect(h.lastState.connectionNotice).toBe(false);
      await h.fire();
    }
    await h.answer(failure("network"));
    expect(h.lastState.connectionNotice).toBe(true);
    expect(h.lastState.consecutiveFailures).toBe(5);
    expect(h.pendingDelays).toEqual([30_000]);
    await h.fire();
    expect(h.requests).toHaveLength(6);
  });

  it("turns a rejected fetch into a network failure", async () => {
    let calls = 0;
    const states: PollState[] = [];
    const delays: number[] = [];
    const controller = createPollController({
      fetchStatus: () => {
        calls += 1;
        return Promise.reject(new Error("boom"));
      },
      timers: {
        set: (_callback, ms) => {
          delays.push(ms);
          return 1;
        },
        clear: () => undefined,
      },
      random: () => 0,
      visibility: { isHidden: () => false, subscribe: () => () => undefined },
      onView: () => undefined,
      onState: (state) => states.push(state),
    });
    controller.start("anonymous");
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(calls).toBe(1);
    expect(delays).toEqual([3000]);
    expect(states[states.length - 1]?.consecutiveFailures).toBe(1);
  });

  it("stops in error for a non-retryable kind until requestNow", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    await h.answer(failure("unexpected_response"));
    expect(h.lastState.phase).toBe("error");
    expect(h.pendingDelays).toEqual([]);
    h.controller.requestNow();
    await h.flush();
    expect(h.requests).toHaveLength(2);
    expect(h.lastState.phase).toBe("running");
  });

  it("stops as unavailable on 401 or 404", async () => {
    for (const kind of ["authentication", "not_found"] as const) {
      const h = harness();
      h.controller.start("anonymous");
      await h.flush();
      await h.answer(failure(kind));
      expect(h.lastState.phase).toBe("unavailable");
      expect(h.pendingDelays).toEqual([]);
      h.controller.requestNow();
      await h.flush();
      expect(h.requests).toHaveLength(1);
    }
  });
});

describe("Poll_Controller one request in flight", () => {
  it("ignores requestNow while a request is in flight", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    h.controller.requestNow();
    h.controller.requestNow();
    await h.flush();
    expect(h.requests).toHaveLength(1);
    expect(h.maxInFlight).toBe(1);
  });

  it("replaces the pending timer with an immediate request when idle", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    await h.answer({ ok: true, value: view("pain_discovery") });
    expect(h.pendingDelays).toHaveLength(1);
    h.controller.requestNow();
    await h.flush();
    expect(h.requests).toHaveLength(2);
    expect(h.pendingDelays).toEqual([]);
  });
});

describe("Poll_Controller visibility", () => {
  it("sends nothing while hidden and one request immediately on becoming visible", async () => {
    const h = harness({ hidden: true });
    h.controller.start("anonymous");
    await h.flush();
    expect(h.requests).toHaveLength(0);
    h.setHidden(false);
    await h.flush();
    expect(h.requests).toHaveLength(1);

    await h.answer({ ok: true, value: view("pain_discovery") });
    h.setHidden(true);
    await h.fire();
    expect(h.requests).toHaveLength(1);
    expect(h.pendingDelays).toEqual([]);
    h.setHidden(false);
    await h.flush();
    expect(h.requests).toHaveLength(2);
  });

  it("does not send on visibility after a terminal status", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    await h.answer({ ok: true, value: view("completed") });
    h.setHidden(true);
    h.setHidden(false);
    await h.flush();
    expect(h.requests).toHaveLength(1);
  });
});

describe("Poll_Controller identity switch", () => {
  it("retries once with the new identity when the old one returns 401 in flight", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    h.controller.switchIdentity("user");
    await h.answer(failure("authentication"));
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]?.identity).toBe("user");
    expect(h.lastState.phase).not.toBe("unavailable");
    expect(h.lastState.consecutiveFailures).toBe(0);

    await h.answer(failure("not_found"));
    expect(h.lastState.phase).toBe("unavailable");
    expect(h.requests).toHaveLength(2);
  });

  it("uses the new identity for later requests and does not retry a 404 sent with the current identity", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    await h.answer({ ok: true, value: view("pain_discovery") });
    h.controller.switchIdentity("user");
    await h.fire();
    expect(h.requests[1]?.identity).toBe("user");
    await h.answer(failure("not_found"));
    expect(h.lastState.phase).toBe("unavailable");
    expect(h.requests).toHaveLength(2);
  });
});

describe("Poll_Controller dispose", () => {
  it("clears the timer, aborts the request, removes the listener, and publishes nothing afterwards", async () => {
    const h = harness();
    h.controller.start("anonymous");
    await h.flush();
    const request = h.requests[0] as PendingRequest;
    expect(h.hasListener).toBe(true);
    h.controller.dispose();
    expect(request.signal.aborted).toBe(true);
    expect(h.hasListener).toBe(false);
    await h.answer({ ok: true, value: view("pain_discovery") });
    expect(h.views).toHaveLength(0);
    expect(h.pendingDelays).toEqual([]);

    const idle = harness();
    idle.controller.start("anonymous");
    await idle.flush();
    await idle.answer({ ok: true, value: view("pain_discovery") });
    expect(idle.pendingDelays).toHaveLength(1);
    idle.controller.dispose();
    expect(idle.pendingDelays).toEqual([]);
    idle.controller.requestNow();
    await idle.flush();
    expect(idle.requests).toHaveLength(1);
  });
});

describe("failureDelayMs", () => {
  it("never exceeds 30 s without Retry-After and 60 s with it", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.option(fc.integer({ min: 1, max: 604_800 }), { nil: undefined }),
        (failures, retryAfter) => {
          const delay = failureDelayMs(failures, retryAfter);
          const computed = Math.min(30_000, 3000 * 2 ** Math.min(failures - 1, 10));
          expect(delay).toBeGreaterThanOrEqual(computed);
          expect(delay).toBeLessThanOrEqual(retryAfter === undefined ? 30_000 : 60_000);
        },
      ),
    );
  });
});

/**
 * Property 12: The Poll_Controller keeps one request in flight and bounds its backoff
 * **Validates: Requirements 11.1, 11.2, 11.4, 11.5, 11.7, 12.5**
 */
describe("Property 12", () => {
  const outcome = fc.oneof(
    fc.constant({ type: "ok" as const }),
    fc.record({
      type: fc.constant("fail" as const),
      kind: fc.constantFrom<ClientErrorKind>("network", "timeout", "limit_exceeded", "server"),
      retryAfter: fc.option(fc.integer({ min: 1, max: 604_800 }), { nil: undefined }),
    }),
  );

  it("holds across random outcome sequences, subscription flips, and requestNow bursts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(outcome, { minLength: 1, maxLength: 25 }),
        fc.array(fc.boolean(), { minLength: 25, maxLength: 25 }),
        fc.double({ min: 0, max: 0.999999, noNaN: true }),
        async (outcomes, subscriptions, random) => {
          const h = harness({ random });
          h.controller.start("anonymous");
          await h.flush();
          let failures = 0;
          for (const [index, step] of outcomes.entries()) {
            // A burst of triggers during a flight must not start a second request.
            h.controller.requestNow();
            h.controller.requestNow();
            const subscribed = subscriptions[index] ?? false;
            h.controller.setRealtimeSubscribed(subscribed);
            await h.flush();
            expect(h.requests).toHaveLength(index + 1);

            if (step.type === "ok") {
              failures = 0;
              await h.answer({ ok: true, value: view("pain_discovery") });
              const [delay] = h.pendingDelays;
              if (subscribed) {
                expect(delay).toBe(20_000);
              } else {
                expect(delay).toBeGreaterThanOrEqual(2000);
                expect(delay).toBeLessThanOrEqual(2999);
              }
              expect(h.lastState.connectionNotice).toBe(false);
            } else {
              failures += 1;
              await h.answer(failure(step.kind, step.retryAfter));
              const computed = Math.min(30_000, 3000 * 2 ** Math.min(failures - 1, 10));
              const wanted =
                step.retryAfter !== undefined && step.retryAfter * 1000 > computed
                  ? Math.min(step.retryAfter * 1000, 60_000)
                  : computed;
              expect(h.pendingDelays).toEqual([wanted]);
              expect(h.lastState.connectionNotice).toBe(failures >= 5);
            }
            expect(h.pendingDelays).toHaveLength(1);
            await h.fire();
          }
          expect(h.maxInFlight).toBe(1);
          h.controller.dispose();
        },
      ),
      { numRuns: 100 },
    );
  });
});
