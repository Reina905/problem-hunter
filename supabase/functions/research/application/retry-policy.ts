import type { FailureCode } from "@problem-hunter/contracts";
import { BudgetExceededError } from "./budget-enforcer.ts";
import { CacheWaitTimeoutError } from "./cache/cache-manager.ts";
import { ProviderError, providerErrorToFailureCode } from "./provider-error.ts";

/** Raised when a stage attempt exceeds its time budget or is aborted by the worker deadline. */
export class StageTimeoutError extends Error {
  constructor() {
    super("Stage attempt exceeded its time budget");
    this.name = "StageTimeoutError";
  }
}

/** Fixed, message-free error code stored on the job and agent run (Requirement 10.6). */
export type StageErrorCode =
  | "STAGE_PROVIDER_ERROR"
  | "STAGE_LIMIT_EXCEEDED"
  | "STAGE_TIMEOUT"
  | "STAGE_INVALID_OUTPUT"
  | "STAGE_INTERNAL_ERROR"
  | "STAGE_CANCELLED";

export interface StageFailureClassification {
  readonly failureCode: FailureCode;
  readonly errorCode: StageErrorCode;
  /** Whether this kind of failure may be retried, before the attempt bound is applied. */
  readonly retryable: boolean;
  /** Present only for a rate-limited Provider_Error that carries a hint. */
  readonly retryAfterSeconds?: number;
}

const ERROR_CODE_BY_FAILURE: Readonly<Record<FailureCode, StageErrorCode>> = {
  provider_error: "STAGE_PROVIDER_ERROR",
  limit_exceeded: "STAGE_LIMIT_EXCEEDED",
  timeout: "STAGE_TIMEOUT",
  invalid_output: "STAGE_INVALID_OUTPUT",
  internal_error: "STAGE_INTERNAL_ERROR",
  // Never produced by a stage failure: a stop comes from the owner, not from classification.
  cancelled: "STAGE_CANCELLED",
};

function errorCodeFor(failureCode: FailureCode): StageErrorCode {
  return ERROR_CODE_BY_FAILURE[failureCode];
}

/**
 * Maps any thrown value to a Failure_Code and a retry decision (Requirement 10.1, 10.3, 10.5).
 * Reads only typed fields; the error message is never copied into the result.
 */
export function classifyStageFailure(error: unknown): StageFailureClassification {
  if (error instanceof ProviderError) {
    const failureCode = providerErrorToFailureCode(error.code);
    return {
      failureCode,
      errorCode: errorCodeFor(failureCode),
      retryable: error.retryable,
      ...(error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: error.retryAfterSeconds }
        : {}),
    };
  }
  if (error instanceof BudgetExceededError) {
    return { failureCode: "limit_exceeded", errorCode: "STAGE_LIMIT_EXCEEDED", retryable: false };
  }
  if (error instanceof CacheWaitTimeoutError || error instanceof StageTimeoutError) {
    return { failureCode: "timeout", errorCode: "STAGE_TIMEOUT", retryable: true };
  }
  // Unexpected errors are retried while attempts remain (Requirement 10.1).
  return { failureCode: "internal_error", errorCode: "STAGE_INTERNAL_ERROR", retryable: true };
}

export interface RetrySettings {
  readonly retryBaseDelaySeconds: number;
  readonly retryMaxDelaySeconds: number;
}

/**
 * Delay before attempt `attempts + 1` (Requirement 10.2): min(max, base * 2^(attempts-1)); a
 * `retryAfterSeconds` hint raises it to at most the maximum.
 */
export function computeRetryDelaySeconds(
  attempts: number,
  settings: RetrySettings,
  retryAfterSeconds?: number,
): number {
  const exponent = Math.max(0, attempts - 1);
  const backoff = Math.min(
    settings.retryMaxDelaySeconds,
    settings.retryBaseDelaySeconds * 2 ** exponent,
  );
  if (retryAfterSeconds === undefined || !Number.isFinite(retryAfterSeconds)) return backoff;
  return Math.min(settings.retryMaxDelaySeconds, Math.max(retryAfterSeconds, backoff));
}

export type RetryDecision =
  | ({ readonly action: "retry"; readonly delaySeconds: number } & StageFailureClassification)
  | ({ readonly action: "fail" } & StageFailureClassification);

/** Retry while the failure is retryable and `attempts` is below `maxAttempts` (Requirement 10.1, 10.4). */
export function decideRetry(
  error: unknown,
  attempts: number,
  maxAttempts: number,
  settings: RetrySettings,
): RetryDecision {
  const classification = classifyStageFailure(error);
  if (classification.retryable && attempts < maxAttempts) {
    return {
      ...classification,
      action: "retry",
      delaySeconds: computeRetryDelaySeconds(attempts, settings, classification.retryAfterSeconds),
    };
  }
  return { ...classification, action: "fail" };
}
