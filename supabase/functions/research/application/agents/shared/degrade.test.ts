import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "../../budget-enforcer.ts";
import { ProviderError, type ProviderErrorCode } from "../../provider-error.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { createAgentRuntime, emptyUsage, type AgentRuntime } from "./agent-runtime.ts";
import {
  degradeAnalysis,
  isBudgetRefusal,
  onExtractionFailure,
  onSearchFailure,
} from "./degrade.ts";

const SETTINGS = {
  agentTimeMarginMs: 1000,
  workerBudgetMs: 100_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  stageMaxAttempts: 3,
};

function runtimeAt(attempt: number): AgentRuntime {
  return createAgentRuntime({
    settings: SETTINGS,
    clock: new FixedClock(),
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt,
    allotment: { queries: 6, extractions: 6, analyses: 3, sources: 12 },
    checkpoint: null,
  });
}

const provider = (code: ProviderErrorCode) =>
  new ProviderError({ code, provider: "gemini", operation: "generate" });
const budget = () => new BudgetExceededError("maxExtractions");
const codes = (runtime: AgentRuntime) => runtime.limitationRecords().map((r) => r.code);

describe("isBudgetRefusal", () => {
  it("is true only for a refused reservation", () => {
    expect(isBudgetRefusal(budget())).toBe(true);
    expect(isBudgetRefusal(provider("UNAVAILABLE"))).toBe(false);
    expect(isBudgetRefusal(new Error("x"))).toBe(false);
    expect(isBudgetRefusal(undefined)).toBe(false);
  });
});

describe("degradeAnalysis", () => {
  it("skips a malformed answer on every attempt, because asking again breaks the same rules", () => {
    for (const attempt of [1, 2, 3]) {
      const runtime = runtimeAt(attempt);
      expect(degradeAnalysis(provider("INVALID_OUTPUT"), runtime)).toBe("skip");
      expect(codes(runtime)).toEqual(["items_discarded"]);
    }
  });

  it("stops on a refused budget and records allotment_exhausted once", () => {
    const runtime = runtimeAt(1);
    expect(degradeAnalysis(budget(), runtime)).toBe("stop");
    expect(degradeAnalysis(budget(), runtime)).toBe("stop");
    expect(runtime.limitationRecords()).toEqual([{ code: "allotment_exhausted", count: 1 }]);
  });

  it.each(["UNAVAILABLE", "RATE_LIMITED", "TIMEOUT", "NETWORK_ERROR"] as const)(
    "retries a %s outage until the last attempt, then stops and records stage_truncated",
    (code) => {
      expect(degradeAnalysis(provider(code), runtimeAt(1))).toBeNull();
      expect(degradeAnalysis(provider(code), runtimeAt(2))).toBeNull();
      const last = runtimeAt(3);
      expect(degradeAnalysis(provider(code), last)).toBe("stop");
      expect(codes(last)).toEqual(["stage_truncated"]);
    },
  );

  it.each(["AUTHENTICATION_FAILED", "QUOTA_EXCEEDED"] as const)(
    "never hides a permanent %s failure, even on the last attempt",
    (code) => {
      expect(degradeAnalysis(provider(code), runtimeAt(3))).toBeNull();
    },
  );

  it("never hides an unexpected error", () => {
    expect(degradeAnalysis(new Error("boom"), runtimeAt(3))).toBeNull();
    expect(degradeAnalysis("boom", runtimeAt(3))).toBeNull();
  });
});

describe("onExtractionFailure", () => {
  it.each(["CONTENT_BLOCKED", "UNSAFE_URL"] as const)("skips a page that fails with %s", (code) => {
    const runtime = runtimeAt(1);
    expect(onExtractionFailure(provider(code), runtime)).toBe("skip");
    expect(runtime.limitationRecords()).toEqual([]);
  });

  it("stops on a refused budget", () => {
    const runtime = runtimeAt(1);
    expect(onExtractionFailure(budget(), runtime)).toBe("stop");
    expect(codes(runtime)).toEqual(["allotment_exhausted"]);
  });

  it("rethrows an outage until the last attempt, then stops", () => {
    const outage = provider("UNAVAILABLE");
    expect(() => onExtractionFailure(outage, runtimeAt(1))).toThrow(outage);
    expect(onExtractionFailure(outage, runtimeAt(3))).toBe("stop");
  });

  it("rethrows anything else", () => {
    const failure = provider("AUTHENTICATION_FAILED");
    expect(() => onExtractionFailure(failure, runtimeAt(3))).toThrow(failure);
  });
});

describe("onSearchFailure", () => {
  it("returns on a refused budget and records allotment_exhausted", () => {
    const runtime = runtimeAt(1);
    expect(() => onSearchFailure(budget(), runtime)).not.toThrow();
    expect(codes(runtime)).toEqual(["allotment_exhausted"]);
  });

  it("rethrows an outage until the last attempt, then returns with stage_truncated", () => {
    const outage = provider("TIMEOUT");
    expect(() => onSearchFailure(outage, runtimeAt(2))).toThrow(outage);
    const last = runtimeAt(3);
    expect(() => onSearchFailure(outage, last)).not.toThrow();
    expect(codes(last)).toEqual(["stage_truncated"]);
  });

  it("rethrows a failure that is neither a refused budget nor an outage", () => {
    const failure = provider("INVALID_REQUEST");
    expect(() => onSearchFailure(failure, runtimeAt(3))).toThrow(failure);
  });
});

describe("emptyUsage", () => {
  it("starts every counter at zero", () => {
    expect(emptyUsage()).toEqual({ queries: 0, extractions: 0, analyses: 0, sources: 0 });
  });
});
