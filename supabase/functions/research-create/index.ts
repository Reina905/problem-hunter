import {
  ConfigurationInputSchema,
  ProgressViewSchema,
  RESEARCH_STAGE_NAMES,
  type ProgressView,
  type SessionView,
} from "@problem-hunter/contracts";
import {
  type AccessTokenVerifier,
  defaultRouteLog,
  errorResponse,
  jsonResponse,
  makeSupabaseAccessTokenVerifier,
  preflightResponse,
  readAllowedOriginsFromEnv,
  readProjectKeysFromEnv,
  readJsonBody,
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

const ROUTE = "research-create";
const ALLOWED_METHODS = "POST, OPTIONS";
/** Request body cap (Requirement 20.1). */
export const MAX_BODY_BYTES = 8 * 1024;
const CONFIG_KEYS = ["audience", "region", "industry", "languages"] as const;

export interface ResearchCreateOptions {
  readonly allowedOrigins: readonly string[];
  readonly verifyAccessToken: AccessTokenVerifier;
  /** Project anon/publishable keys: a Bearer equal to one is anonymous, not a user token. */
  readonly projectKeys?: readonly string[];
  /** Best-effort worker invocation hint (Decision D3). Never awaited by the response path. */
  readonly hintWorker: () => Promise<void>;
  /** Keeps the hint alive after the response is sent when the runtime supports it. */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly log: (entry: RouteLogEntry) => void;
  readonly newRequestId: () => string;
  readonly now: () => number;
}

/** A freshly created session is always pending with no sources, so no read is needed. */
function initialProgress(session: SessionView): ProgressView {
  return ProgressViewSchema.parse({
    status: session.status,
    currentStageIndex: null,
    activeAgentType: null,
    stages: RESEARCH_STAGE_NAMES.map((stage) => ({ stage, state: "pending" })),
    sourcesFound: 0,
    sourcesReusedFromCache: 0,
    updatedAt: session.updatedAt,
  });
}

/** Keeps only the four configuration fields: any owner identifier in the body is ignored. */
function pickConfiguration(body: unknown): Record<string, unknown> {
  const source = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const picked: Record<string, unknown> = {};
  for (const key of CONFIG_KEYS) {
    if (Object.hasOwn(source, key)) picked[key] = source[key];
  }
  return picked;
}

export function makeResearchCreateHandler(
  composition: Pick<PipelineComposition, "useCases">,
  options: ResearchCreateOptions,
): (req: Request) => Promise<Response> {
  const origins = options.allowedOrigins;

  function fail(req: Request, code: keyof typeof SAFE_MESSAGES, extra?: Record<string, string>) {
    return errorResponse(code, SAFE_MESSAGES[code], statusForErrorCode(code), req, origins, extra);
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
      if (body.reason === "unsupported_media_type") {
        return errorResponse(
          "UNSUPPORTED_MEDIA_TYPE",
          "The request must be application/json.",
          415,
          req,
          origins,
        );
      }
      if (body.reason === "too_large") {
        return errorResponse(
          "PAYLOAD_TOO_LARGE",
          "The request body is too large.",
          413,
          req,
          origins,
        );
      }
      return fail(req, "VALIDATION_FAILED");
    }
    const parsed = ConfigurationInputSchema.safeParse(pickConfiguration(body.value));
    if (!parsed.success) return fail(req, "VALIDATION_FAILED");

    const resolved = await resolvePrincipal(req, options.verifyAccessToken, options.projectKeys);
    if (!resolved.ok) {
      return fail(
        req,
        resolved.reason === "unauthenticated" ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
      );
    }
    const principal = resolved.principal;

    let result: Awaited<ReturnType<PipelineComposition["useCases"]["createResearchSession"]>>;
    try {
      result = await composition.useCases.createResearchSession(parsed.data, principal);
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

    // The session is persisted: nothing below may fail the response or lose the credential.
    try {
      const hint = options.hintWorker().catch(() => undefined);
      options.waitUntil?.(hint);
    } catch {
      // Best effort only (Requirement 20.4).
    }
    const payload = {
      session: result.session,
      progress: initialProgress(result.session),
      ...(principal.kind === "user" ? { progressTopic: `progress:${result.session.id}` } : {}),
      ...(result.anonymousCredential === undefined
        ? {}
        : { anonymousCredential: result.anonymousCredential }),
      // Anonymous responses only (Requirement 39.2); the use case omits it for a user.
      ...(principal.kind === "anonymous" && result.anonymousExpiresAt !== undefined
        ? { anonymousExpiresAt: result.anonymousExpiresAt.toISOString() }
        : {}),
    };
    return jsonResponse(payload, 201, req, origins);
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

function readEnv(): Record<string, string | undefined> {
  return Deno.env.toObject();
}

function makeWorkerHint(env: Record<string, string | undefined>, composition: PipelineComposition) {
  return async (): Promise<void> => {
    const base = env.SUPABASE_URL;
    if (!base) return;
    const response = await fetch(`${base.replace(/\/+$/, "")}/functions/v1/research-worker`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-worker-secret": composition.settings.secrets.workerSecret,
      },
      body: "{}",
      signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
  };
}

if (import.meta.main) {
  let cached: ((req: Request) => Promise<Response>) | null = null;
  const build = (): ((req: Request) => Promise<Response>) => {
    const env = readEnv();
    const composition = makePipelineComposition(env, fetch);
    const edgeRuntime = (
      globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }
    ).EdgeRuntime;
    return makeResearchCreateHandler(composition, {
      allowedOrigins: readAllowedOriginsFromEnv(),
      projectKeys: readProjectKeysFromEnv(env),
      verifyAccessToken: makeSupabaseAccessTokenVerifier({
        supabaseUrl: env.SUPABASE_URL ?? "",
        apiKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
      }),
      hintWorker: makeWorkerHint(env, composition),
      ...(edgeRuntime?.waitUntil === undefined
        ? {}
        : { waitUntil: (p: Promise<unknown>) => edgeRuntime.waitUntil?.(p) }),
      log: defaultRouteLog,
      newRequestId: () => crypto.randomUUID(),
      now: () => Date.now(),
    });
  };
  Deno.serve(async (req) => {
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
