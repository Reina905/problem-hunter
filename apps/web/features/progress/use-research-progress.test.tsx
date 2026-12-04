// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ResearchCreateClientResponse } from "@problem-hunter/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, Identity } from "../../lib/api-client.ts";
import { toClientError } from "../../lib/client-error.ts";
import { makeHintStore } from "../../lib/hint-store.ts";
import { clearRememberedIdentities } from "../research-session/session-identity.ts";
import { announcementForChange } from "./progress-model.ts";
import type { RealtimeChannelFactory } from "./realtime-subscription.ts";
import { useResearchProgress } from "./use-research-progress.ts";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const STAGE_NAMES = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
] as const;

function response(status: string, stageIndex: number | null): ResearchCreateClientResponse {
  return {
    session: {
      id: SESSION,
      status,
      configuration: { region: "Chile", audience: "Nurses", languages: ["en"] },
      scope: "standard",
      isSaved: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    progress: {
      status,
      currentStageIndex: stageIndex,
      activeAgentType: null,
      stages: STAGE_NAMES.map((stage) => ({ stage, state: "pending" })),
      sourcesFound: 0,
      sourcesReusedFromCache: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  } as ResearchCreateClientResponse;
}

function fakeRuntime() {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    timers,
    runtime: {
      timers: {
        set: (callback: () => void) => {
          const handle = next++;
          timers.set(handle, callback);
          return handle;
        },
        clear: (handle: number) => void timers.delete(handle),
      },
      random: () => 0,
      visibility: { isHidden: () => false, subscribe: () => () => undefined },
    },
    fire: () => {
      const [handle, callback] = [...timers.entries()][0] ?? [];
      if (handle !== undefined && callback !== undefined) {
        timers.delete(handle);
        callback();
      }
    },
  };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("useResearchProgress", () => {
  it("announces once per status change and never for an unchanged poll", async () => {
    const { runtime, fire } = fakeRuntime();
    const replies = [
      response("pending", null),
      response("pending", null),
      response("pain_discovery", 2),
      response("pain_discovery", 2),
    ];
    const getStatus = vi.fn(() =>
      Promise.resolve({
        ok: true,
        value: replies.shift(),
      } as ApiResult<ResearchCreateClientResponse>),
    );
    const { result } = renderHook(() =>
      useResearchProgress({
        sessionId: SESSION,
        api: { getStatus },
        hints: makeHintStore(null, () => NOW),
        signedIn: false,
        accessToken: null,
        realtime: null,
        runtime,
      }),
    );
    await act(async () => {});
    expect(result.current.announcement).toBe("");
    await act(async () => fire());
    expect(result.current.announcement).toBe("");
    await act(async () => fire());
    expect(result.current.announcement).toBe("Stage 2 of 8: Pain discovery");
    const seen = result.current.announcement;
    await act(async () => fire());
    expect(result.current.announcement).toBe(seen);
    expect(getStatus).toHaveBeenCalledTimes(4);
  });

  it("subscribes to the topic when signed in and stops requests on terminal status", async () => {
    const { runtime } = fakeRuntime();
    const subscribed: string[] = [];
    const removed: unknown[] = [];
    const factory: RealtimeChannelFactory = {
      setAuth: () => undefined,
      channel: (topic) => {
        subscribed.push(topic);
        const channel = { on: () => channel, subscribe: () => channel };
        return channel;
      },
      remove: (channel) => void removed.push(channel),
    };
    const view = { ...response("pain_discovery", 2), progressTopic: `progress:${SESSION}` };
    const getStatus = vi.fn(() =>
      Promise.resolve({ ok: true, value: view } as ApiResult<typeof view>),
    );
    const { result, unmount } = renderHook(() =>
      useResearchProgress({
        sessionId: SESSION,
        api: { getStatus },
        hints: makeHintStore(null, () => NOW),
        signedIn: true,
        accessToken: "token",
        realtime: factory,
        runtime,
      }),
    );
    await act(async () => {});
    expect(result.current.view?.progressTopic).toBe(`progress:${SESSION}`);
    expect(subscribed).toEqual([`progress:${SESSION}`]);
    unmount();
    expect(removed).toHaveLength(1);
  });

  it("switches to the user identity after a completed save", async () => {
    const { runtime, fire } = fakeRuntime();
    const hints = makeHintStore(null, () => NOW);
    hints.record({
      sessionId: SESSION,
      kind: "anonymous",
      anonymousExpiresAt: "2026-01-02T00:00:00.000Z",
      recordedAt: NOW,
    });
    const identities: Identity[] = [];
    const getStatus = vi.fn((_id: string, identity: Identity) => {
      identities.push(identity);
      return Promise.resolve({
        ok: true,
        value: response("pending", null),
      } as ApiResult<ResearchCreateClientResponse>);
    });
    const { result } = renderHook(() =>
      useResearchProgress({
        sessionId: SESSION,
        api: { getStatus },
        hints,
        signedIn: true,
        accessToken: "token",
        realtime: null,
        runtime,
      }),
    );
    await act(async () => {});
    hints.convertToUser(SESSION);
    act(() => result.current.switchIdentityAfterSave());
    await act(async () => fire());
    expect(identities).toEqual(["anonymous", "user"]);
  });

  it("reports an unavailable session for a final 404", async () => {
    const { runtime } = fakeRuntime();
    const getStatus = vi.fn(() =>
      Promise.resolve({
        ok: false,
        error: toClientError(404, null, null, "research-status"),
      } as ApiResult<ResearchCreateClientResponse>),
    );
    const { result } = renderHook(() =>
      useResearchProgress({
        sessionId: SESSION,
        api: { getStatus },
        hints: makeHintStore(null, () => NOW),
        signedIn: false,
        accessToken: null,
        realtime: null,
        runtime,
      }),
    );
    await act(async () => {});
    expect(result.current.pollState?.phase).toBe("unavailable");
  });
});

describe("announcementForChange", () => {
  it("returns null without a previous status or a change", () => {
    const progress = response("completed", null).progress;
    expect(announcementForChange(null, progress)).toBeNull();
    expect(announcementForChange("completed", progress)).toBeNull();
    expect(announcementForChange("evidence_audit", progress)).toBe("Research completed");
  });
});
