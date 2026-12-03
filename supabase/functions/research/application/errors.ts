import { ApiErrorSchema, type ApiError } from "@problem-hunter/contracts";

export const ERROR_CODES = [
  "VALIDATION_FAILED",
  "AUTHENTICATION_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_TRANSITION",
  "LIMIT_EXCEEDED",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Fixed, user-safe messages. The only source of text returned to callers. */
export const SAFE_MESSAGES: Readonly<Record<ErrorCode, string>> = Object.freeze({
  VALIDATION_FAILED: "The request could not be validated.",
  AUTHENTICATION_REQUIRED: "Authentication is required for this action.",
  FORBIDDEN: "You are not allowed to perform this action.",
  NOT_FOUND: "The requested research session was not found.",
  INVALID_TRANSITION: "This research session cannot change to the requested state.",
  LIMIT_EXCEEDED: "You have reached the maximum number of active research sessions.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
});

/**
 * Expected application failure. `cause` carries internal diagnostics only; it
 * is stored through the native Error `cause` (non-enumerable) and is never
 * read by `errorMapper`, so it is never serialized.
 */
export class ApplicationError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, cause?: unknown) {
    super(SAFE_MESSAGES[code], cause === undefined ? undefined : { cause });
    this.name = "ApplicationError";
    this.code = code;
  }
}

function toApiError(code: ErrorCode): ApiError {
  return ApiErrorSchema.parse({ code, message: SAFE_MESSAGES[code] });
}

/**
 * Total: any thrown value maps to a valid ApiError. Reads only the fixed
 * message table, never `error.message` or `error.cause`.
 */
export function errorMapper(error: unknown): ApiError {
  if (error instanceof ApplicationError && ERROR_CODES.includes(error.code)) {
    return toApiError(error.code);
  }
  return toApiError("INTERNAL_ERROR");
}
