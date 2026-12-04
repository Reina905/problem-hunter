import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";
import type { LLMProvider, LLMRequest, LLMResponse } from "../../application/ports/llm-provider.ts";
/**
 * Failures after which the fallback model is tried: the primary was busy, slow, unreachable,
 * or answered with something that broke the Output_Schema even after its own repair attempt.
 * Credential, quota, request, and content-policy failures are not covered: a second model
 * would hide a misconfiguration or sidestep a policy decision.
 */
const FALLBACK_CODES: ReadonlySet<ProviderErrorCode> = new Set([
  "UNAVAILABLE",
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "INVALID_OUTPUT",
]);
export interface FallbackEvent {
  readonly event: "llm_fallback_used" | "llm_fallback_failed";
  readonly primary: ProviderError["provider"];
  readonly primaryCode: ProviderErrorCode;
  readonly fallback: ProviderError["provider"];
  readonly fallbackCode?: ProviderErrorCode;
}
/**
 * Runs `primary`, and runs `fallback` once when the primary fails for a reason in
 * `FALLBACK_CODES`. When the fallback fails too, the primary's error is rethrown so the stage
 * retry policy sees the same failure it saw before a fallback existed. Events carry provider
 * names and error codes only.
 */
export function makeFallbackLLMProvider(
  primary: LLMProvider,
  fallback: LLMProvider,
  log: (event: FallbackEvent) => void,
): LLMProvider {
  return {
    async generate<T>(request: LLMRequest<T>): Promise<LLMResponse<T>> {
      try {
        return await primary.generate(request);
      } catch (primaryError) {
        if (!(primaryError instanceof ProviderError) || !FALLBACK_CODES.has(primaryError.code)) {
          throw primaryError;
        }
        try {
          const response = await fallback.generate(request);
          log({
            event: "llm_fallback_used",
            primary: primaryError.provider,
            primaryCode: primaryError.code,
            fallback: "groq",
          });
          return response;
        } catch (fallbackError) {
          log({
            event: "llm_fallback_failed",
            primary: primaryError.provider,
            primaryCode: primaryError.code,
            fallback: "groq",
            ...(fallbackError instanceof ProviderError ? { fallbackCode: fallbackError.code } : {}),
          });
          throw primaryError;
        }
      }
    },
  };
}
