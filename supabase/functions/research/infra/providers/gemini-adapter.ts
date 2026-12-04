import { z } from "zod";
import { ProviderError } from "../../application/provider-error.ts";
import type { ProviderConfiguration } from "../../application/provider-settings.ts";
import {
  LLMRequestFieldsSchema,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
} from "../../application/ports/llm-provider.ts";
import type { createGuardedHttpClient } from "./http-client.ts";
import { classifyHttpFailure } from "./http-status-classifier.ts";
import {
  chooseBoundaryToken,
  EMPTY_OUTPUT_CORRECTION,
  FIXED_DATA_RULE,
  INVALID_JSON_CORRECTION,
  MAX_REPAIR_ATTEMPTS,
  randomBoundaryToken,
  schemaCorrection,
  toStructuralResponseSchema,
  TRUNCATED_OUTPUT_CORRECTION,
} from "./llm-shared.ts";

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const OPERATION = "generate";
/** Extra requests after a 503 or 429. Both fail fast, so the retries fit the stage budget. */
const MAX_TRANSIENT_RETRIES = 2;
const TRANSIENT_RETRY_BASE_DELAY_MS = 1000;
/** Longest Retry-After hint honored in-call; a longer wait is left to the stage retry. */
const TRANSIENT_RETRY_MAX_DELAY_MS = 5000;

/** The structural response schema for Gemini, or undefined when it cannot be derived. */
export const toGeminiResponseSchema = (schema: Parameters<typeof toStructuralResponseSchema>[0]) =>
  toStructuralResponseSchema(schema, { keepPatterns: true });
/** Finish reasons that Requirement 9.5 maps to CONTENT_BLOCKED. */
const BLOCKED_FINISH_REASONS: ReadonlySet<string> = new Set([
  "SAFETY",
  "RECITATION",
  "PROHIBITED_CONTENT",
]);
/** Internal to this Adapter (Requirement 13.2); not exported through mod.ts. */
export const GeminiGenerateResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(z.object({ text: z.string().optional() })).optional(),
          })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().int().nonnegative().optional(),
      candidatesTokenCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
  modelVersion: z.string().optional(),
});

export interface GeminiAdapterOptions {
  /** Returns a fresh boundary token of at least 128 bits. Injectable so tests can force collisions. */
  readonly generateBoundaryToken?: () => string;
  /** Waits between transient retries. Injectable so tests do not sleep. */
  readonly sleep?: (ms: number) => Promise<void>;
}

type GuardedClient = ReturnType<typeof createGuardedHttpClient>;

function invalidRequest(): ProviderError {
  return new ProviderError({ code: "INVALID_REQUEST", provider: "gemini", operation: OPERATION });
}

function invalidOutput(): ProviderError {
  // No cause: the model output text must not be reachable from the error.
  return new ProviderError({ code: "INVALID_OUTPUT", provider: "gemini", operation: OPERATION });
}

export function makeGeminiAdapter(
  config: Pick<ProviderConfiguration, "llm" | "llmMaxInputChars" | "llmMaxOutputTokens">,
  guardedClient: GuardedClient,
  options: GeminiAdapterOptions = {},
): LLMProvider {
  const generateBoundaryToken = options.generateBoundaryToken ?? randomBoundaryToken;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async generate<T>(request: LLMRequest<T>): Promise<LLMResponse<T>> {
      // Validate everything before any request is built or sent.
      const parsedRequest = LLMRequestFieldsSchema.safeParse(request);
      if (!parsedRequest.success) throw invalidRequest();
      const { systemInstruction, untrustedContent, temperature, maxOutputTokens } =
        parsedRequest.data;

      if (maxOutputTokens !== undefined && maxOutputTokens > config.llmMaxOutputTokens) {
        throw invalidRequest();
      }
      const inputChars =
        systemInstruction.length + untrustedContent.reduce((sum, part) => sum + part.length, 0);
      if (inputChars > config.llmMaxInputChars) throw invalidRequest();

      const token = chooseBoundaryToken(untrustedContent, generateBoundaryToken);
      if (token === undefined) throw invalidRequest();

      const generationConfig: Record<string, unknown> = {
        responseMimeType: "application/json",
      };
      // Without the schema Gemini invents its own field names and every response fails validation.
      const responseJsonSchema = toGeminiResponseSchema(request.outputSchema);
      if (responseJsonSchema !== undefined)
        generationConfig.responseJsonSchema = responseJsonSchema;
      if (temperature !== undefined) generationConfig.temperature = temperature;
      if (maxOutputTokens !== undefined) generationConfig.maxOutputTokens = maxOutputTokens;
      // Structured extraction gains little from long reasoning, which dominates latency.
      if (config.llm.thinkingLevel !== undefined) {
        generationConfig.thinkingConfig = { thinkingLevel: config.llm.thinkingLevel };
      }

      // Model comes from configuration only; the credential travels only in the header.
      const url = `${GEMINI_BASE_URL}/${encodeURIComponent(config.llm.model)}:generateContent`;
      const buildBody = (correction: string | null) => ({
        systemInstruction: {
          parts: [
            {
              text: `${systemInstruction}${correction === null ? "" : `\n\n${correction}`}\n\n${FIXED_DATA_RULE}`,
            },
          ],
        },
        contents: [
          {
            role: "user",
            parts: untrustedContent.map((part) => ({
              text: `<<UNTRUSTED_DATA:${token}>>\n${part}\n<<END_UNTRUSTED_DATA:${token}>>`,
            })),
          },
        ],
        generationConfig,
      });

      const send = (body: unknown) =>
        guardedClient.requestJson(
          url,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-goog-api-key": config.llm.apiKey,
            },
            body: JSON.stringify(body),
          },
          "gemini",
          OPERATION,
        );

      /** One generation. Returns a correction text when the output can be repaired by asking again. */
      const generateOnce = async (
        correction: string | null,
      ): Promise<{ readonly response: LLMResponse<T> } | { readonly correction: string }> => {
        const body = buildBody(correction);
        let result = await send(body);
        // Only 503 and 429 are retried here: they answer immediately. A timeout is not retried,
        // because a second full wait would exceed the stage time budget.
        for (let retry = 0; retry < MAX_TRANSIENT_RETRIES; retry += 1) {
          if (result.status < 400) break;
          const failure = classifyHttpFailure(result.status, result.headers);
          if (failure.code !== "UNAVAILABLE" && failure.code !== "RATE_LIMITED") break;
          const hintMs = (failure.retryAfterSeconds ?? 0) * 1000;
          if (hintMs > TRANSIENT_RETRY_MAX_DELAY_MS) break;
          await sleep(Math.max(hintMs, TRANSIENT_RETRY_BASE_DELAY_MS * 2 ** retry));
          result = await send(body);
        }
        if (result.status < 200 || result.status >= 300) {
          const failure = classifyHttpFailure(result.status, result.headers);
          throw new ProviderError({
            code: failure.code,
            provider: "gemini",
            operation: OPERATION,
            ...(failure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: failure.retryAfterSeconds }),
          });
        }

        const parsedResponse = GeminiGenerateResponseSchema.safeParse(result.json);
        if (!parsedResponse.success) {
          throw new ProviderError({
            code: "INVALID_RESPONSE",
            provider: "gemini",
            operation: OPERATION,
          });
        }
        const response = parsedResponse.data;

        if (response.promptFeedback?.blockReason !== undefined) {
          throw new ProviderError({
            code: "CONTENT_BLOCKED",
            provider: "gemini",
            operation: OPERATION,
          });
        }

        const candidate = response.candidates?.[0];
        if (candidate === undefined) return { correction: EMPTY_OUTPUT_CORRECTION };
        const finishReason = candidate.finishReason;
        if (finishReason !== undefined && BLOCKED_FINISH_REASONS.has(finishReason)) {
          throw new ProviderError({
            code: "CONTENT_BLOCKED",
            provider: "gemini",
            operation: OPERATION,
          });
        }
        if (finishReason === "MAX_TOKENS") return { correction: TRUNCATED_OUTPUT_CORRECTION };

        const text = (candidate.content?.parts ?? []).map((part) => part.text ?? "").join("");
        if (text.trim().length === 0) return { correction: EMPTY_OUTPUT_CORRECTION };

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(text);
        } catch {
          return { correction: INVALID_JSON_CORRECTION };
        }
        const validated = request.outputSchema.safeParse(parsedJson);
        if (!validated.success) return { correction: schemaCorrection(validated.error) };

        const usage = response.usageMetadata;
        return {
          response: {
            value: validated.data,
            model: response.modelVersion ?? config.llm.model,
            ...(usage?.promptTokenCount === undefined
              ? {}
              : { inputTokens: usage.promptTokenCount }),
            ...(usage?.candidatesTokenCount === undefined
              ? {}
              : { outputTokens: usage.candidatesTokenCount }),
          },
        };
      };

      // The model output is not deterministic: an output that breaks the schema is asked for once
      // more, with the rules it broke. The repaired output is validated exactly like the first.
      let correction: string | null = null;
      for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
        const outcome = await generateOnce(correction);
        if ("response" in outcome) return outcome.response;
        correction = outcome.correction;
      }
      throw invalidOutput();
    },
  };
}
