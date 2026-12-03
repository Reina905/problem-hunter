import type { ProviderErrorCode } from "../../application/provider-error.ts";

/**
 * Total over the HTTP status space actually reachable once createGuardedHttpClient
 * has already intercepted 3xx. Shared by every Adapter so Requirement 7's table
 * exists in exactly one place.
 */
export function classifyHttpFailure(
  status: number,
  headers: Headers,
): { code: ProviderErrorCode; retryAfterSeconds?: number } {
  if (status === 401 || status === 403) return { code: "AUTHENTICATION_FAILED" };
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfter(headers);
    return retryAfterSeconds === undefined
      ? { code: "RATE_LIMITED" }
      : { code: "RATE_LIMITED", retryAfterSeconds };
  }
  if (status === 432 || status === 433) return { code: "QUOTA_EXCEEDED" };
  if (status >= 500 && status <= 599) return { code: "UNAVAILABLE" };
  // 400, 404, 413, 422 and every other unlisted 4xx (including the undocumented 434).
  if (status >= 400 && status <= 499) return { code: "INVALID_REQUEST" };
  // Defensive fallback for a status outside 4xx/5xx; should not occur over HTTPS.
  return { code: "UNAVAILABLE" };
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  // Requirement 7.3 names only the delay-seconds form (digits only).
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}
