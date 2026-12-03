import { isAcceptableExtractionUrl } from "../infra/providers/url-guard.ts";
import { ProviderError, type ProviderErrorCode } from "../application/provider-error.ts";
import {
  type ExtractedContent,
  ExtractedContentSchema,
  type ExtractionProvider,
  type ExtractionRequest,
  ExtractionRequestSchema,
} from "../application/ports/extraction-provider.ts";

const PROVIDER = "tavily";
const OPERATION = "extract";

/**
 * Test double for ExtractionProvider. Scripted responses are validated with
 * ExtractedContentSchema (invalid -> INVALID_RESPONSE), requests with
 * ExtractionRequestSchema (invalid -> INVALID_REQUEST), and any Provider_Error_Code
 * can be injected. Every call, valid or not, is recorded.
 */
export class InMemoryExtractionProvider implements ExtractionProvider {
  /** Requests exactly as received, in call order. */
  readonly calls: unknown[] = [];
  private readonly queue: unknown[] = [];
  private defaultResponse: { readonly value: unknown } | null = null;
  private injected: {
    readonly code: ProviderErrorCode;
    readonly retryAfterSeconds?: number;
  } | null = null;

  /** Queues a one-shot response; queued responses are consumed before the default. */
  enqueue(response: unknown): this {
    this.queue.push(response);
    return this;
  }

  /** Response returned whenever the queue is empty. */
  setDefault(response: unknown): this {
    this.defaultResponse = { value: response };
    return this;
  }

  /** Subsequent valid calls throw a ProviderError with `code`, until cleared. */
  failWith(code: ProviderErrorCode, options: { retryAfterSeconds?: number } = {}): this {
    this.injected =
      options.retryAfterSeconds === undefined
        ? { code }
        : { code, retryAfterSeconds: options.retryAfterSeconds };
    return this;
  }

  clearFailure(): this {
    this.injected = null;
    return this;
  }

  extract(request: ExtractionRequest): Promise<ExtractedContent> {
    try {
      return Promise.resolve(this.run(request));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private run(request: ExtractionRequest): ExtractedContent {
    this.calls.push(request);
    const rawUrl: unknown = (request as { url?: unknown } | null | undefined)?.url;
    if (typeof rawUrl !== "string" || !isAcceptableExtractionUrl(rawUrl)) {
      throw this.error("UNSAFE_URL");
    }
    if (!ExtractionRequestSchema.safeParse(request).success) {
      throw this.error("INVALID_REQUEST");
    }
    if (this.injected !== null) {
      throw this.error(this.injected.code, this.injected.retryAfterSeconds);
    }
    const scripted = this.queue.length > 0 ? { value: this.queue.shift() } : this.defaultResponse;
    if (scripted === null) {
      throw new Error("InMemoryExtractionProvider: no scripted response available");
    }
    const parsed = ExtractedContentSchema.safeParse(scripted.value);
    if (!parsed.success) throw this.error("INVALID_RESPONSE");
    return parsed.data;
  }

  private error(code: ProviderErrorCode, retryAfterSeconds?: number): ProviderError {
    return new ProviderError({
      code,
      provider: PROVIDER,
      operation: OPERATION,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });
  }
}
