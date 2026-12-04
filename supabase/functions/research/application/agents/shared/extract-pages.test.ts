import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "../../budget-enforcer.ts";
import { ProviderError, type ProviderErrorCode } from "../../provider-error.ts";
import type { StageServices } from "../../ports/stage-handler.ts";
import { makeConcurrencyLimiter } from "../../concurrency-limiter.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { createAgentRuntime, type AgentRuntime } from "./agent-runtime.ts";
import { extractPages, isKnownUnextractable } from "./extract-pages.ts";

const SETTINGS = {
  agentTimeMarginMs: 1000,
  workerBudgetMs: 100_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  stageMaxAttempts: 3,
};

function runtimeWith(extractions: number, attempt = 1): AgentRuntime {
  return createAgentRuntime({
    settings: SETTINGS,
    clock: new FixedClock(),
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt,
    allotment: { queries: 6, extractions, analyses: 3, sources: 12 },
    checkpoint: null,
  });
}

const urls = (count: number) => Array.from({ length: count }, (_, i) => `https://e.example/${i}`);
const provider = (code: ProviderErrorCode) =>
  new ProviderError({ code, provider: "tavily", operation: "extract" });

/** Services whose extraction answers per URL and records the peak number of reads in flight. */
function services(
  answer: (url: string) => Promise<{ text: string }>,
  width: number,
): { services: Pick<StageServices, "extraction" | "concurrencyLimiter">; peak: () => number } {
  let inFlight = 0;
  let peak = 0;
  return {
    peak: () => peak,
    services: {
      concurrencyLimiter: makeConcurrencyLimiter(width),
      extraction: {
        extract: async (request) => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          try {
            const { text } = await answer(request.url);
            return {
              url: request.url,
              host: "e.example",
              text,
              contentHash: "h",
              truncated: false,
              provider: "tavily",
              extractedAt: "2026-01-01T00:00:00.000Z",
            };
          } finally {
            inFlight -= 1;
          }
        },
      },
    },
  };
}

const later = (text: string) =>
  new Promise<{ text: string }>((r) => setTimeout(() => r({ text }), 5));

describe("extractPages", () => {
  it("reads every page, a wave at a time, and reports each text", async () => {
    const rig = services((url) => later(`text of ${url}`), 3);
    const read = new Map<string, string>();
    const result = await extractPages({
      services: rig.services,
      runtime: runtimeWith(6),
      urls: urls(6),
      width: 3,
      onRead: (url, text) => read.set(url, text),
    });
    expect(result).toEqual({ stoppedByDeadline: false });
    expect([...read.keys()]).toEqual(urls(6));
    expect(rig.peak()).toBe(3);
  });

  it("never reads more pages at once than the width", async () => {
    const rig = services((url) => later(url), 2);
    await extractPages({
      services: rig.services,
      runtime: runtimeWith(8),
      urls: urls(8),
      width: 2,
    });
    expect(rig.peak()).toBeLessThanOrEqual(2);
  });

  it("spends only the stage allotment and reads no more pages than it allows", async () => {
    const rig = services((url) => later(url), 3);
    const runtime = runtimeWith(2);
    const read: string[] = [];
    await extractPages({
      services: rig.services,
      runtime,
      urls: urls(6),
      width: 3,
      onRead: (url) => read.push(url),
    });
    expect(read).toEqual(urls(2));
    expect(runtime.used().extractions).toBe(2);
    expect(runtime.limitationRecords().map((r) => r.code)).toContain("allotment_exhausted");
  });

  it("skips a page that cannot be read and keeps the others", async () => {
    const rig = services((url) => {
      if (url.endsWith("/1")) return Promise.reject(provider("CONTENT_BLOCKED"));
      return later(url);
    }, 3);
    const read: string[] = [];
    const result = await extractPages({
      services: rig.services,
      runtime: runtimeWith(6),
      urls: urls(4),
      width: 3,
      onRead: (url) => read.push(url),
    });
    expect(result.stoppedByDeadline).toBe(false);
    expect(read).toEqual(["https://e.example/0", "https://e.example/2", "https://e.example/3"]);
  });

  it("stops reading when the session budget refuses, and keeps the pages already read", async () => {
    const rig = services((url) => {
      if (url.endsWith("/3")) return Promise.reject(new BudgetExceededError("maxExtractions"));
      return later(url);
    }, 3);
    const runtime = runtimeWith(6);
    const read: string[] = [];
    await extractPages({
      services: rig.services,
      runtime,
      urls: urls(9),
      width: 3,
      onRead: (url) => read.push(url),
    });
    // The first wave (0-2) is kept; the wave holding the refused page (3-5) ends the reading.
    expect(read).toEqual(expect.arrayContaining(urls(3)));
    expect(read).not.toContain("https://e.example/6");
    expect(runtime.limitationRecords().map((r) => r.code)).toContain("allotment_exhausted");
  });

  it("rethrows a provider outage on an early attempt so the stage retries", async () => {
    const rig = services(() => Promise.reject(provider("UNAVAILABLE")), 3);
    await expect(
      extractPages({
        services: rig.services,
        runtime: runtimeWith(6, 1),
        urls: urls(3),
        width: 3,
      }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("stops with stage_truncated on a provider outage on the last attempt", async () => {
    const rig = services(() => Promise.reject(provider("UNAVAILABLE")), 3);
    const runtime = runtimeWith(6, 3);
    const result = await extractPages({
      services: rig.services,
      runtime,
      urls: urls(6),
      width: 3,
    });
    expect(result.stoppedByDeadline).toBe(false);
    expect(runtime.limitationRecords().map((r) => r.code)).toContain("stage_truncated");
  });

  it("reports the worker time guard instead of starting a page it cannot finish", async () => {
    const rig = services((url) => later(url), 3);
    const tight = createAgentRuntime({
      settings: { ...SETTINGS, workerBudgetMs: 1000 },
      clock: new FixedClock(),
      abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
      attempt: 1,
      allotment: { queries: 6, extractions: 6, analyses: 3, sources: 12 },
      checkpoint: null,
    });
    const read: string[] = [];
    const result = await extractPages({
      services: rig.services,
      runtime: tight,
      urls: urls(3),
      width: 3,
      onRead: (url) => read.push(url),
    });
    expect(result).toEqual({ stoppedByDeadline: true });
    expect(read).toEqual([]);
  });

  it("does nothing for an empty list", async () => {
    const rig = services(() => later(""), 3);
    const result = await extractPages({
      services: rig.services,
      runtime: runtimeWith(6),
      urls: [],
      width: 3,
    });
    expect(result).toEqual({ stoppedByDeadline: false });
  });
  it("skips sites that are never extractable without spending the allotment", async () => {
    const asked: string[] = [];
    const rig = services((url) => {
      asked.push(url);
      return later(`text of ${url}`);
    }, 3);
    const runtime = runtimeWith(2);
    const read: string[] = [];
    await extractPages({
      services: rig.services,
      runtime,
      urls: [
        "https://www.reddit.com/r/freelance/comments/a/b",
        "https://old.reddit.com/r/x/comments/c/d",
        "https://stackoverflow.com/questions/1/q",
        "https://www.trustpilot.com/review/example.com",
        "https://www.quora.com/How-do-I-get-work",
        "https://news.ycombinator.com/item?id=1",
      ],
      width: 3,
      onRead: (url) => read.push(url),
    });
    expect(asked).toEqual([
      "https://www.quora.com/How-do-I-get-work",
      "https://news.ycombinator.com/item?id=1",
    ]);
    expect(read).toEqual(asked);
    expect(runtime.used().extractions).toBe(2);
    expect(runtime.limitations.count("allotment_exhausted")).toBe(0);
  });
});

describe("isKnownUnextractable", () => {
  it("matches the site and its subdomains only", () => {
    expect(isKnownUnextractable("https://reddit.com/r/a")).toBe(true);
    expect(isKnownUnextractable("https://www.reddit.com/r/a")).toBe(true);
    expect(isKnownUnextractable("https://WWW.Reddit.com/r/a")).toBe(true);
    expect(isKnownUnextractable("https://stackoverflow.com/q/1")).toBe(true);
    expect(isKnownUnextractable("https://notreddit.com/r/a")).toBe(false);
    expect(isKnownUnextractable("https://reddit.com.evil.io/r/a")).toBe(false);
    expect(isKnownUnextractable("https://example.com/reddit.com")).toBe(false);
    expect(isKnownUnextractable("https://news.ycombinator.com/item?id=1")).toBe(false);
  });
  it("leaves an unparsable URL to the extraction guard", () => {
    expect(isKnownUnextractable("not a url")).toBe(false);
  });
});
