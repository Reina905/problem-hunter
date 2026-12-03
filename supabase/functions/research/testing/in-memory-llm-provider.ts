import {
  type LLMProvider,
  type LLMRequest,
  LLMRequestFieldsSchema,
  type LLMResponse,
} from "../application/ports/llm-provider.ts";
import { ProviderError, type ProviderErrorCode } from "../application/provider-error.ts";

export interface RecordedLLMCall {
  readonly request: LLMRequest;
}

export interface InMemoryLLMProviderOptions {
  readonly model?: string;
}

/**
 * Test double for `LLMProvider`. Outputs are scripted in order; each is validated with the
 * request's `outputSchema`, so an invalid scripted output raises `INVALID_OUTPUT` as the real
 * Adapter would. The request is validated first (`INVALID_REQUEST`). Every one of the twelve
 * `ProviderErrorCode`s can be injected, either for the next call or for all calls.
 */
export class InMemoryLLMProvider implements LLMProvider {
  readonly calls: RecordedLLMCall[] = [];
  private readonly model: string;
  private readonly scripted: unknown[] = [];
  private readonly queuedFailures: ProviderError[] = [];
  private persistentFailure: ProviderErrorCode | null = null;

  constructor(options: InMemoryLLMProviderOptions = {}) {
    this.model = options.model ?? "in-memory-model";
  }

  /** Queue outputs returned by successive `generate` calls. */
  script(...outputs: readonly unknown[]): void {
    this.scripted.push(...outputs);
  }

  /** The next call (only) fails with `code`. Calls queue in order. */
  failNext(code: ProviderErrorCode, options: { readonly retryAfterSeconds?: number } = {}): void {
    this.queuedFailures.push(this.buildError(code, options.retryAfterSeconds));
  }

  /** Every subsequent call fails with `code` until `clearInjection`. */
  failAlways(code: ProviderErrorCode): void {
    this.persistentFailure = code;
  }

  clearInjection(): void {
    this.queuedFailures.length = 0;
    this.persistentFailure = null;
  }

  generate<T>(request: LLMRequest<T>): Promise<LLMResponse<T>> {
    try {
      return Promise.resolve(this.run(request));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private run<T>(request: LLMRequest<T>): LLMResponse<T> {
    this.calls.push({ request });

    const { outputSchema, ...fields } = request;
    if (!LLMRequestFieldsSchema.safeParse(fields).success) {
      throw this.buildError("INVALID_REQUEST");
    }

    const queued = this.queuedFailures.shift();
    if (queued !== undefined) throw queued;
    if (this.persistentFailure !== null) {
      throw this.buildError(this.persistentFailure);
    }

    if (this.scripted.length === 0) {
      throw new Error("InMemoryLLMProvider: no scripted output remaining");
    }
    const output = this.scripted.shift();
    const parsed = outputSchema.safeParse(output);
    if (!parsed.success) {
      throw this.buildError("INVALID_OUTPUT", undefined, parsed.error);
    }
    return { value: parsed.data, model: this.model };
  }

  private buildError(
    code: ProviderErrorCode,
    retryAfterSeconds?: number,
    cause?: unknown,
  ): ProviderError {
    return new ProviderError({
      code,
      provider: "gemini",
      operation: "generate",
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      ...(cause === undefined ? {} : { cause }),
    });
  }
}
