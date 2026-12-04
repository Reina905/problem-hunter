"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProgressView, ResearchCreateClientResponse } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client.ts";
import type { HintStore } from "../../lib/hint-store.ts";
import type { BrowserSupabase } from "../../lib/supabase-client.ts";
import {
  pickIdentity,
  rememberIdentity,
  requestWithSessionIdentity,
} from "../research-session/session-identity.ts";
import {
  createPollController,
  type PollController,
  type PollControllerDeps,
  type PollState,
} from "./poll-controller.ts";
import { announcementForChange, isTerminalStatus } from "./progress-model.ts";
import {
  createRealtimeSubscription,
  type RealtimeChannelFactory,
  type RealtimeChannelLike,
  type RealtimeChannelStatus,
  type RealtimeSubscription,
} from "./realtime-subscription.ts";

type BrowserChannel = ReturnType<BrowserSupabase["realtime"]["channel"]>;

function toChannelStatus(status: string): RealtimeChannelStatus {
  return status === "SUBSCRIBED" || status === "TIMED_OUT" || status === "CLOSED"
    ? status
    : "CHANNEL_ERROR";
}

/** Adapts the restricted browser Realtime facade to the factory the Realtime_Subscription expects. */
export function adaptBrowserRealtime(
  realtime: BrowserSupabase["realtime"],
): RealtimeChannelFactory {
  const channels = new WeakMap<RealtimeChannelLike, BrowserChannel>();
  return {
    setAuth: (token) => realtime.setAuth(token),
    channel(topic) {
      const channel = realtime.channel(topic);
      const wrapper: RealtimeChannelLike = {
        on(_type, filter, callback) {
          channel.on("broadcast", filter, (message) => callback({ payload: message.payload }));
          return wrapper;
        },
        subscribe(callback) {
          channel.subscribe((status) => callback(toChannelStatus(status)));
          return wrapper;
        },
      };
      channels.set(wrapper, channel);
      return wrapper;
    },
    remove(wrapper) {
      const channel = channels.get(wrapper);
      if (channel !== undefined) realtime.removeChannel(channel);
    },
  };
}

type PollRuntime = Pick<PollControllerDeps, "timers" | "random" | "visibility">;

/** Browser timers, randomness, and `document.visibilityState`. */
export function browserPollRuntime(): PollRuntime {
  return {
    timers: {
      set: (callback, ms) => window.setTimeout(callback, ms),
      clear: (handle) => window.clearTimeout(handle),
    },
    random: () => Math.random(),
    visibility: {
      isHidden: () => document.visibilityState === "hidden",
      subscribe(listener) {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
    },
  };
}

export interface UseResearchProgressOptions {
  readonly sessionId: string;
  readonly api: Pick<ApiClient, "getStatus">;
  readonly hints: HintStore;
  readonly signedIn: boolean;
  /** Current access token; a change is passed to Realtime (Requirement 12.7). */
  readonly accessToken: string | null;
  /** From `getBrowserSupabase()?.realtime`; null disables Realtime and leaves polling. */
  readonly realtime: BrowserSupabase["realtime"] | RealtimeChannelFactory | null;
  /** The `research-create` response, when the page just created the session. */
  readonly initialView?: ResearchCreateClientResponse;
  /** Injected in tests. */
  readonly runtime?: PollRuntime;
}

export interface ResearchProgress {
  readonly view: ResearchCreateClientResponse | null;
  readonly pollState: PollState | null;
  /** Text for the polite live region. It changes once per change of status. */
  readonly announcement: string;
  /** User retry control. */
  readonly retry: () => void;
  /**
   * Call after a completed save, once the hint was converted to `user`.
   * Every following request uses the access token (Requirement 11.8).
   */
  readonly switchIdentityAfterSave: () => void;
}

function isFactory(
  value: BrowserSupabase["realtime"] | RealtimeChannelFactory,
): value is RealtimeChannelFactory {
  return "remove" in value;
}

export function useResearchProgress(options: UseResearchProgressOptions): ResearchProgress {
  const { sessionId, accessToken, signedIn, initialView } = options;
  const [view, setView] = useState<ResearchCreateClientResponse | null>(initialView ?? null);
  const [pollState, setPollState] = useState<PollState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const controllerRef = useRef<PollController | null>(null);
  const subscriptionRef = useRef<RealtimeSubscription | null>(null);
  const lastStatusRef = useRef<ProgressView["status"] | null>(initialView?.progress.status ?? null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const topic = view?.progressTopic ?? null;
  const terminal = view !== null && isTerminalStatus(view.progress.status);

  useEffect(() => {
    const { api, hints, realtime, runtime } = latest.current;
    const announce = (progress: ProgressView): void => {
      const text = announcementForChange(lastStatusRef.current, progress);
      lastStatusRef.current = progress.status;
      if (text !== null) setAnnouncement(text);
    };
    const factory =
      realtime === null ? null : isFactory(realtime) ? realtime : adaptBrowserRealtime(realtime);
    const controller = createPollController({
      ...(runtime ?? browserPollRuntime()),
      fetchStatus: (_identity, signal) =>
        requestWithSessionIdentity(
          sessionId,
          (identity) => api.getStatus(sessionId, identity, signal),
          hints,
          latest.current.signedIn,
        ),
      onView: (next) => {
        announce(next.progress);
        setView(next);
      },
      onState: setPollState,
    });
    controllerRef.current = controller;
    const subscription =
      factory === null
        ? null
        : createRealtimeSubscription({
            channelFactory: factory,
            onProgress: (progress) => {
              announce(progress);
              setView((previous) => (previous === null ? previous : { ...previous, progress }));
              controller.requestNow();
            },
            onSubscribed: () => {
              controller.setRealtimeSubscribed(true);
              controller.requestNow();
            },
            onDown: () => controller.setRealtimeSubscribed(false),
          });
    subscriptionRef.current = subscription;
    if (initialView === undefined || !isTerminalStatus(initialView.progress.status)) {
      controller.start(pickIdentity(sessionId, hints, latest.current.signedIn));
    }
    return () => {
      subscription?.close();
      controller.dispose();
      controllerRef.current = null;
      subscriptionRef.current = null;
    };
    // The session identifies the activation; other inputs are read through `latest`.
  }, [sessionId]);

  // Subscribe (or refresh the token) while signed in with a topic; otherwise stay on polling.
  useEffect(() => {
    const subscription = subscriptionRef.current;
    if (subscription === null) return;
    if (signedIn && accessToken !== null && topic !== null && !terminal) {
      subscription.subscribe(sessionId, topic, accessToken);
    } else {
      subscription.close();
      controllerRef.current?.setRealtimeSubscribed(false);
    }
  }, [sessionId, signedIn, accessToken, topic, terminal]);

  const retry = useCallback(() => controllerRef.current?.requestNow(), []);
  const switchIdentityAfterSave = useCallback(() => {
    rememberIdentity(sessionId, "user");
    controllerRef.current?.switchIdentity("user");
  }, [sessionId]);

  return { view, pollState, announcement, retry, switchIdentityAfterSave };
}
