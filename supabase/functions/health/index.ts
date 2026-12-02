import { ApiErrorSchema, HealthResponseSchema } from "@problem-hunter/contracts";

const ALLOWED_METHODS = "GET, OPTIONS";
const ALLOWED_HEADERS = "authorization, content-type, apikey, x-client-info";

/**
 * Parses the comma-separated ALLOWED_ORIGINS value. Wildcards are never honored:
 * CORS is a browser policy, not an authorization control.
 */
export function parseAllowedOrigins(raw: string | undefined): readonly string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*");
}

function readAllowedOriginsFromEnv(): readonly string[] {
  try {
    return parseAllowedOrigins(Deno.env.get("ALLOWED_ORIGINS"));
  } catch {
    // Missing env permission or runtime: fail closed (no origin allowed).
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

function jsonResponse(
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

export function handleHealthRequest(
  req: Request,
  allowedOrigins: readonly string[] = readAllowedOriginsFromEnv(),
): Response {
  try {
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(req, allowedOrigins),
          "Access-Control-Allow-Methods": ALLOWED_METHODS,
          "Access-Control-Allow-Headers": ALLOWED_HEADERS,
          "Access-Control-Max-Age": "600",
        },
      });
    }

    if (req.method !== "GET") {
      const error = ApiErrorSchema.parse({
        code: "METHOD_NOT_ALLOWED",
        message: "Only GET is supported.",
      });
      return jsonResponse(error, 405, req, allowedOrigins, { Allow: ALLOWED_METHODS });
    }

    const body = HealthResponseSchema.parse({
      status: "ok",
      service: "problem-hunter-health",
      timestamp: new Date().toISOString(),
    });
    return jsonResponse(body, 200, req, allowedOrigins);
  } catch {
    // Fixed generic body: no stack traces, messages, or internals.
    return jsonResponse(
      { code: "INTERNAL_ERROR", message: "An internal error occurred." },
      500,
      req,
      allowedOrigins,
    );
  }
}

if (import.meta.main) {
  Deno.serve((req) => handleHealthRequest(req));
}
