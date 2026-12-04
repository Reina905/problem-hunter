import { describe, expect, it } from "vitest";

import {
  createRealtimeSubscription,
  type RealtimeChannelLike,
  type RealtimeChannelStatus,
} from "./realtime-subscription.ts";

const SESSION_ID = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const TOPIC = `progress:${SESSION_ID}`;

const STAGES = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
].map((stage) => ({ stage, state: "pending" }));

function validPayload(): unknown {
  return {
    status: "pending",
    currentStageIndex: null,
    activeAgentType: null,
    stages: STAGES,
    sourcesFound: 0,
    sourcesReusedFromCache: 0,
    updatedAt: "2025-01-15T10:00:00.000Z",
  };
}

class FakeChannel implements RealtimeChannelLike {
  message: ((m: { payload: unknown }) => void) | null = null;
  status: ((s: RealtimeChannelStatus) => void) | null = null;
  constructor(readonly topic: string) {}
  on(
    _type: "broadcast",
    _filter: { event: "progress" },
    callback: (m: { payload: unknown }) => void,
  ): RealtimeChannelLike {
    this.message = callback;
    return this;
  }
  subscribe(callback: (s: RealtimeChannelStatus) => void): RealtimeChannelLike {
    this.status = callback;
    return this;
  }
}

function setup() {
  const channels: FakeChannel[] = [];
  const removed: RealtimeChannelLike[] = [];
  const tokens: string[] = [];
  const events: string[] = [];
  const views: unknown[] = [];
  const subscription = createRealtimeSubscription({
    channelFactory: {
      setAuth: (token) => tokens.push(token),
      channel: (topic) => {
        const channel = new FakeChannel(topic);
        channels.push(channel);
        return channel;
      },
      remove: (channel) => removed.push(channel),
    },
    onProgress: (view) => views.push(view),
    onSubscribed: () => events.push("subscribed"),
    onDown: () => events.push("down"),
  });
  return { subscription, channels, removed, tokens, events, views };
}

describe("createRealtimeSubscription", () => {
  it("sets the token and subscribes to the viewed session topic", () => {
    const t = setup();
    expect(t.subscription.subscribe(SESSION_ID, TOPIC, "tok-1")).toBe(true);
    expect(t.tokens).toEqual(["tok-1"]);
    expect(t.channels.map((c) => c.topic)).toEqual([TOPIC]);
  });

  it("refuses a topic of another session or a malformed topic", () => {
    const t = setup();
    const other = "progress:11111111-1111-4111-8111-111111111111";
    expect(t.subscription.subscribe(SESSION_ID, other, "tok")).toBe(false);
    expect(t.subscription.subscribe(SESSION_ID, "progress:*", "tok")).toBe(false);
    expect(t.subscription.subscribe("not-a-uuid", "progress:not-a-uuid", "tok")).toBe(false);
    expect(t.channels).toHaveLength(0);
    expect(t.tokens).toHaveLength(0);
  });

  it("delivers a valid payload and ignores an invalid one", () => {
    const t = setup();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
    t.channels[0]?.message?.({ payload: validPayload() });
    t.channels[0]?.message?.({ payload: { status: "pending" } });
    t.channels[0]?.message?.({ payload: { ...(validPayload() as object), userId: "x" } });
    expect(t.views).toHaveLength(1);
  });

  it("requests a status read on SUBSCRIBED", () => {
    const t = setup();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
    t.channels[0]?.status?.("SUBSCRIBED");
    expect(t.events).toEqual(["subscribed"]);
  });

  it.each(["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"] as const)(
    "hands off to polling on %s and resumes on the next SUBSCRIBED",
    (status) => {
      const t = setup();
      t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
      t.channels[0]?.status?.("SUBSCRIBED");
      t.channels[0]?.status?.(status);
      t.channels[0]?.status?.("SUBSCRIBED");
      expect(t.events).toEqual(["subscribed", "down", "subscribed"]);
    },
  );

  it("sets the refreshed token only while subscribed", () => {
    const t = setup();
    t.subscription.updateToken("early");
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok-1");
    t.subscription.updateToken("tok-2");
    expect(t.tokens).toEqual(["tok-1", "tok-2"]);
  });

  it("does not open a second channel for the same topic", () => {
    const t = setup();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok-1");
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok-2");
    expect(t.channels).toHaveLength(1);
    expect(t.tokens).toEqual(["tok-1", "tok-2"]);
  });

  it("removes the channel on close and ignores its late callbacks", () => {
    const t = setup();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
    const channel = t.channels[0];
    t.subscription.close();
    t.subscription.close();
    expect(t.removed).toEqual([channel]);
    channel?.message?.({ payload: validPayload() });
    channel?.status?.("CLOSED");
    expect(t.views).toHaveLength(0);
    expect(t.events).toHaveLength(0);
  });

  it("can subscribe again after close with a fresh channel", () => {
    const t = setup();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
    t.subscription.close();
    t.subscription.subscribe(SESSION_ID, TOPIC, "tok");
    expect(t.channels).toHaveLength(2);
    t.channels[1]?.status?.("SUBSCRIBED");
    expect(t.events).toEqual(["subscribed"]);
  });
});
