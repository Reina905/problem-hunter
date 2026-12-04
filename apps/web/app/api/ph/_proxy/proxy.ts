/**
 * Credential_Proxy request handler (Requirements 38, 9.1, DD1, DD16-DD18, DD24).
 * Pure with respect to its injected dependencies: no module-level state, no
 * Research Engine logic, no provider call, no database access, no secret.
 */
import {
  ApiErrorSchema,
  ResearchCreateClientResponseSchema,
  ResearchCreateResponseSchema,
  type PublicWebEnvResult,
} from "@problem-hunter/contracts";

import { filterQueryParams, lookupProxyRoute, type ProxyRouteSpec } from "./allow-list.ts";
import { clearCookieHeader, readAnonymousCookie, setCookieHeader } from "./anonymous-cookie.ts";
import { makeProxyLogEntry, type ProxyLogEntry } from "./proxy-log.ts";
import { checkSameOrigin } from "./same-origin.ts";
import { forwardUpstream, UPSTREAM_MAX_RESPONSE_BYTES } from "./upstream.ts";

export interface ProxyDeps {
  readonly fetch: typeof fetch;
  readonly env: PublicWebEnvResult;
  readonly now: () => number;
  readonly newRequestId: () => string;
  readonly log: (entry: ProxyLogEntry) => void;
}

/** Fixed ApiError bodies. The proxy never builds an error body from upstream or client text. */
const FIXED_ERRORS = {
  NOT_FOUND: [404, "The requested resource was not found."],
  FORBIDDEN: [403, "This request is not allowed."],
  METHOD_NOT_ALLOWED: [405, "This method is not allowed for this route."],
  VALIDATION_FAILED: [400, "The request is not valid."],
  UNSUPPORTED_MEDIA_TYPE: [415, "The request must be application/json."],
  PAYLOAD_TOO_LARGE: [413, "The request body is too large."],
  AUTHENTICATION_REQUIRED: [401, "Authentication is required."],
  INTERNAL_ERROR: [500, "The service is not available."],
  UPSTREAM_UNAVAILABLE: [502, "The service is temporarily unavailable."],
  UPSTREAM_TIMEOUT: [504, "The service took too long to respond."],
} as const satisfies Record<string, readonly [number, string]>;

type FixedErrorCode = keyof typeof FIXED_ERRORS;

/** Response headers copied from upstream (Requirement 38.10). */
const PASS_THROUGH_HEADERS = [
  "content-type",
  "content-disposition",
  "content-length",
  "retry-after",
  "cache-control",
] as const;

const BEARER_PATTERN = /^Bearer [A-Za-z0-9._~+/=-]{1,4096}$/;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function secure(headers: Headers): Headers {
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function fixedError(code: FixedErrorCode, extra?: Record<string, string>): Response {
  const [status, message] = FIXED_ERRORS[code];
  const headers = secure(new Headers({ "Content-Type": "application/json" }));
  for (const [name, value] of Object.entries(extra ?? {})) headers.set(name, value);
  return new Response(JSON.stringify({ code, message }), { status, headers });
}

function mediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/** Reads the request body with a running byte cap; null when the cap is exceeded. */
async function readBodyCapped(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

type IdentityOutcome =
  { readonly ok: true; readonly headers: Record<string, string> } | { readonly ok: false };

/** Identity header matrix (Requirement 38.7, DD17). */
function buildIdentityHeaders(
  spec: ProxyRouteSpec,
  selector: "user" | "anonymous",
  clientAuthorization: string | null,
  cookie: string | null,
  publishableKey: string,
): IdentityOutcome {
  const wellFormedToken =
    clientAuthorization !== null && BEARER_PATTERN.test(clientAuthorization)
      ? clientAuthorization
      : null;
  const headers: Record<string, string> = { apikey: publishableKey };

  if (spec.identity === "both") {
    if (wellFormedToken !== null) headers["Authorization"] = wellFormedToken;
    if (cookie !== null) headers["x-anonymous-credential"] = cookie;
    return { ok: true, headers };
  }
  if (selector === "user") {
    if (wellFormedToken === null) return { ok: false };
    headers["Authorization"] = wellFormedToken;
    return { ok: true, headers };
  }
  headers["Authorization"] = `Bearer ${publishableKey}`;
  if (cookie !== null) headers["x-anonymous-credential"] = cookie;
  return { ok: true, headers };
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function upstreamErrorCode(bytes: Uint8Array): string | null {
  const parsed = ApiErrorSchema.safeParse(parseJson(bytes));
  return parsed.success ? parsed.data.code : null;
}

function passThrough(upstreamHeaders: Headers, omit: readonly string[] = []): Headers {
  const headers = new Headers();
  for (const name of PASS_THROUGH_HEADERS) {
    if (omit.includes(name)) continue;
    const value = upstreamHeaders.get(name);
    if (value !== null) headers.set(name, value);
  }
  return secure(headers);
}

function relay(status: number, body: Uint8Array, headers: Headers): Response {
  const bodyless = NULL_BODY_STATUSES.has(status);
  return new Response(bodyless ? null : (body as BodyInit), { status, headers });
}

async function process(
  request: Request,
  routeName: string,
  spec: ProxyRouteSpec | null,
  deps: ProxyDeps,
): Promise<Response> {
  // 1. Unknown route.
  if (spec === null) return fixedError("NOT_FOUND");

  // 2. Same-origin.
  if (!checkSameOrigin(request)) return fixedError("FORBIDDEN");

  // 3. Method. OPTIONS and every other method answer 405, with no CORS header.
  if (request.method !== spec.method) {
    return fixedError("METHOD_NOT_ALLOWED", { Allow: spec.method });
  }

  // 4. Identity selector. The local `credential-clear` route has no identity.
  const selectorValue = request.headers.get("x-ph-identity");
  const selector = selectorValue === "user" || selectorValue === "anonymous" ? selectorValue : null;
  if (spec.identity !== "none" && selector === null) return fixedError("VALIDATION_FAILED");

  // 5. Body.
  let body: Uint8Array | null = null;
  if (spec.method === "POST") {
    if (mediaType(request) !== "application/json") return fixedError("UNSUPPORTED_MEDIA_TYPE");
    const bytes = await readBodyCapped(request, spec.maxBodyBytes);
    if (bytes === null) return fixedError("PAYLOAD_TOO_LARGE");
    body = bytes.byteLength > 0 ? bytes : null;
  }

  // 6. Configuration.
  if (!deps.env.ok) return fixedError("INTERNAL_ERROR");
  const { NEXT_PUBLIC_SUPABASE_URL: baseUrl, NEXT_PUBLIC_SUPABASE_ANON_KEY: publishableKey } =
    deps.env.env;

  // 7. Local route.
  if (spec.kind === "local") {
    const headers = secure(new Headers());
    headers.append("Set-Cookie", clearCookieHeader());
    return new Response(null, { status: 204, headers });
  }

  // 8. Upstream request.
  const cookie = readAnonymousCookie(request);
  const identity = buildIdentityHeaders(
    spec,
    selector ?? "anonymous",
    request.headers.get("authorization"),
    cookie,
    publishableKey,
  );
  if (!identity.ok) return fixedError("AUTHENTICATION_REQUIRED");

  const upstreamHeaders: Record<string, string> = { ...identity.headers };
  const contentType = request.headers.get("content-type");
  if (contentType !== null) upstreamHeaders["Content-Type"] = contentType;
  const accept = request.headers.get("accept");
  if (accept !== null) upstreamHeaders["Accept"] = accept;

  const query = filterQueryParams(spec, new URL(request.url).searchParams).toString();
  const url =
    `${baseUrl.replace(/\/+$/, "")}/functions/v1/${routeName}` + (query === "" ? "" : `?${query}`);

  // 9. Upstream response.
  const upstream = await forwardUpstream(
    deps.fetch,
    {
      url,
      method: spec.method,
      headers: upstreamHeaders,
      body,
      kind: spec.kind === "download" ? "download" : "json",
    },
    UPSTREAM_MAX_RESPONSE_BYTES,
  );
  if (!upstream.ok) {
    return fixedError(upstream.failure === "timeout" ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE");
  }
  if (upstream.status < 200 || upstream.status > 599) return fixedError("UPSTREAM_UNAVAILABLE");

  // 10. Post-processing.
  if (routeName === "research-create" && upstream.status === 201) {
    const parsed = ResearchCreateResponseSchema.safeParse(parseJson(upstream.body));
    if (!parsed.success) return fixedError("UPSTREAM_UNAVAILABLE");
    const { anonymousCredential, ...clientShape } = parsed.data;
    const clientBody = ResearchCreateClientResponseSchema.safeParse(clientShape);
    if (!clientBody.success) return fixedError("UPSTREAM_UNAVAILABLE");

    let setCookie: string | null = null;
    if (anonymousCredential !== undefined) {
      if (parsed.data.anonymousExpiresAt === undefined) return fixedError("UPSTREAM_UNAVAILABLE");
      setCookie = setCookieHeader(
        anonymousCredential,
        new Date(parsed.data.anonymousExpiresAt),
        deps.now(),
      );
      if (setCookie === null) return fixedError("UPSTREAM_UNAVAILABLE");
    }
    const headers = passThrough(upstream.headers, ["content-length", "content-type"]);
    headers.set("Content-Type", "application/json");
    if (setCookie !== null) headers.append("Set-Cookie", setCookie);
    return new Response(JSON.stringify(clientBody.data), { status: 201, headers });
  }

  let clear = false;
  if (upstream.status === 401) {
    const code = upstreamErrorCode(upstream.body);
    clear =
      cookie !== null &&
      ((code === "AUTHENTICATION_REQUIRED" && selector === "anonymous") ||
        (code === "ANONYMOUS_ACCESS_EXPIRED" && routeName === "research-save"));
  }

  // 11. Response. An upstream Set-Cookie is never copied.
  const headers = passThrough(upstream.headers);
  if (clear) headers.append("Set-Cookie", clearCookieHeader());
  return relay(upstream.status, upstream.body, headers);
}

export async function handleProxyRequest(
  request: Request,
  routeName: string,
  deps: ProxyDeps,
): Promise<Response> {
  const startedAtMs = deps.now();
  const requestId = deps.newRequestId();
  const spec = lookupProxyRoute(routeName);

  let response: Response;
  try {
    response = await process(request, routeName, spec, deps);
  } catch {
    response = fixedError("INTERNAL_ERROR");
  }

  try {
    deps.log(
      makeProxyLogEntry({
        requestId,
        route: spec === null ? null : routeName,
        status: response.status,
        startedAtMs,
        nowMs: deps.now(),
      }),
    );
  } catch {
    // A failing log sink must not change the response.
  }
  return response;
}
