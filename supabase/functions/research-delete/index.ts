import {
  ResearchDeleteRequestSchema,
  ResearchDeleteResponseSchema,
} from "@problem-hunter/contracts";
import {
  type AccessTokenVerifier,
  defaultRouteLog,
  errorResponse,
  jsonResponse,
  makeSupabaseAccessTokenVerifier,
  preflightResponse,
  readAllowedOriginsFromEnv,
  readJsonBody,
  readProjectKeysFromEnv,
  resolvePrincipal,
  type RouteLogEntry,
  statusForApplicationErrorCode,
} from "../_shared/route-http.ts";
import {
  type ApplicationComposition,
  errorMapper,
  makeApplicationComposition,
  SAFE_MESSAGES,
} from "../research/mod.ts";

const ROUTE = "research-delete";
const ALLOWED_METHODS = "POST, OPTIONS";
/** Request body cap (Requirement 23.1). */
export const MAX_BODY_BYTES = 1024;

export interface ResearchDeleteOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

export function makeResearchDeleteHandler(
  composition: Pick<ApplicationComposition, "deleteResearchSession">,
  options: ResearchDeleteOptions,
): (req: Request) => Promise<Response> {
  const origins = options.allowedOrigins;

  function fail(req: Request, code: keyof typeof SAFE_MESSAGES): Response {
    return errorResponse(
      code,
      SAFE_MESSAGES[code],
      statusForApplicationErrorCode(code),
      req,
      origins,
    );
  }

  async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return preflightResponse(req, origins, ALLOWED_METHODS);
    if (req.method !== "POST") {
      return errorResponse("METHOD_NOT_ALLOWED", "Only POST is supported.", 405, req, origins, {
        Allow: ALLOWED_METHODS,
      });
    }

    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    const principal = resolved.principal;
    // Only a verified user may delete.
    if (principal.kind !== "user") return fail(req, "AUTHENTICATION_REQUIRED");

    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === "unsupported_media_type") return fail(req, "UNSUPPORTED_MEDIA_TYPE");
      if (body.reason === "too_large") return fail(req, "PAYLOAD_TOO_LARGE");
      return fail(req, "VALIDATION_FAILED");
    }
    const parsed = ResearchDeleteRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(req, "VALIDATION_FAILED");
    try {
      // The owner is the verified token's user; the body only names the session.
      const result = await composition.deleteResearchSession(parsed.data.sessionId, principal);
      const payload = ResearchDeleteResponseSchema.safeParse(result);
      if (!payload.success) return fail(req, "INTERNAL_ERROR");
      return jsonResponse(payload.data, 200, req, origins);
    } catch (error) {
      const apiError = errorMapper(error);
      return errorResponse(
        apiError.code,
        apiError.message,
        statusForApplicationErrorCode(apiError.code),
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
    return makeResearchDeleteHandler(makeApplicationComposition(env), {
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
