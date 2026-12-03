import { z } from "zod";
import {
  type AccessTokenVerifier,
  errorResponse,
  jsonResponse,
  preflightResponse,
  resolvePrincipal,
  type RoutePrincipal,
  type RouteLogEntry,
  statusForErrorCode,
} from "./route-http.ts";
import { errorMapper, SAFE_MESSAGES } from "../research/mod.ts";

const ALLOWED_METHODS = "GET, OPTIONS";
/** A read route has no use for a long URL; anything past this is rejected before parsing. */
const MAX_URL_LENGTH = 2048;

export const UuidParam = z.string().uuid();

export interface ResultsRouteOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

/**
 * Strict query parsing: a repeated parameter or an unknown one is rejected, and so is a
 * malformed value. Credentials are never read from the URL.
 */
export function parseStrictQuery<S extends z.ZodObject<z.ZodRawShape>>(
  url: URL,
  schema: S,
): z.infer<S> | null {
  const seen = new Set<string>();
  const raw: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || key === "__proto__") return null;
    seen.add(key);
    raw[key] = value;
  }
  const result = schema.strict().safeParse(raw);
  return result.success ? (result.data as z.infer<S>) : null;
}

export interface ResultsRouteDefinition<S extends z.ZodObject<z.ZodRawShape>> {
  readonly route: string;
  readonly query: S;
  /** Reads one resource after the owner-scoped authorization of the use case. */
  readonly read: (query: z.infer<S>, principal: RoutePrincipal) => Promise<unknown>;
}

/** The shared request handling of the read-only results routes (Requirements 22.1 to 22.3). */
export function makeResultsRouteHandler<S extends z.ZodObject<z.ZodRawShape>>(
  definition: ResultsRouteDefinition<S>,
  options: ResultsRouteOptions,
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
    if (req.url.length > MAX_URL_LENGTH) return fail(req, "VALIDATION_FAILED");
    const query = parseStrictQuery(new URL(req.url), definition.query);
    if (query === null) return fail(req, "VALIDATION_FAILED");

    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    try {
      const payload = await definition.read(query, resolved.principal);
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
        route: definition.route,
        status: response.status,
        durationMs: options.now() - startedAt,
      });
    } catch {
      // Logging must never fail the request.
    }
    return response;
  };
}

/** Serves a handler built from the environment, answering a configuration failure with a fixed body. */
export function serveLazily(build: () => (req: Request) => Promise<Response>): void {
  let cached: ((req: Request) => Promise<Response>) | null = null;
  Deno.serve((req) => {
    try {
      cached ??= build();
    } catch {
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
