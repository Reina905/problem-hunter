import type { FailureCode } from "@problem-hunter/contracts";

export const PROVIDER_ERROR_CODES = [
  "INVALID_REQUEST",
  "AUTHENTICATION_FAILED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
  "RESPONSE_TOO_LARGE",
  "INVALID_RESPONSE",
  "INVALID_OUTPUT",
  "CONTENT_BLOCKED",
  "UNSAFE_URL",
] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

const RETRYABLE: Readonly<Record<ProviderErrorCode, boolean>> = Object.freeze({
  INVALID_REQUEST: false,
  AUTHENTICATION_FAILED: false,
  RATE_LIMITED: true,
  QUOTA_EXCEEDED: false,
  TIMEOUT: true,
  NETWORK_ERROR: true,
  UNAVAILABLE: true,
  RESPONSE_TOO_LARGE: false,
  INVALID_RESPONSE: false,
  INVALID_OUTPUT: false,
  CONTENT_BLOCKED: false,
  UNSAFE_URL: false,
});

/** One fixed, user-safe sentence per code. Never includes provider details. */
const SAFE_PROVIDER_MESSAGES: Readonly<Record<ProviderErrorCode, string>> = Object.freeze({
  INVALID_REQUEST: "The request to the provider was not valid.",
  AUTHENTICATION_FAILED: "The provider rejected the configured credentials.",
  RATE_LIMITED: "The provider is rate limiting requests.",
  QUOTA_EXCEEDED: "The provider usage quota has been exhausted.",
  TIMEOUT: "The provider did not respond in time.",
  NETWORK_ERROR: "The provider could not be reached.",
  UNAVAILABLE: "The provider is temporarily unavailable.",
  RESPONSE_TOO_LARGE: "The provider response exceeded the allowed size.",
  INVALID_RESPONSE: "The provider returned an unexpected response.",
  INVALID_OUTPUT: "The provider output did not match the expected structure.",
  CONTENT_BLOCKED: "The provider blocked the content for policy reasons.",
  UNSAFE_URL: "The URL is not allowed for provider requests.",
});

/**
 * Thrown by every provider port implementation. `cause` carries internal
 * diagnostics through the native Error `cause` option (non-enumerable) and is
 * never read by any serialization path.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly provider: "gemini" | "groq" | "tavily" | "world-bank";
  readonly operation: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;

  constructor(init: {
    code: ProviderErrorCode;
    provider: ProviderError["provider"];
    operation: string;
    retryAfterSeconds?: number;
    cause?: unknown;
  }) {
    super(
      SAFE_PROVIDER_MESSAGES[init.code],
      init.cause === undefined ? undefined : { cause: init.cause },
    );
    this.name = "ProviderError";
    this.code = init.code;
    this.provider = init.provider;
    this.operation = init.operation;
    this.retryable = RETRYABLE[init.code];
    if (init.code === "RATE_LIMITED" && init.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = init.retryAfterSeconds;
    }
  }
}

/** Total: every provider error code maps to exactly one Research_Core failure code. */
export function providerErrorToFailureCode(code: ProviderErrorCode): FailureCode {
  if (code === "TIMEOUT") return "timeout";
  if (code === "INVALID_OUTPUT") return "invalid_output";
  if (code === "INVALID_REQUEST" || code === "UNSAFE_URL") return "internal_error";
  return "provider_error";
}

/**
 * True when the model answered, but its answer still broke the Output_Schema after the
 * adapter's own repair attempt. Asking again does not help, so a stage that analyzes several
 * independent units discards that one unit and continues instead of failing the research.
 */
export function isMalformedModelOutput(error: unknown): boolean {
  return error instanceof ProviderError && error.code === "INVALID_OUTPUT";
}
