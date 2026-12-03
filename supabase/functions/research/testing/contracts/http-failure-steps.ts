import type { ProviderErrorCode } from "../../application/provider-error.ts";
import type { ScriptedStep } from "../fake-http-client.ts";

/** Guarded-client limits used by the Adapter contract tests. */
export const CONTRACT_TIMEOUT_MS = 25;
export const CONTRACT_MAX_RESPONSE_BYTES = 20_000;

/**
 * Scripted Fake_HTTP_Client step that makes an Adapter fail with `code`.
 * `invalidResponseBody` is a fixture the Adapter rejects as malformed;
 * `contentBlockedBody`, when given, is the fixture that yields CONTENT_BLOCKED.
 * Codes an Adapter cannot produce over HTTP (such as INVALID_OUTPUT) throw.
 */
export function failureStep(
  code: ProviderErrorCode,
  bodies: { readonly invalidResponseBody: unknown; readonly contentBlockedBody?: unknown },
): ScriptedStep {
  switch (code) {
    case "AUTHENTICATION_FAILED":
      return { status: 401, json: { error: "unauthorized" } };
    case "RATE_LIMITED":
      return { status: 429, headers: { "retry-after": "7" }, json: { error: "slow down" } };
    case "QUOTA_EXCEEDED":
      return { status: 432, json: { error: "quota" } };
    case "TIMEOUT":
      return { delayMs: CONTRACT_TIMEOUT_MS * 40, json: {} };
    case "NETWORK_ERROR":
      return { networkFailure: new Error("connection reset") };
    case "UNAVAILABLE":
      return { status: 503, json: { error: "unavailable" } };
    case "RESPONSE_TOO_LARGE":
      return { json: { padding: "x".repeat(CONTRACT_MAX_RESPONSE_BYTES * 2) } };
    case "INVALID_RESPONSE":
      return { json: bodies.invalidResponseBody };
    case "INVALID_REQUEST":
      return { status: 400, json: { error: "bad request" } };
    case "CONTENT_BLOCKED":
      if (bodies.contentBlockedBody === undefined) break;
      return { json: bodies.contentBlockedBody };
    default:
      break;
  }
  throw new Error(`No HTTP script produces ${code} for this Adapter`);
}
