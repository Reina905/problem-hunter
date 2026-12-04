/**
 * Bounded upstream fetch of the Credential_Proxy (Requirement 38.5, 38.6, DD18).
 * Timeout: 14 s for JSON, 29 s for downloads. Response cap: 2 MiB.
 * A timeout maps to `timeout`, a transport failure or oversized body to `transport`.
 */
export const JSON_UPSTREAM_TIMEOUT_MS = 14_000;
export const DOWNLOAD_UPSTREAM_TIMEOUT_MS = 29_000;
export const UPSTREAM_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type UpstreamKind = "json" | "download";

export interface UpstreamRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | null;
  readonly kind: UpstreamKind;
}

export type UpstreamResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly headers: Headers;
      readonly body: Uint8Array;
    }
  | { readonly ok: false; readonly failure: "timeout" | "transport" };

export function upstreamTimeoutMs(kind: UpstreamKind): number {
  return kind === "download" ? DOWNLOAD_UPSTREAM_TIMEOUT_MS : JSON_UPSTREAM_TIMEOUT_MS;
}

function isAbortLike(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

/** Reads the body with a running cap; returns null when the cap is exceeded. */
async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function forwardUpstream(
  fetchImpl: typeof fetch,
  request: UpstreamRequest,
  maxResponseBytes: number = UPSTREAM_MAX_RESPONSE_BYTES,
): Promise<UpstreamResult> {
  try {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body === null ? null : (request.body as BodyInit),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(upstreamTimeoutMs(request.kind)),
    });
    const body = await readCapped(response, maxResponseBytes);
    if (body === null) return { ok: false, failure: "transport" };
    return { ok: true, status: response.status, headers: response.headers, body };
  } catch (error) {
    return { ok: false, failure: isAbortLike(error) ? "timeout" : "transport" };
  }
}
