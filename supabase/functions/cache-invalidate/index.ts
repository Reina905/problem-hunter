import { z } from "zod";
import {
  CACHE_CATEGORIES,
  isInternalSecretValid,
  makePipelineComposition,
  type CacheInvalidation,
  type CacheInvalidationCounts,
  type PipelineComposition,
} from "../research/mod.ts";

/** The slice of the pipeline composition this route uses. */
export type CacheInvalidateComposition = Pick<PipelineComposition, "cache"> & {
  readonly settings: {
    readonly secrets: Pick<PipelineComposition["settings"]["secrets"], "cacheAdminSecret">;
  };
};

/** Audit and failure entries: the mode and counts only, never a secret, a key, or a body. */
export type CacheInvalidateLogEntry =
  | {
      readonly event: "cache_invalidated";
      readonly mode: CacheInvalidation["mode"];
      readonly counts: CacheInvalidationCounts;
    }
  | { readonly event: "cache_invalidate_failed" };

export interface CacheInvalidateHandlerOptions {
  readonly log?: (entry: CacheInvalidateLogEntry) => void;
}

const MAX_BODY_BYTES = 4096;
const KindSchema = z.enum(["search", "extraction", "ai_analysis"]);

/** Strict union: exactly one mode, no extra fields (18.4). */
export const CacheInvalidateRequestSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("key"),
    kind: KindSchema,
    cacheKey: z.string().regex(/^[A-Za-z0-9_:.-]{1,256}$/),
  }),
  z.strictObject({
    mode: z.literal("category"),
    kind: KindSchema,
    category: z.enum(CACHE_CATEGORIES),
  }),
  z.strictObject({
    mode: z.literal("expired"),
    kind: z.union([KindSchema, z.literal("all")]),
  }),
  z.strictObject({
    mode: z.literal("session_analyses"),
    scope_id: z.uuid(),
  }),
]);

const RESPONSE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

// No CORS header is ever sent: browsers are not callers of this route (21.7).
function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...RESPONSE_HEADERS, ...extra },
  });
}

function validationFailed(status = 400): Response {
  return json(
    { code: "VALIDATION_FAILED", message: "The request could not be validated." },
    status,
  );
}

function defaultLog(entry: CacheInvalidateLogEntry): void {
  console.error(JSON.stringify(entry));
}

function toInvalidation(request: z.infer<typeof CacheInvalidateRequestSchema>): CacheInvalidation {
  switch (request.mode) {
    case "key":
      return { mode: "key", kind: request.kind, cacheKey: request.cacheKey };
    case "category":
      return { mode: "category", kind: request.kind, category: request.category };
    case "expired":
      return { mode: "expired", kind: request.kind };
    case "session_analyses":
      return { mode: "session_analyses", scopeId: request.scope_id };
  }
}

/** Reads at most MAX_BODY_BYTES; returns null when the body is larger. */
async function readBoundedText(req: Request): Promise<string | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) return null;
  if (req.body === null) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * `cache-invalidate`: POST only, authorized solely by the cache administration
 * Internal_Secret (Requirement 21.2). It calls CacheProvider.invalidate, which deletes
 * cache rows only; no evidence table is reachable from here (18.6).
 */
export function makeCacheInvalidateHandler(
  composition: CacheInvalidateComposition,
  options: CacheInvalidateHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const log = options.log ?? defaultLog;
  const { cache, settings } = composition;
  return async (req) => {
    try {
      // Authorization precedes the method check, the body, and every table access (21.2).
      if (
        !isInternalSecretValid(req.headers.get("x-admin-secret"), settings.secrets.cacheAdminSecret)
      ) {
        return json({ code: "FORBIDDEN", message: "Forbidden." }, 403);
      }
      if (req.method !== "POST") {
        return json({ code: "METHOD_NOT_ALLOWED", message: "Only POST is supported." }, 405, {
          Allow: "POST",
        });
      }
      const contentType = req.headers.get("content-type") ?? "";
      if (contentType.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        return validationFailed(415);
      }
      const text = await readBoundedText(req);
      if (text === null) return validationFailed(413);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return validationFailed();
      }
      const parsed = CacheInvalidateRequestSchema.safeParse(body);
      if (!parsed.success) return validationFailed();
      const invalidation = toInvalidation(parsed.data);
      const counts = await cache.invalidate(invalidation);
      log({ event: "cache_invalidated", mode: invalidation.mode, counts });
      return json(
        {
          mode: invalidation.mode,
          deleted: {
            search: counts.search,
            extraction: counts.extraction,
            ai_analysis: counts.ai_analysis,
          },
        },
        200,
      );
    } catch {
      log({ event: "cache_invalidate_failed" });
      return json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500);
    }
  };
}

/** Minimal ambient `Deno` so the Node-based typecheck (imported by security.test.ts) compiles; Deno provides the real one. */
declare const Deno: {
  serve(handler: (req: Request) => Promise<Response>): unknown;
  env: { toObject(): Record<string, string> };
};
if (import.meta.main) {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  Deno.serve((req) => {
    try {
      handler ??= makeCacheInvalidateHandler(
        makePipelineComposition(Deno.env.toObject(), (url, init) => fetch(url, init)),
      );
    } catch {
      // Misconfiguration is reported without detail; names are logged by the composition root.
      return Promise.resolve(
        json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500),
      );
    }
    return handler(req);
  });
}
