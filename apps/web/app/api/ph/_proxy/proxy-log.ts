/**
 * One structured log entry per proxy request (Requirement 38.13).
 * The entry type has no field for a credential, cookie, token, query string, or body.
 */
export interface ProxyLogEntry {
  readonly event: "proxy_request";
  readonly requestId: string;
  /** Allow-listed route name or the constant `"unknown"`, never the raw path segment. */
  readonly route: string;
  readonly status: number;
  readonly durationMs: number;
}

export function makeProxyLogEntry(input: {
  readonly requestId: string;
  readonly route: string | null;
  readonly status: number;
  readonly startedAtMs: number;
  readonly nowMs: number;
}): ProxyLogEntry {
  return {
    event: "proxy_request",
    requestId: input.requestId,
    route: input.route ?? "unknown",
    status: input.status,
    durationMs: Math.max(0, Math.round(input.nowMs - input.startedAtMs)),
  };
}

/** Default sink: one JSON line on stderr. */
export function consoleProxyLog(entry: ProxyLogEntry): void {
  console.error(JSON.stringify(entry));
}
