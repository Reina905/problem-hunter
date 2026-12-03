import { type ProgressView } from "@problem-hunter/contracts";
import {
  type AccessTokenVerifier,
  defaultRouteLog,
  errorResponse,
  jsonResponse,
  makeSupabaseAccessTokenVerifier,
  preflightResponse,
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

const ROUTE = "research-status";
const ALLOWED_METHODS = "GET, OPTIONS";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ResearchStatusOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

export function makeResearchStatusHandler(
  composition: Pick<PipelineComposition, "useCases" | "readProgressView">,
  options: ResearchStatusOptions,
): (req: Request) => Promise<Response> {
  const origins = options.allowedOrigins;

  function fail(req: Request, code: keyof typeof SAFE_MESSAGES): Response {
    return errorResponse(code, SAFE_MESSAGES[code], statusForErrorCode(code), req, origins);
  }

  async function handle(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return preflightResponse(req, origins, ALLOWED_METHODS);
    if (req.method !== "GET") {
      return errorResponse("METHOD_NOT_ALLOWED", "Only GET is supported.", 405, req, origins, {
        Allow: ALLOWED_METHODS,
      });
    }
    // Only the session identifier is read from the URL; credentials never are.
    const sessionId = new URL(req.url).searchParams.get("id");
    if (sessionId === null || !UUID_PATTERN.test(sessionId)) return fail(req, "VALIDATION_FAILED");

    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    const principal = resolved.principal;

    try {
      // Authorization first: a missing and a foreign session both end as NOT_FOUND here.
      const session = await composition.useCases.getResearchStatus(sessionId, principal);
      const progress: ProgressView | null = await composition.readProgressView(session.id);
      if (progress === null) return fail(req, "NOT_FOUND");
      const payload = {
        session,
        progress,
        ...(principal.kind === "user" ? { progressTopic: `progress:${session.id}` } : {}),
      };
      return jsonResponse(payload, 200, req, origins);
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
    return makeResearchStatusHandler(composition, {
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
