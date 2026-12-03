import { ProviderError, type ProviderErrorCode } from "../application/provider-error.ts";
import {
  type SearchProvider,
  type SearchRequest,
  SearchRequestSchema,
  type SearchResult,
  SearchResultSchema,
} from "../application/ports/search-provider.ts";

const PROVIDER = "tavily";
const OPERATION = "search";

/**
 * Test double for SearchProvider. Scripted responses are validated with
 * SearchResultSchema (invalid -> INVALID_RESPONSE), requests with
 * SearchRequestSchema (invalid -> INVALID_REQUEST), and any Provider_Error_Code
 * can be injected. Every call, valid or not, is recorded.
 */
export class InMemorySearchProvider implements SearchProvider {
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

  search(request: SearchRequest): Promise<SearchResult[]> {
    try {
      return Promise.resolve(this.run(request));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private run(request: SearchRequest): SearchResult[] {
    this.calls.push(request);
    const parsedRequest = SearchRequestSchema.safeParse(request);
    if (!parsedRequest.success) {
      throw this.error("INVALID_REQUEST");
    }
    if (this.injected !== null) {
      throw this.error(this.injected.code, this.injected.retryAfterSeconds);
    }
    const scripted = this.queue.length > 0 ? { value: this.queue.shift() } : this.defaultResponse;
    if (scripted === null) {
      throw new Error("InMemorySearchProvider: no scripted response available");
    }
    const parsed = SearchResultSchema.array().safeParse(scripted.value);
    if (!parsed.success) throw this.error("INVALID_RESPONSE");
    // Like the real provider, never return more than the requested maximum.
    return parsed.data.slice(0, parsedRequest.data.maxResults);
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
