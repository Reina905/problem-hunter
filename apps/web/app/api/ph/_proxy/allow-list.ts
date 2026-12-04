/**
 * Proxy_Allow_List of the Credential_Proxy (Requirement 38.2, 38.3, 38.5, DD1, DD24).
 * A fixed data table: any route name outside it answers 404 with no upstream call.
 */

export const PROXY_ROUTE_NAMES = [
  "research-create",
  "research-status",
  "research-cancel",
  "research-results",
  "pain-points",
  "pain-point-detail",
  "market-analysis",
  "opportunities",
  "opportunity-detail",
  "evidence",
  "opportunity-audit",
  "research-save",
  "research-delete",
  "research-library",
  "generate-specification",
  "export-kiro-spec",
  "credential-clear",
] as const;

export type ProxyRouteName = (typeof PROXY_ROUTE_NAMES)[number];

export type ProxyMethod = "GET" | "POST";

/**
 * How the identity headers are built (Requirement 38.7):
 * - `selector`: follow `x-ph-identity`.
 * - `both`: `research-save` forwards the token and the cookie whatever the selector.
 * - `none`: answered locally.
 */
export type IdentityRule = "selector" | "both" | "none";

/** `json` and `download` select the upstream timeout (Requirement 38.6). */
export type ProxyRouteKind = "json" | "download" | "local";

export interface ProxyRouteSpec {
  readonly method: ProxyMethod;
  /** Query parameter names that are forwarded. All others are dropped. */
  readonly queryParams: readonly string[];
  /** Maximum request body in bytes. `0` means the route takes no body. */
  readonly maxBodyBytes: number;
  readonly identity: IdentityRule;
  readonly kind: ProxyRouteKind;
}

export const KIB = 1024;
export const RESEARCH_CREATE_MAX_BODY_BYTES = 8 * KIB;
export const DEFAULT_MAX_BODY_BYTES = 1 * KIB;

function getRoute(queryParams: readonly string[]): ProxyRouteSpec {
  return Object.freeze({
    method: "GET",
    queryParams: Object.freeze([...queryParams]),
    maxBodyBytes: 0,
    identity: "selector",
    kind: "json",
  });
}

function postRoute(
  maxBodyBytes: number,
  identity: IdentityRule,
  kind: ProxyRouteKind,
): ProxyRouteSpec {
  return Object.freeze({
    method: "POST",
    queryParams: Object.freeze([]),
    maxBodyBytes,
    identity,
    kind,
  });
}

export const PROXY_ALLOW_LIST: Readonly<Record<ProxyRouteName, ProxyRouteSpec>> = Object.freeze({
  "research-create": postRoute(RESEARCH_CREATE_MAX_BODY_BYTES, "selector", "json"),
  "research-status": getRoute(["id"]),
  "research-results": getRoute(["sessionId"]),
  "pain-points": getRoute(["sessionId"]),
  "pain-point-detail": getRoute(["sessionId", "painPointId"]),
  "market-analysis": getRoute(["sessionId", "painPointId"]),
  opportunities: getRoute(["sessionId", "painPointId"]),
  "opportunity-detail": getRoute(["sessionId", "opportunityId"]),
  evidence: getRoute(["sessionId", "claimId", "painPointId", "opportunityId", "limit", "cursor"]),
  "opportunity-audit": getRoute(["sessionId", "opportunityId"]),
  "research-save": postRoute(DEFAULT_MAX_BODY_BYTES, "both", "json"),
  // Permanent deletion of a finished research; the Edge route accepts a user token only.
  "research-delete": postRoute(DEFAULT_MAX_BODY_BYTES, "selector", "json"),
  // Stops a running research. The session id travels in the JSON body.
  "research-cancel": postRoute(DEFAULT_MAX_BODY_BYTES, "selector", "json"),
  "research-library": getRoute(["limit", "cursor", "saved"]),
  // Returns JSON or a `text/markdown` download, so it gets the download timeout.
  "generate-specification": postRoute(DEFAULT_MAX_BODY_BYTES, "selector", "download"),
  "export-kiro-spec": postRoute(DEFAULT_MAX_BODY_BYTES, "selector", "download"),
  "credential-clear": postRoute(DEFAULT_MAX_BODY_BYTES, "none", "local"),
});

/** Returns the spec for an allow-listed name, or `null` for any other string. */
export function lookupProxyRoute(routeName: string): ProxyRouteSpec | null {
  return Object.prototype.hasOwnProperty.call(PROXY_ALLOW_LIST, routeName)
    ? PROXY_ALLOW_LIST[routeName as ProxyRouteName]
    : null;
}

/**
 * Copies every value of each allowed parameter name, in order, and drops other
 * names (DD24). The Edge_Route stays the authority on repeated or malformed values.
 */
export function filterQueryParams(
  spec: ProxyRouteSpec,
  incoming: URLSearchParams,
): URLSearchParams {
  const forwarded = new URLSearchParams();
  for (const name of spec.queryParams) {
    for (const value of incoming.getAll(name)) forwarded.append(name, value);
  }
  return forwarded;
}
