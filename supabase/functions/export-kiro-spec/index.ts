import { KiroExportRequestSchema } from "@problem-hunter/contracts";
import {
  type AccessTokenVerifier,
  binaryResponse,
  defaultRouteLog,
  errorResponse,
  EXPOSED_HEADERS,
  makeSupabaseAccessTokenVerifier,
  preflightResponse,
  readAllowedOriginsFromEnv,
  readJsonBody,
  readProjectKeysFromEnv,
  resolvePrincipal,
  type RouteLogEntry,
  statusForApplicationErrorCode,
} from "../_shared/route-http.ts";
import { serveLazily } from "../_shared/results-route.ts";
import {
  type ApplicationComposition,
  ExportLimitExceededError,
  errorMapper,
  makeApplicationComposition,
  SAFE_MESSAGES,
} from "../research/mod.ts";

const ROUTE = "export-kiro-spec";
const ALLOWED_METHODS = "POST, OPTIONS";
/** Two UUIDs and braces fit well inside this; anything larger is rejected unread. */
const MAX_BODY_BYTES = 1024;
/** The generated archive name: a sanitized slug and `.zip`, nothing else. */
const SAFE_ARCHIVE_NAME = /^[a-z0-9-]{1,48}\.zip$/;
const EXPORT_LIMIT_MESSAGE =
  "You have reached the export limit for this period. Please try again later.";

export interface ExportKiroSpecOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

export function makeExportKiroSpecHandler(
  composition: Pick<ApplicationComposition, "exportOpportunity">,
  options: ExportKiroSpecOptions,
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
    // Validation comes first: no identity lookup or database call for a malformed request.
    const body = await readJsonBody(req, MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === "unsupported_media_type") return fail(req, "UNSUPPORTED_MEDIA_TYPE");
      if (body.reason === "too_large") return fail(req, "PAYLOAD_TOO_LARGE");
      return fail(req, "VALIDATION_FAILED");
    }
    const parsed = KiroExportRequestSchema.safeParse(body.value);
    if (!parsed.success) return fail(req, "VALIDATION_FAILED");

    // The principal comes from verified credentials only, never from the body.
    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }

    try {
      // Authorization, trace checks, and usage recording all happen inside the use case,
      // before it returns bytes. Nothing is delivered unless every step succeeded.
      const archive = await composition.exportOpportunity.kiroArchive(
        parsed.data.sessionId,
        parsed.data.opportunityId,
        resolved.principal,
      );
      if (archive.contentType !== "application/zip" || !SAFE_ARCHIVE_NAME.test(archive.filename)) {
        return fail(req, "INTERNAL_ERROR");
      }
      return binaryResponse(archive.bytes, "application/zip", archive.filename, req, origins);
    } catch (error) {
      if (error instanceof ExportLimitExceededError) {
        return errorResponse("LIMIT_EXCEEDED", EXPORT_LIMIT_MESSAGE, 429, req, origins, {
          "Retry-After": String(error.retryAfterSeconds),
          "Access-Control-Expose-Headers": EXPOSED_HEADERS,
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
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeExportKiroSpecHandler(makeApplicationComposition(env), {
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
  });
}
