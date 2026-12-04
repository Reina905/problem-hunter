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
const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
const OPERATION = "generate";
/** Reasoning tokens count toward Groq's per-minute limit; structured extraction needs little. */
const REASONING_EFFORT = "low";
/** Characters taken by the two markers around each part, so truncation leaves room for them. */
const PART_WRAPPER_CHARS = 120;
const TRUNCATION_MARK = "\n[truncated]";
/** Internal to this Adapter; not exported through mod.ts. */
export const GroqChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }).optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
  model: z.string().optional(),
});
export interface GroqAdapterOptions {
  /** Returns a fresh boundary token of at least 128 bits. Injectable so tests can force collisions. */
  readonly generateBoundaryToken?: () => string;
}
type GuardedClient = ReturnType<typeof createGuardedHttpClient>;
type GroqConfig = NonNullable<ProviderConfiguration["llmFallback"]>;
function invalidRequest(): ProviderError {
  return new ProviderError({ code: "INVALID_REQUEST", provider: "groq", operation: OPERATION });
}
function invalidOutput(): ProviderError {
  // No cause: the model output text must not be reachable from the error.
  return new ProviderError({ code: "INVALID_OUTPUT", provider: "groq", operation: OPERATION });
}
/**
 * Shortens the untrusted parts, in proportion to their length, until the request fits the
 * fallback's input cap. The cap is low because Groq limits tokens per minute. Quotes the
 * model returns still come from text it was given, so the excerpt checks against the full
 * retrieved text keep working.
 */
function fitParts(parts: readonly string[], budgetChars: number): string[] | null {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const available = budgetChars - parts.length * PART_WRAPPER_CHARS;
  if (total <= available) return [...parts];
  if (available <= parts.length * TRUNCATION_MARK.length) return null;
  return parts.map((part) => {
    const allowance = Math.floor((available * part.length) / total) - TRUNCATION_MARK.length;
    return part.length <= allowance
      ? part
      : `${part.slice(0, Math.max(0, allowance))}${TRUNCATION_MARK}`;
  });
}
/**
 * LLMProvider backed by Groq's OpenAI-compatible chat completions API. It is the fallback
 * model: it receives the same request as the primary, under its own input and output caps.
 */
export function makeGroqAdapter(
  config: GroqConfig,
  guardedClient: GuardedClient,
  options: GroqAdapterOptions = {},
): LLMProvider {
  const generateBoundaryToken = options.generateBoundaryToken ?? randomBoundaryToken;
  return {
    async generate<T>(request: LLMRequest<T>): Promise<LLMResponse<T>> {
      const parsedRequest = LLMRequestFieldsSchema.safeParse(request);
      if (!parsedRequest.success) throw invalidRequest();
      const { systemInstruction, untrustedContent, temperature, maxOutputTokens } =
        parsedRequest.data;
      const responseJsonSchema = toStructuralResponseSchema(request.outputSchema);
      const schemaChars =
        responseJsonSchema === undefined ? 0 : JSON.stringify(responseJsonSchema).length;
      const fixedChars = systemInstruction.length + FIXED_DATA_RULE.length + schemaChars;
      const parts = fitParts(untrustedContent, config.maxInputChars - fixedChars);
      if (parts === null) throw invalidRequest();
      const token = chooseBoundaryToken(parts, generateBoundaryToken);
      if (token === undefined) throw invalidRequest();
      const outputTokens = Math.min(
        maxOutputTokens ?? config.maxOutputTokens,
        config.maxOutputTokens,
      );
      const buildBody = (correction: string | null) => ({
        model: config.model,
        messages: [
          {
            role: "system",
            content: `${systemInstruction}${correction === null ? "" : `\n\n${correction}`}\n\n${FIXED_DATA_RULE}`,
          },
          {
            role: "user",
            content: parts
              .map(
                (part) => `<<UNTRUSTED_DATA:${token}>>\n${part}\n<<END_UNTRUSTED_DATA:${token}>>`,
              )
              .join("\n\n"),
          },
        ],
        max_completion_tokens: outputTokens,
        reasoning_effort: REASONING_EFFORT,
        ...(temperature === undefined ? {} : { temperature }),
        // Best-effort mode: our schemas have optional fields, and Zod validates every answer.
        ...(responseJsonSchema === undefined
          ? { response_format: { type: "json_object" } }
          : {
              response_format: {
                type: "json_schema",
                json_schema: { name: "output", strict: false, schema: responseJsonSchema },
              },
            }),
      });
      const generateOnce = async (
        correction: string | null,
      ): Promise<{ readonly response: LLMResponse<T> } | { readonly correction: string }> => {
        // No in-call retry: a rate limit here is per minute, so the caller moves on instead.
        const result = await guardedClient.requestJson(
          GROQ_CHAT_URL,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${config.apiKey}`,
            },
            body: JSON.stringify(buildBody(correction)),
          },
          "groq",
          OPERATION,
        );
        if (result.status < 200 || result.status >= 300) {
          const failure = classifyHttpFailure(result.status, result.headers);
          throw new ProviderError({
            code: failure.code,
            provider: "groq",
            operation: OPERATION,
            ...(failure.retryAfterSeconds === undefined
              ? {}
              : { retryAfterSeconds: failure.retryAfterSeconds }),
          });
        }
        const parsedResponse = GroqChatResponseSchema.safeParse(result.json);
        if (!parsedResponse.success) {
          throw new ProviderError({
            code: "INVALID_RESPONSE",
            provider: "groq",
            operation: OPERATION,
          });
        }
        const choice = parsedResponse.data.choices?.[0];
        if (choice === undefined) return { correction: EMPTY_OUTPUT_CORRECTION };
        if (choice.finish_reason === "content_filter") {
          throw new ProviderError({
            code: "CONTENT_BLOCKED",
            provider: "groq",
            operation: OPERATION,
          });
        }
        if (choice.finish_reason === "length") return { correction: TRUNCATED_OUTPUT_CORRECTION };
        const text = choice.message?.content ?? "";
        if (text.trim().length === 0) return { correction: EMPTY_OUTPUT_CORRECTION };
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(text);
        } catch {
          return { correction: INVALID_JSON_CORRECTION };
        }
        const validated = request.outputSchema.safeParse(parsedJson);
        if (!validated.success) return { correction: schemaCorrection(validated.error) };
        const usage = parsedResponse.data.usage;
        return {
          response: {
            value: validated.data,
            model: parsedResponse.data.model ?? config.model,
            ...(usage?.prompt_tokens === undefined ? {} : { inputTokens: usage.prompt_tokens }),
            ...(usage?.completion_tokens === undefined
              ? {}
              : { outputTokens: usage.completion_tokens }),
          },
        };
      };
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
