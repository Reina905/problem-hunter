/**
 * HTTP plumbing shared by the user-facing research routes: CORS (same rule as `health`),
 * controlled JSON responses, bounded body reading, credential extraction, Auth token
 * verification, and credential-free request logging. It holds no business logic.
 */

const ALLOWED_HEADERS =
  "authorization, content-type, apikey, x-client-info, x-anonymous-credential";

/** Maximum accepted length of the anonymous credential header. */
const MAX_CREDENTIAL_LENGTH = 256;
/** Maximum accepted length of a bearer token. */
const MAX_TOKEN_LENGTH = 4096;

/** HTTP status of each controlled `ApiError` code. Unknown codes are internal errors. */
const STATUS_BY_CODE: Readonly<Record<string, number>> = {
  VALIDATION_FAILED: 400,
  AUTHENTICATION_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_TRANSITION: 409,
  LIMIT_EXCEEDED: 429,
  INTERNAL_ERROR: 500,
};

export function statusForErrorCode(code: string): number {
  return STATUS_BY_CODE[code] ?? 500;
}

/** Parses ALLOWED_ORIGINS. Wildcards are never honored: CORS is not authorization. */
export function parseAllowedOrigins(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*");
}

export function readAllowedOriginsFromEnv(): readonly string[] {
  try {
    return parseAllowedOrigins(Deno.env.get("ALLOWED_ORIGINS"));
  } catch {
    // Fail closed: no origin is allowed when the environment cannot be read.
    return [];
  }
}

function corsHeaders(req: Request, allowedOrigins: readonly string[]): Record<string, string> {
  const origin = req.headers.get("origin");
  const headers: Record<string, string> = { Vary: "Origin" };
  if (origin !== null && allowedOrigins.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

export function jsonResponse(
  body: unknown,
  status: number,
  req: Request,
  allowedOrigins: readonly string[],
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders(req, allowedOrigins),
      ...extraHeaders,
    },
  });
}

export function preflightResponse(
  req: Request,
  allowedOrigins: readonly string[],
  allowedMethods: string,
): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(req, allowedOrigins),
      "Access-Control-Allow-Methods": allowedMethods,
      "Access-Control-Allow-Headers": ALLOWED_HEADERS,
      "Access-Control-Max-Age": "600",
    },
  });
}

/** A controlled error body: a code and a fixed, user-safe message only. */
export function errorResponse(
  code: string,
  message: string,
  status: number,
  req: Request,
  allowedOrigins: readonly string[],
  extraHeaders: Record<string, string> = {},
): Response {
  return jsonResponse({ code, message }, status, req, allowedOrigins, extraHeaders);
}

export type BodyReadResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "unsupported_media_type" | "too_large" | "malformed" };

/**
 * Reads a JSON body with a hard byte cap. The declared length is checked first, then the
 * stream is read and abandoned as soon as the running size exceeds the cap, so an
 * understated Content-Length cannot bypass the limit.
 */
export async function readJsonBody(req: Request, maxBytes: number): Promise<BodyReadResult> {
  const contentType = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return { ok: false, reason: "unsupported_media_type" };
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) return { ok: false, reason: "malformed" };
    if (length > maxBytes) return { ok: false, reason: "too_large" };
  }
  if (req.body === null) return { ok: false, reason: "malformed" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

/**
 * Verifies a Supabase Auth access token and returns the user identifier, or null when the
 * token is not valid. Throws only for an infrastructure failure.
 */
export type AccessTokenVerifier = (token: string) => Promise<string | null>;

/**
 * Verifies the token through the Auth service (`GET /auth/v1/user`). The Auth service, not
 * this code, decides validity; the token is never decoded or trusted locally.
 */
export function makeSupabaseAccessTokenVerifier(options: {
  readonly supabaseUrl: string;
  readonly apiKey: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}): AccessTokenVerifier {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `${options.supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`;
  return async (token) => {
    const response = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, apikey: options.apiKey },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Auth service unavailable");
    }
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return null;
    const id = (body as { id?: unknown }).id;
    return typeof id === "string" && id.length > 0 ? id : null;
  };
}

const encoder = new TextEncoder();

/**
 * Constant-time equality of a presented token with the configured project keys. Every
 * configured key is compared over the longer byte length, so timing reveals neither where
 * a mismatch occurs nor a key's length. An empty configured key never matches.
 */
export function isProjectKey(token: string, projectKeys: readonly string[]): boolean {
  const presented = encoder.encode(token);
  let matched = false;
  for (const key of projectKeys) {
    const configured = encoder.encode(key);
    const length = Math.max(presented.length, configured.length);
    let difference = presented.length ^ configured.length;
    for (let index = 0; index < length; index += 1) {
      difference |= (presented[index] ?? 0) ^ (configured[index] ?? 0);
    }
    if (difference === 0 && configured.length > 0) matched = true;
  }
  return matched;
}

/** Reads the project anon and publishable keys the platform injects into the function. */
export function readProjectKeysFromEnv(env: Record<string, string | undefined>): string[] {
  return [env.SUPABASE_ANON_KEY, env.SUPABASE_PUBLISHABLE_KEY].filter(
    (key): key is string => typeof key === "string" && key.length > 0,
  );
}

export type RoutePrincipal =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "anonymous"; readonly anonymousCredential?: string };

export type PrincipalResult =
  | { readonly ok: true; readonly principal: RoutePrincipal }
  | { readonly ok: false; readonly reason: "unauthenticated" | "failure" };

/**
 * Builds the caller identity from verified credentials only: an Auth access token in the
 * `Authorization` header, or the anonymous credential in `x-anonymous-credential`. Neither
 * the body nor the URL is ever consulted. A Bearer token equal to the project anon or
 * publishable key is not a user token: anonymous visitors send it as their API key, so it
 * yields an anonymous identity (the credential header still decides ownership). Any other
 * token that does not verify never degrades to an anonymous identity.
 */
export async function resolvePrincipal(
  req: Request,
  verifyAccessToken: AccessTokenVerifier,
  projectKeys: readonly string[] = [],
): Promise<PrincipalResult> {
  const authorization = req.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    if (match === null || (match[1] ?? "").length > MAX_TOKEN_LENGTH) {
      return { ok: false, reason: "unauthenticated" };
    }
    const token = match[1] ?? "";
    if (!isProjectKey(token, projectKeys)) {
      try {
        const userId = await verifyAccessToken(token);
        return userId === null
          ? { ok: false, reason: "unauthenticated" }
          : { ok: true, principal: { kind: "user", userId } };
      } catch {
        return { ok: false, reason: "failure" };
      }
    }
  }
  const credential = req.headers.get("x-anonymous-credential");
  if (credential === null) return { ok: true, principal: { kind: "anonymous" } };
  if (credential.length === 0 || credential.length > MAX_CREDENTIAL_LENGTH) {
    return { ok: false, reason: "unauthenticated" };
  }
  return { ok: true, principal: { kind: "anonymous", anonymousCredential: credential } };
}

/** Response headers a browser may read on download and limit responses. */
export const EXPOSED_HEADERS = "Content-Disposition, Retry-After";

/** Status of the codes the application spec adds; every other code falls back. */
const APPLICATION_STATUS_BY_CODE: Readonly<Record<string, number>> = {
  RESEARCH_NOT_COMPLETE: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  METHOD_NOT_ALLOWED: 405,
  ANONYMOUS_ACCESS_EXPIRED: 401,
  ALREADY_SAVED: 409,
};

export function statusForApplicationErrorCode(code: string): number {
  return Object.hasOwn(APPLICATION_STATUS_BY_CODE, code)
    ? (APPLICATION_STATUS_BY_CODE[code] as number)
    : statusForErrorCode(code);
}

/**
 * A binary document response with the same CORS rule as `jsonResponse` (allow-listed origins
 * only, never a wildcard) plus the headers a browser needs to save the download. `filename`
 * must be a generated safe name (`<slug>.md` or `<slug>.zip`).
 */
export function binaryResponse(
  body: Uint8Array,
  contentType: string,
  filename: string,
  req: Request,
  allowedOrigins: readonly string[],
  extraHeaders: Record<string, string> = {},
): Response {
  const origin = req.headers.get("origin");
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
    "Access-Control-Expose-Headers": EXPOSED_HEADERS,
  };
  if (origin !== null && allowedOrigins.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return new Response(body as BodyInit, { status: 200, headers: { ...headers, ...extraHeaders } });
}

/** One structured log entry per request. Never carries credentials, topics, or bodies. */
export interface RouteLogEntry {
  readonly event: "route_request";
  readonly requestId: string;
  readonly route: string;
  readonly status: number;
  readonly durationMs: number;
}

export function defaultRouteLog(entry: RouteLogEntry): void {
  console.error(JSON.stringify(entry));
}
