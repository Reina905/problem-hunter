import { ProviderError } from "../../application/provider-error.ts";

/** Compatible with the Web-standard fetch signature. */
export type HttpClient = (url: string, init?: RequestInit) => Promise<Response>;

/** Fixed outbound hosts. Provider base URLs are code constants, never input. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "generativelanguage.googleapis.com",
  "api.groq.com",
  "api.tavily.com",
  "api.worldbank.org",
]);

export interface GuardedRequestResult {
  readonly status: number;
  readonly headers: Headers;
  /** Parsed body. Always defined for 2xx; may be undefined for non-2xx. */
  readonly json: unknown;
}

type Provider = ProviderError["provider"];

/**
 * Reads the body through its stream reader and fails as soon as the running
 * size exceeds the cap, cancelling the stream without reading the rest.
 */
async function readBodyCapped(
  response: Response,
  maxBytes: number,
  provider: Provider,
  operation: string,
): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ProviderError({ code: "RESPONSE_TOO_LARGE", provider, operation });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function isAllowedHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    // `port` is empty for the default port, so any explicit non-default port is rejected.
    return parsed.protocol === "https:" && parsed.port === "" && ALLOWED_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Wraps a raw HttpClient with transport-safety rules: HTTPS + allowed host
 * only (UNSAFE_URL, nothing sent), manual redirects (a redirect becomes
 * INVALID_RESPONSE), an abort timeout (TIMEOUT) and a byte-capped body read
 * (RESPONSE_TOO_LARGE). Content-type and JSON parse failures raise
 * INVALID_RESPONSE only for 2xx; non-2xx results are returned for the
 * adapter's status classifier.
 */
export function createGuardedHttpClient(
  rawClient: HttpClient,
  options: { readonly timeoutMs: number; readonly maxResponseBytes: number },
) {
  return {
    async requestJson(
      url: string,
      init: RequestInit,
      provider: Provider,
      operation: string,
    ): Promise<GuardedRequestResult> {
      if (!isAllowedHttpsUrl(url)) {
        throw new ProviderError({ code: "UNSAFE_URL", provider, operation });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs);
      try {
        const response = await rawClient(url, {
          ...init,
          redirect: "manual",
          signal: controller.signal,
        });
        if (
          response.type === "opaqueredirect" ||
          (response.status >= 300 && response.status < 400)
        ) {
          throw new ProviderError({ code: "INVALID_RESPONSE", provider, operation });
        }
        const bodyText = await readBodyCapped(
          response,
          options.maxResponseBytes,
          provider,
          operation,
        );
        let json: unknown;
        try {
          json = bodyText.length > 0 ? JSON.parse(bodyText) : undefined;
        } catch {
          json = undefined;
        }
        const isSuccess = response.status >= 200 && response.status < 300;
        const isJsonContentType = /\bjson\b/i.test(response.headers.get("content-type") ?? "");
        if (isSuccess && (!isJsonContentType || json === undefined)) {
          throw new ProviderError({ code: "INVALID_RESPONSE", provider, operation });
        }
        return { status: response.status, headers: response.headers, json };
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (controller.signal.aborted) {
          throw new ProviderError({ code: "TIMEOUT", provider, operation, cause: error });
        }
        throw new ProviderError({ code: "NETWORK_ERROR", provider, operation, cause: error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
