import { describe, expect, it } from "vitest";
import {
  advanceCheckpoint,
  createAgentRuntime,
  initialCheckpoint,
  loadCheckpoint,
  type RuntimeSettings,
} from "./agent-runtime.ts";
import { CheckpointCorruptError, StageCheckpointSchema } from "./checkpoint-schemas.ts";
import { containsUrlScheme, noUrl, noUrlDeep } from "./no-url.ts";
import { makeLimitationTally } from "./research-limitations.ts";
import { buildHandleMap, resolveHandle } from "./source-handles.ts";
import { z } from "zod";

const settings: RuntimeSettings = {
  agentTimeMarginMs: 1000,
  workerBudgetMs: 10_000,
  stageMaxAttempts: 3,
  providerTimeoutsMs: { llm: 4000, search: 2000, extraction: 3000, economicData: 1000 },
};

function setup(over: { attempt?: number; nowMs?: { v: number }; aborted?: boolean } = {}) {
  const time = over.nowMs ?? { v: 0 };
  const signal = {
    aborted: over.aborted ?? false,
    addEventListener() {},
    removeEventListener() {},
  };
  const runtime = createAgentRuntime({
    settings,
    clock: { now: () => new Date(time.v) },
    abortSignal: signal,
    attempt: over.attempt ?? 1,
    allotment: { queries: 2, extractions: 0, analyses: 1, sources: 5 },
    checkpoint: null,
  });
  return { runtime, time };
}

describe("agent runtime", () => {
  it("refuses an operation when elapsed + timeout + margin exceeds the budget", () => {
    const { runtime, time } = setup();
    expect(runtime.deadlineAllows("analysis")).toBe(true); // 0+4000+1000 <= 10000
    time.v = 5001;
    expect(runtime.deadlineAllows("analysis")).toBe(false);
    expect(runtime.begin("analysis", "analyses")).toEqual({ ok: false, reason: "deadline" });
    expect(runtime.used().analyses).toBe(0);
  });

  it("allows at the exact deadline boundary and refuses one millisecond later", () => {
    const { runtime, time } = setup();
    time.v = 5000; // 5000 + 4000 + 1000 === 10000
    expect(runtime.deadlineAllows("analysis")).toBe(true);
    time.v = 5001;
    expect(runtime.deadlineAllows("analysis")).toBe(false);
    time.v = 4999;
    expect(runtime.deadlineAllows("analysis")).toBe(true);
  });

  it("enforces the allotment and records allotment_exhausted once", () => {
    const { runtime } = setup();
    expect(runtime.begin("search", "queries").ok).toBe(true);
    expect(runtime.begin("search", "queries").ok).toBe(true);
    expect(runtime.begin("search", "queries")).toEqual({
      ok: false,
      reason: "allotment_exhausted",
    });
    expect(runtime.begin("extraction", "extractions").ok).toBe(false);
    expect(runtime.limitations.count("allotment_exhausted")).toBe(1);
  });

  it("starts nothing after abort and throws the reason", () => {
    const { runtime } = setup({ aborted: true });
    expect(() => runtime.begin("search", "queries")).toThrow();
    expect(runtime.used().queries).toBe(0);
  });

  it("truncates on the last attempt and continues otherwise", () => {
    const early = setup({ attempt: 2 }).runtime;
    expect(early.onWorkRemaining()).toEqual({ outcome: "continue", truncated: false });
    const last = setup({ attempt: 3 }).runtime;
    expect(last.onWorkRemaining()).toEqual({ outcome: "completed", truncated: true });
    expect(last.limitations.count("stage_truncated")).toBe(1);
  });

  it("counts discards as items_discarded", () => {
    const { runtime } = setup();
    runtime.discard(2);
    runtime.discard();
    expect(runtime.limitationRecords()).toEqual([{ code: "items_discarded", count: 3 }]);
  });

  it("seeds used from the checkpoint", () => {
    const cp = {
      ...initialCheckpoint("pain_discovery"),
      used: { queries: 2, extractions: 0, analyses: 0, sources: 0 },
    };
    const runtime = createAgentRuntime({
      settings,
      clock: { now: () => new Date(0) },
      abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
      attempt: 2,
      allotment: { queries: 2, extractions: 0, analyses: 1, sources: 5 },
      checkpoint: cp,
    });
    expect(runtime.remaining("queries")).toBe(0);
  });
});

describe("checkpoint helpers", () => {
  it("builds valid initial checkpoints for every stage", () => {
    for (const stage of [
      "audience_research",
      "pain_discovery",
      "pain_validation",
      "market_research",
      "market_gap_analysis",
      "opportunity_generation",
      "opportunity_evaluation",
      "evidence_audit",
    ] as const) {
      expect(StageCheckpointSchema.safeParse(initialCheckpoint(stage)).success).toBe(true);
    }
  });

  it("advances sequence, merges doneKeys, and stays schema-valid", () => {
    const next = advanceCheckpoint(initialCheckpoint("pain_discovery"), 2, {
      used: { queries: 1, extractions: 0, analyses: 0, sources: 3 },
      doneKeys: ["q0", "q0", "q1"],
      cursor: { batchIndex: 1 },
    });
    expect(next.sequence).toBe(1);
    expect(next.attemptsSeen).toBe(2);
    expect(next.doneKeys).toEqual(["q0", "q1"]);
    expect(StageCheckpointSchema.safeParse(next).success).toBe(true);
  });

  it("rejects a stored checkpoint of the wrong stage or shape", async () => {
    const store = (value: unknown) => ({
      load: () => Promise.resolve(value as never),
      save: () => Promise.resolve(),
      markComplete: () => Promise.resolve(),
    });
    await expect(
      loadCheckpoint(store({ stage: "pain_discovery" }), "s", "pain_discovery"),
    ).rejects.toBeInstanceOf(CheckpointCorruptError);
    await expect(
      loadCheckpoint(store(initialCheckpoint("audience_research")), "s", "pain_discovery"),
    ).rejects.toBeInstanceOf(CheckpointCorruptError);
    await expect(loadCheckpoint(store(null), "s", "pain_discovery")).resolves.toBeNull();
  });
});

describe("source handles", () => {
  const sources = [
    { canonicalUrl: "https://b.example/x" },
    { canonicalUrl: "https://a.example/y" },
    { canonicalUrl: "https://b.example/x" },
  ];

  it("assigns handles by ascending canonical URL and resolves only supplied ones", () => {
    const map = buildHandleMap(sources);
    expect(map.handles).toEqual(["S01", "S02"]);
    expect(resolveHandle(map, "S01")?.canonicalUrl).toBe("https://a.example/y");
    expect(map.handleOf("https://b.example/x")).toBe("S02");
    expect(resolveHandle(map, "S03")).toBeUndefined();
    expect(resolveHandle(map, "s01")).toBeUndefined();
    expect(resolveHandle(map, "https://a.example/y")).toBeUndefined();
  });

  it("is stable across runs regardless of input order", () => {
    const first = buildHandleMap(sources);
    const second = buildHandleMap([...sources].reverse());
    for (const url of ["https://a.example/y", "https://b.example/x"]) {
      expect(second.handleOf(url)).toBe(first.handleOf(url));
    }
    expect(second.handles).toEqual(first.handles);
  });

  it("discards and counts an unknown handle", () => {
    const { runtime } = setup();
    const map = buildHandleMap(sources);
    const cited = ["S01", "S99", "forged"];
    const resolved = cited.filter((handle) => {
      const found = resolveHandle(map, handle) !== undefined;
      if (!found) runtime.discard();
      return found;
    });
    expect(resolved).toEqual(["S01"]);
    expect(runtime.limitationRecords()).toEqual([{ code: "items_discarded", count: 2 }]);
  });
});

describe("limitations and noUrl", () => {
  it("orders records by code list and rejects bad counts", () => {
    const tally = makeLimitationTally();
    tally.add("items_discarded", 2);
    tally.add("allotment_exhausted");
    tally.add("no_gap_found", 0);
    expect(tally.toRecords().map((r) => r.code)).toEqual([
      "allotment_exhausted",
      "items_discarded",
    ]);
    expect(() => tally.add("items_discarded", -1)).toThrow(RangeError);
  });

  it("detects URL schemes but not ordinary text", () => {
    expect(containsUrlScheme("see https://x.example")).toBe(true);
    expect(containsUrlScheme("javascript:alert(1)")).toBe(true);
    expect(containsUrlScheme("ftp://host")).toBe(true);
    expect(containsUrlScheme("Note: metadata: fine, 10:30 meeting")).toBe(false);
  });

  it("rejects a URL anywhere in an output", () => {
    const schema = noUrlDeep(
      z
        .object({ title: noUrl(z.string().max(50)), items: z.array(z.object({ t: z.string() })) })
        .strict(),
    );
    expect(schema.safeParse({ title: "ok", items: [{ t: "fine" }] }).success).toBe(true);
    expect(schema.safeParse({ title: "x https://a.b", items: [] }).success).toBe(false);
    expect(schema.safeParse({ title: "ok", items: [{ t: "http://evil" }] }).success).toBe(false);
  });
});
