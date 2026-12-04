import {
  PROGRESS_TOPIC_PATTERN,
  ProgressViewSchema,
  type ProgressView,
} from "@problem-hunter/contracts";

export type RealtimeChannelStatus = "SUBSCRIBED" | "CHANNEL_ERROR" | "TIMED_OUT" | "CLOSED";

export interface RealtimeChannelLike {
  on(
    type: "broadcast",
    filter: { event: "progress" },
    callback: (message: { payload: unknown }) => void,
  ): RealtimeChannelLike;
  subscribe(callback: (status: RealtimeChannelStatus) => void): RealtimeChannelLike;
}

export interface RealtimeChannelFactory {
  setAuth(token: string): void;
  channel(topic: string): RealtimeChannelLike;
  remove(channel: RealtimeChannelLike): void;
}

export interface RealtimeSubscriptionDeps {
  readonly channelFactory: RealtimeChannelFactory;
  readonly onProgress: (view: ProgressView) => void;
  /** Poll_Controller.requestNow plus setRealtimeSubscribed(true). */
  readonly onSubscribed: () => void;
  /** Poll_Controller.setRealtimeSubscribed(false), which resumes polling. */
  readonly onDown: () => void;
}

export interface RealtimeSubscription {
  /** Returns false, and subscribes to nothing, when the topic is not `progress:<sessionId>`. */
  subscribe(sessionId: string, topic: string, accessToken: string): boolean;
  /** TOKEN_REFRESHED. */
  updateToken(accessToken: string): void;
  /** Unmount, terminal status, or sign-out. */
  close(): void;
}

export function createRealtimeSubscription(deps: RealtimeSubscriptionDeps): RealtimeSubscription {
  let active: { readonly topic: string; readonly channel: RealtimeChannelLike } | null = null;

  function close(): void {
    if (active === null) return;
    const { channel } = active;
    active = null;
    deps.channelFactory.remove(channel);
  }

  return {
    subscribe(sessionId: string, topic: string, accessToken: string): boolean {
      if (!PROGRESS_TOPIC_PATTERN.test(topic) || topic !== `progress:${sessionId.toLowerCase()}`) {
        return false;
      }
      deps.channelFactory.setAuth(accessToken);
      if (active?.topic === topic) return true;
      close();

      const channel = deps.channelFactory.channel(topic);
      const entry = { topic, channel };
      active = entry;
      // Callbacks of a channel that was closed or replaced are ignored.
      const isCurrent = (): boolean => active === entry;

      channel
        .on("broadcast", { event: "progress" }, (message) => {
          if (!isCurrent()) return;
          const parsed = ProgressViewSchema.safeParse(message.payload);
          if (parsed.success) deps.onProgress(parsed.data);
        })
        .subscribe((status) => {
          if (!isCurrent()) return;
          if (status === "SUBSCRIBED") deps.onSubscribed();
          else deps.onDown();
        });
      return true;
    },
    updateToken(accessToken: string): void {
      if (active !== null) deps.channelFactory.setAuth(accessToken);
    },
    close,
  };
}
