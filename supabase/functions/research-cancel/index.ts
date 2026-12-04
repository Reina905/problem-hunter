import {
  type AccessTokenVerifier,
  defaultRouteLog,
  errorResponse,
  jsonResponse,
  makeSupabaseAccessTokenVerifier,
  preflightResponse,
  readJsonBody,
  readAllowedOriginsFromEnv,
  readProjectKeysFromEnv,
  resolvePrincipal,
  type RouteLogEntry,
  statusForErrorCode,
} from "../_shared/route-http.ts";
import {
  errorMapper,
  makePipelineComposition,
  type PipelineComposition,
  SAFE_MESSAGES,
} from "../research/mod.ts";

const ROUTE = "research-cancel";
const ALLOWED_METHODS = "POST, OPTIONS";
const MAX_BODY_BYTES = 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResearchCancelOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

/**
 * `POST research-cancel` with `{ "sessionId": "<uuid>" }`: the owner stops a running research. Ownership is
 * checked exactly as in research-status, so a foreign and a missing session both answer 404.
 * Answers the session view; stopping a finished research is a no-op that also answers 200.
 */
export function makeResearchCancelHandler(
  composition: Pick<PipelineComposition, "useCases">,
  options: ResearchCancelOptions,
): (req: Request) => Promise<Response> {
  const origins = options.allowedOrigins;
  function fail(req: Request, code: keyof typeof SAFE_MESSAGES): Response {
    return errorResponse(code, SAFE_MESSAGES[code], statusForErrorCode(code), req, origins);
  }
  async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return preflightResponse(req, origins, ALLOWED_METHODS);
    if (req.method !== "POST") {
      return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported.", 405, req, origins, {
        Allow: ALLOWED_METHODS,
      });
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === "unsupported_media_type") return fail(req, "UNSUPPORTED_MEDIA_TYPE");
      if (body.reason === "too_large") return fail(req, "PAYLOAD_TOO_LARGE");
      return fail(req, "VALIDATION_FAILED");
    }
    const value = body.value as { readonly sessionId?: unknown } | null;
    const sessionId = typeof value === "object" && value !== null ? value.sessionId : undefined;
    if (typeof sessionId !== "string" || !UUID_PATTERN.test(sessionId)) {
      return fail(req, "VALIDATION_FAILED");
    }
    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    try {
      const result = await composition.useCases.cancelResearchSession(
        sessionId,
        resolved.principal,
      );
      return jsonResponse({ session: result.session, outcome: result.outcome }, 200, req, origins);
    } catch (error) {
      const apiError = errorMapper(error);
      return errorResponse(
        apiError.code,
        apiError.message,
        statusForErrorCode(apiError.code),
        req,
        origins,
      );
    }
  }
  return async function handler(req: Request): Promise<Response> {
    const requestId = options.newRequestId();
    const startedAt = options.now();
    let response: Response;
    try {
      response = await handle(req);
    } catch {
      response = fail(req, "INTERNAL_ERROR");
    }
    try {
      options.log({
        event: "route_request",
        requestId,
        route: ROUTE,
        status: response.status,
        durationMs: options.now() - startedAt,
      });
    } catch {
      // Logging must never fail the request.
    }
    return response;
  };
}

if (import.meta.main) {
  let cached: ((req: Request) => Promise<Response>) | null = null;
  const build = (): ((req: Request) => Promise<Response>) => {
    const env = Deno.env.toObject();
    const composition = makePipelineComposition(env, fetch);
    return makeResearchCancelHandler(composition, {
      allowedOrigins: readAllowedOriginsFromEnv(),
      projectKeys: readProjectKeysFromEnv(env),
      verifyAccessToken: makeSupabaseAccessTokenVerifier({
        supabaseUrl: env.SUPABASE_URL ?? "",
        apiKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
      }),
      log: defaultRouteLog,
      newRequestId: () => crypto.randomUUID(),
      now: () => Date.now(),
    });
  };
  Deno.serve((req) => {
    try {
      cached ??= build();
    } catch {
      // Configuration failure: fixed body, no names or values.
      return new Response(
        JSON.stringify({ code: "INTERNAL_ERROR", message: SAFE_MESSAGES.INTERNAL_ERROR }),
        {
          status: 500,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        },
      );
    }
    return cached(req);
  });
}
