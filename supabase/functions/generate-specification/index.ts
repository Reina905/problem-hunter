import { SpecificationRequestSchema, SpecificationResponseSchema } from "@problem-hunter/contracts";
import {
  type AccessTokenVerifier,
  binaryResponse,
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
  ApplicationError,
  errorMapper,
  ExportLimitExceededError,
  makeApplicationComposition,
  SAFE_MESSAGES,
} from "../research/mod.ts";
const ROUTE = "generate-specification";
const ALLOWED_METHODS = "POST, OPTIONS";
/** Request body cap (Requirement 25.1). */
export const MAX_BODY_BYTES = 1024;
const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";
/** Generated names only: `<Opportunity_Slug>.md`. */
const MARKDOWN_FILENAME = /^[a-z0-9-]{1,48}\.md$/;
/** Fixed message of an export denial; not the active-session limit message (Requirement 27.7). */
const EXPORT_LIMIT_MESSAGE = "You have reached the export limit for this period. Try again later.";
export interface GenerateSpecificationOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}
export function makeGenerateSpecificationHandler(
  composition: Pick<ApplicationComposition, "exportOpportunity" | "settings">,
  options: GenerateSpecificationOptions,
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
      return errorResponse(
        "METHOD_NOT_ALLOWED",
        SAFE_MESSAGES.METHOD_NOT_ALLOWED,
        405,
        req,
        origins,
        {
          Allow: ALLOWED_METHODS,
        },
      );
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === "unsupported_media_type") return fail(req, "UNSUPPORTED_MEDIA_TYPE");
      if (body.reason === "too_large") return fail(req, "PAYLOAD_TOO_LARGE");
      return fail(req, "VALIDATION_FAILED");
    }
    const parsed = SpecificationRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(req, "VALIDATION_FAILED");
    const request = parsed.data;
    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    const principal = resolved.principal;
    try {
      if (request.format === "json") {
        const specification = await composition.exportOpportunity.specification(
          request.sessionId,
          request.opportunityId,
          principal,
        );
        const checked = SpecificationResponseSchema.safeParse({ specification });
        if (!checked.success) throw new ApplicationError("INTERNAL_ERROR");
        return jsonResponse(checked.data, 200, req, origins);
      }
      const document = await composition.exportOpportunity.opportunityFile(
        request.sessionId,
        request.opportunityId,
        principal,
      );
      if (
        document.bytes.byteLength > composition.settings.exportMaxBytes ||
        !MARKDOWN_FILENAME.test(document.filename)
      ) {
        throw new ApplicationError("INTERNAL_ERROR");
      }
      return binaryResponse(document.bytes, MARKDOWN_CONTENT_TYPE, document.filename, req, origins);
    } catch (error) {
      if (error instanceof ExportLimitExceededError) {
        return errorResponse("LIMIT_EXCEEDED", EXPORT_LIMIT_MESSAGE, 429, req, origins, {
          "Retry-After": String(error.retryAfterSeconds),
          "Access-Control-Expose-Headers": "Content-Disposition, Retry-After",
        });
      }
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
    // The service-role client is built lazily, after authorization succeeds (Requirement 28.10).
    const composition = makeApplicationComposition(env);
    return makeGenerateSpecificationHandler(composition, {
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
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        },
      );
    }
    return cached(req);
  });
}
