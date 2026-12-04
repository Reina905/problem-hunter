import { ResearchSaveRequestSchema, ResearchSaveResponseSchema } from "@problem-hunter/contracts";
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

const ROUTE = "research-save";
const ALLOWED_METHODS = "POST, OPTIONS";
/** Request body cap (Requirement 23.1). */
export const MAX_BODY_BYTES = 1024;
/** Longest accepted anonymous credential (Requirement 23.3). */
const MAX_CREDENTIAL_LENGTH = 256;

export interface ResearchSaveOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

export function makeResearchSaveHandler(
  composition: Pick<ApplicationComposition, "saveResearchSession">,
  options: ResearchSaveOptions,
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
    // Only a verified user may save (Requirement 23.2).
    if (principal.kind !== "user") return fail(req, "AUTHENTICATION_REQUIRED");

    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === "unsupported_media_type") return fail(req, "UNSUPPORTED_MEDIA_TYPE");
      if (body.reason === "too_large") return fail(req, "PAYLOAD_TOO_LARGE");
      return fail(req, "VALIDATION_FAILED");
    }
    const parsed = ResearchSaveRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(req, "VALIDATION_FAILED");
    const sessionId = parsed.data.sessionId;

    // The credential is read from its header only, as the proof of a transfer.
    const credential = req.headers.get("x-anonymous-credential");
    if (
      credential !== null &&
      (credential.length === 0 || credential.length > MAX_CREDENTIAL_LENGTH)
    ) {
      return fail(req, "ANONYMOUS_ACCESS_EXPIRED");
    }

    try {
      let session;
      if (credential === null) {
        session = await composition.saveResearchSession(sessionId, principal);
      } else {
        try {
          session = await composition.saveResearchSession(sessionId, principal, credential);
        } catch (error) {
          const code = errorMapper(error).code;
          // DD4: with a verified user, AUTHENTICATION_REQUIRED means the credential is
          // unknown or expired; NOT_FOUND falls back once to the user-owned path, which
          // answers 200 for an already saved session and the same 404 otherwise.
          if (code === "AUTHENTICATION_REQUIRED") return fail(req, "ANONYMOUS_ACCESS_EXPIRED");
          if (code !== "NOT_FOUND") throw error;
          session = await composition.saveResearchSession(sessionId, principal);
        }
      }
      const payload = ResearchSaveResponseSchema.safeParse({ session });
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
    return makeResearchSaveHandler(makeApplicationComposition(env), {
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
