import { describe, expect, it } from "vitest";
import type { ProgressView } from "@problem-hunter/contracts";
import { transition } from "../domain/lifecycle.ts";
import type { Owner } from "../domain/owner.ts";
import { createResearchSession } from "../domain/research-session.ts";
import type { ResearchSession } from "../domain/research-session.ts";
import { makeProgressReporter } from "./progress-reporter.ts";
import type { ProgressLogEntry } from "./progress-reporter.ts";
import type { ProgressState } from "./ports/progress-reporter.ts";

const id = "123e4567-e89b-42d3-a456-426614174000";
const now = new Date("2025-01-01T00:00:00.000Z");
const configuration = { audience: "Freelance designers", region: "Chile", languages: ["es"] };
const user: Owner = { kind: "user", userId: "u1" };

function runningSession(owner: Owner): ResearchSession {
  const created = createResearchSession({ id, owner, configuration, now });
  const result = transition(created, now);
  if (!result.ok) throw new Error("bad transition");
  return result.session;
}

type Failure = "none" | "publish" | "read";

function harness(owner: Owner, failure: Failure = "none") {
  let nowMs = now.getTime();
  let counters = { found: 0, reused: 0 };
  const published: ProgressView[] = [];
  const logs: ProgressLogEntry[] = [];
  const session = runningSession(owner);
  const reporter = makeProgressReporter({
    reader: {
      read: (): Promise<ProgressState | null> => {
        if (failure === "read") return Promise.reject(new Error("secret-value"));
        return Promise.resolve({
          session,
          jobs: [],
          sourcesFound: counters.found,
          sourcesReusedFromCache: counters.reused,
          agentByStage: {},
        });
      },
    },
    publisher: {
      publish: (_id, view) => {
        if (failure === "publish") return Promise.reject(new Error("secret-value"));
        published.push(view);
        return Promise.resolve();
      },
    },
    clock: { now: () => new Date(nowMs) },
    minIntervalMs: 1000,
    log: (entry) => logs.push(entry),
  });
  return {
    reporter,
    published,
    logs,
    tick: (ms: number) => (nowMs += ms),
    setCounters: (found: number, reused: number) => (counters = { found, reused }),
  };
}

describe("makeProgressReporter", () => {
  it("publishes every status change for a registered owner, unthrottled", async () => {
    const h = harness(user);
    await h.reporter.reportStatusChanged(id);
    await h.reporter.reportStatusChanged(id);
    expect(h.published).toHaveLength(2);
    expect(h.published[0]?.status).toBe("audience_research");
  });

  it("publishes nothing for an anonymous owner", async () => {
    const h = harness({ kind: "anonymous", anonymousSessionId: "a1" });
    await h.reporter.reportStatusChanged(id);
    await h.reporter.reportCountersChanged(id);
    expect(h.published).toHaveLength(0);
    expect(h.logs).toHaveLength(0);
  });

  it("publishes counters at most once per interval, measured by the injected clock", async () => {
    const h = harness(user);
    await h.reporter.reportCountersChanged(id);
    h.tick(999);
    await h.reporter.reportCountersChanged(id);
    expect(h.published).toHaveLength(1);
    h.tick(1);
    await h.reporter.reportCountersChanged(id);
    expect(h.published).toHaveLength(2);
  });

  it("carries the latest counters when a publish follows suppressed updates", async () => {
    const h = harness(user);
    h.setCounters(1, 0);
    await h.reporter.reportCountersChanged(id);
    h.setCounters(4, 2);
    h.tick(10);
    await h.reporter.reportCountersChanged(id); // suppressed
    h.setCounters(9, 5);
    h.tick(1000);
    await h.reporter.reportCountersChanged(id);
    expect(h.published.map((v) => [v.sourcesFound, v.sourcesReusedFromCache])).toEqual([
      [1, 0],
      [9, 5],
    ]);
  });

  it("limits counter updates per session independently", async () => {
    const h = harness(user);
    await h.reporter.reportCountersChanged(id);
    await h.reporter.reportCountersChanged("other-session");
    expect(h.published).toHaveLength(2);
  });

  it.each(["publish", "read"] as const)(
    "logs without values and does not throw when %s fails",
    async (failure) => {
      const h = harness(user, failure);
      await expect(h.reporter.reportStatusChanged(id)).resolves.toBeUndefined();
      await expect(h.reporter.reportCountersChanged(id)).resolves.toBeUndefined();
      expect(h.logs).toEqual([
        { event: "progress_publish_failed", operation: "status_changed", sessionId: id },
        { event: "progress_publish_failed", operation: "counters_changed", sessionId: id },
      ]);
      expect(JSON.stringify(h.logs)).not.toContain("secret-value");
    },
  );

  it("does not fail the caller even when the logger throws", async () => {
    const reporter = makeProgressReporter({
      reader: { read: () => Promise.reject(new Error("down")) },
      publisher: { publish: () => Promise.resolve() },
      clock: { now: () => now },
      minIntervalMs: 1000,
      log: () => {
        throw new Error("log down");
      },
    });
    await expect(reporter.reportStatusChanged(id)).resolves.toBeUndefined();
  });
});
