import { describe, expect, it } from "vitest";

import type { ScopeLimits } from "../application/ports/scope-limits-provider.ts";
import type { ResearchCoreSettings } from "../application/settings.ts";
import { makeStaticScopeLimitsProvider } from "./static-scope-limits-provider.ts";

const settingsWith = (scopeLimits: ScopeLimits): ResearchCoreSettings => ({
  anonymousSessionTtlSeconds: 3600,
  userMaxActiveSessions: 5,
  anonymousMaxActiveSessions: 1,
  scopeLimits,
});

const limitsA: ScopeLimits = {
  maxSources: 40,
  maxQueries: 20,
  maxExtractions: 15,
  maxAnalyses: 10,
  maxConcurrency: 3,
};

const limitsB: ScopeLimits = {
  maxSources: 7,
  maxQueries: 6,
  maxExtractions: 5,
  maxAnalyses: 4,
  maxConcurrency: 2,
};

describe("makeStaticScopeLimitsProvider", () => {
  it("returns exactly the five configured limits for standard", () => {
    const limits = makeStaticScopeLimitsProvider(settingsWith(limitsA)).getLimits("standard");

    expect(limits).toEqual(limitsA);
    expect(Object.keys(limits).sort()).toEqual([
      "maxAnalyses",
      "maxConcurrency",
      "maxExtractions",
      "maxQueries",
      "maxSources",
    ]);
  });

  it("holds no fallback values: different settings give different limits", () => {
    const first = makeStaticScopeLimitsProvider(settingsWith(limitsA)).getLimits("standard");
    const second = makeStaticScopeLimitsProvider(settingsWith(limitsB)).getLimits("standard");

    expect(first).toEqual(limitsA);
    expect(second).toEqual(limitsB);
    expect(second).not.toEqual(first);
  });

  it("is not affected by mutation attempts on the returned object", () => {
    const provider = makeStaticScopeLimitsProvider(settingsWith(limitsA));
    const returned = provider.getLimits("standard");

    expect(() => {
      (returned as { maxSources: number }).maxSources = 999;
    }).toThrow(TypeError);
    expect(Object.isFrozen(returned)).toBe(true);
    expect(provider.getLimits("standard")).toEqual(limitsA);
  });

  it("is not affected by later changes to the settings object it was built from", () => {
    const source = { ...limitsA };
    const provider = makeStaticScopeLimitsProvider(settingsWith(source));

    source.maxSources = 1;

    expect(provider.getLimits("standard")).toEqual(limitsA);
  });
});
