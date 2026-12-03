import { describe, expect, it } from "vitest";
import { BudgetExceededError } from "./budget-enforcer.ts";
import { CacheWaitTimeoutError } from "./cache/cache-manager.ts";
import { PROVIDER_ERROR_CODES, ProviderError, type ProviderErrorCode } from "./provider-error.ts";
import {
  StageTimeoutError,
  classifyStageFailure,
  computeRetryDelaySeconds,
  decideRetry,
} from "./retry-policy.ts";

const settings = { retryBaseDelaySeconds: 10, retryMaxDelaySeconds: 100 };

function providerError(code: ProviderErrorCode, retryAfterSeconds?: number): ProviderError {
  return new ProviderError({
    code,
    provider: "tavily",
    operation: "search",
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  });
}

const RETRYABLE_CODES: readonly ProviderErrorCode[] = [
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
];

describe("classifyStageFailure", () => {
  it.each(PROVIDER_ERROR_CODES)("classifies provider error %s", (code) => {
    const result = classifyStageFailure(providerError(code));
    const expectedFailure =
      code === "TIMEOUT"
        ? "timeout"
        : code === "INVALID_OUTPUT"
          ? "invalid_output"
          : code === "INVALID_REQUEST" || code === "UNSAFE_URL"
            ? "internal_error"
            : "provider_error";
    expect(result.failureCode).toBe(expectedFailure);
    expect(result.retryable).toBe(RETRYABLE_CODES.includes(code));
  });

  it("maps a timeout provider error to STAGE_TIMEOUT and others to their fixed code", () => {
    expect(classifyStageFailure(providerError("TIMEOUT")).errorCode).toBe("STAGE_TIMEOUT");
    expect(classifyStageFailure(providerError("UNAVAILABLE")).errorCode).toBe(
      "STAGE_PROVIDER_ERROR",
    );
    expect(classifyStageFailure(providerError("INVALID_OUTPUT")).errorCode).toBe(
      "STAGE_INVALID_OUTPUT",
    );
  });

  it("carries retryAfterSeconds only for a rate-limited error with a hint", () => {
    expect(classifyStageFailure(providerError("RATE_LIMITED", 42)).retryAfterSeconds).toBe(42);
    expect(classifyStageFailure(providerError("RATE_LIMITED"))).not.toHaveProperty(
      "retryAfterSeconds",
    );
  });

  it("maps a budget refusal to limit_exceeded without retry", () => {
    expect(classifyStageFailure(new BudgetExceededError("maxQueries"))).toEqual({
      failureCode: "limit_exceeded",
      errorCode: "STAGE_LIMIT_EXCEEDED",
      retryable: false,
    });
  });

  it("maps a cache wait timeout and a stage timeout to retryable timeout", () => {
    for (const error of [new CacheWaitTimeoutError("key"), new StageTimeoutError()]) {
      expect(classifyStageFailure(error)).toEqual({
        failureCode: "timeout",
        errorCode: "STAGE_TIMEOUT",
        retryable: true,
      });
    }
  });

  it.each([new Error("boom"), "string", null, undefined, 42])(
    "maps unknown error %s to retryable internal_error",
    (error) => {
      expect(classifyStageFailure(error)).toEqual({
        failureCode: "internal_error",
        errorCode: "STAGE_INTERNAL_ERROR",
        retryable: true,
      });
    },
  );

  it("stores nothing but codes: no message, cause, or provider details", () => {
    const secret = "sk-secret-token";
    const error = new ProviderError({
      code: "UNAVAILABLE",
      provider: "gemini",
      operation: "generate",
      cause: new Error(secret),
    });
    const result = classifyStageFailure(error);
    expect(Object.keys(result).sort()).toEqual(["errorCode", "failureCode", "retryable"]);
    expect(JSON.stringify(result)).not.toContain(secret);
    const unknown = classifyStageFailure(new Error(secret));
    expect(JSON.stringify(unknown)).not.toContain(secret);
  });
});

describe("computeRetryDelaySeconds", () => {
  it("doubles from the base at each attempt and caps at the maximum", () => {
    const delays = [1, 2, 3, 4, 5, 6].map((n) => computeRetryDelaySeconds(n, settings));
    expect(delays).toEqual([10, 20, 40, 80, 100, 100]);
  });

  it("uses the larger of retryAfterSeconds and the computed delay", () => {
    expect(computeRetryDelaySeconds(1, settings, 30)).toBe(30);
    expect(computeRetryDelaySeconds(3, settings, 5)).toBe(40);
  });

  it("caps retryAfterSeconds at the maximum delay", () => {
    expect(computeRetryDelaySeconds(1, settings, 10_000)).toBe(100);
  });

  it("ignores a non-finite hint", () => {
    expect(computeRetryDelaySeconds(2, settings, Number.NaN)).toBe(20);
  });
});

describe("decideRetry", () => {
  it("retries a retryable failure while attempts remain, with the computed delay", () => {
    const decision = decideRetry(providerError("UNAVAILABLE"), 2, 3, settings);
    expect(decision).toMatchObject({
      action: "retry",
      delaySeconds: 20,
      failureCode: "provider_error",
      errorCode: "STAGE_PROVIDER_ERROR",
    });
  });

  it("applies retryAfterSeconds precedence and cap to the retry delay", () => {
    expect(decideRetry(providerError("RATE_LIMITED", 60), 1, 3, settings)).toMatchObject({
      action: "retry",
      delaySeconds: 60,
    });
    expect(decideRetry(providerError("RATE_LIMITED", 9999), 1, 3, settings)).toMatchObject({
      action: "retry",
      delaySeconds: 100,
    });
  });

  it.each(
    PROVIDER_ERROR_CODES.filter((code) => !RETRYABLE_CODES.includes(code)).map((code) => [code]),
  )("fails non-retryable provider error %s without retry", (code) => {
    const decision = decideRetry(providerError(code), 1, 3, settings);
    expect(decision.action).toBe("fail");
  });

  it("fails a budget refusal without retry even with attempts remaining", () => {
    expect(decideRetry(new BudgetExceededError("maxQueries"), 1, 3, settings)).toMatchObject({
      action: "fail",
      failureCode: "limit_exceeded",
    });
  });

  it("retries cache wait timeout, stage timeout, and unknown errors while attempts remain", () => {
    for (const error of [new CacheWaitTimeoutError("k"), new StageTimeoutError()]) {
      expect(decideRetry(error, 1, 3, settings)).toMatchObject({
        action: "retry",
        failureCode: "timeout",
        delaySeconds: 10,
      });
    }
    expect(decideRetry(new Error("x"), 1, 3, settings)).toMatchObject({
      action: "retry",
      failureCode: "internal_error",
    });
  });

  it("fails with the mapped code once attempts are exhausted", () => {
    expect(decideRetry(providerError("RATE_LIMITED", 5), 3, 3, settings)).toMatchObject({
      action: "fail",
      failureCode: "provider_error",
      errorCode: "STAGE_PROVIDER_ERROR",
    });
    expect(decideRetry(new StageTimeoutError(), 3, 3, settings)).toMatchObject({
      action: "fail",
      failureCode: "timeout",
    });
    expect(decideRetry(new Error("x"), 4, 3, settings)).toMatchObject({
      action: "fail",
      failureCode: "internal_error",
    });
  });

  it("does not include a delay on a failure decision", () => {
    expect(decideRetry(new Error("x"), 3, 3, settings)).not.toHaveProperty("delaySeconds");
  });
});
