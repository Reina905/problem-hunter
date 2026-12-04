import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";
import type { LLMProvider, LLMRequest } from "../../application/ports/llm-provider.ts";
import { makeFallbackLLMProvider } from "./fallback-llm-provider.ts";
const request: LLMRequest<{ ok: boolean }> = {
  systemInstruction: "x",
  untrustedContent: [],
  outputSchema: z.object({ ok: z.boolean() }),
};
const failing = (code: ProviderErrorCode, provider: "gemini" | "groq" = "gemini"): LLMProvider => ({
  generate: vi.fn(() =>
    Promise.reject(new ProviderError({ code, provider, operation: "generate" })),
  ),
});
const answering = (model: string): LLMProvider => ({
  generate: vi.fn(() => Promise.resolve({ value: { ok: true }, model })) as LLMProvider["generate"],
});
describe("makeFallbackLLMProvider", () => {
  it("does not call the fallback when the primary answers", async () => {
    const fallback = answering("groq-model");
    const log = vi.fn();
    const provider = makeFallbackLLMProvider(answering("gemini-model"), fallback, log);
    await expect(provider.generate(request)).resolves.toMatchObject({ model: "gemini-model" });
    expect(fallback.generate).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
  it.each(["UNAVAILABLE", "RATE_LIMITED", "TIMEOUT", "NETWORK_ERROR", "INVALID_OUTPUT"] as const)(
    "uses the fallback after %s from the primary",
    async (code) => {
      const log = vi.fn();
      const provider = makeFallbackLLMProvider(failing(code), answering("groq-model"), log);
      await expect(provider.generate(request)).resolves.toMatchObject({ model: "groq-model" });
      expect(log).toHaveBeenCalledWith({
        event: "llm_fallback_used",
        primary: "gemini",
        primaryCode: code,
        fallback: "groq",
      });
    },
  );
  it.each([
    "AUTHENTICATION_FAILED",
    "QUOTA_EXCEEDED",
    "INVALID_REQUEST",
    "CONTENT_BLOCKED",
    "UNSAFE_URL",
  ] as const)("does not use the fallback after %s", async (code) => {
    const fallback = answering("groq-model");
    const provider = makeFallbackLLMProvider(failing(code), fallback, vi.fn());
    await expect(provider.generate(request)).rejects.toMatchObject({ code });
    expect(fallback.generate).not.toHaveBeenCalled();
  });
  it("does not use the fallback for an error that is not a ProviderError", async () => {
    const fallback = answering("groq-model");
    const primary: LLMProvider = { generate: () => Promise.reject(new Error("aborted")) };
    await expect(
      makeFallbackLLMProvider(primary, fallback, vi.fn()).generate(request),
    ).rejects.toThrow("aborted");
    expect(fallback.generate).not.toHaveBeenCalled();
  });
  it("rethrows the primary error when the fallback fails too", async () => {
    const log = vi.fn();
    const provider = makeFallbackLLMProvider(
      failing("UNAVAILABLE"),
      failing("RATE_LIMITED", "groq"),
      log,
    );
    await expect(provider.generate(request)).rejects.toMatchObject({
      code: "UNAVAILABLE",
      provider: "gemini",
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ event: "llm_fallback_failed", fallbackCode: "RATE_LIMITED" }),
    );
  });
});
