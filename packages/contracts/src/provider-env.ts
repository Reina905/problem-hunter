import { z } from "zod";

/**
 * Positive safe integer read from an environment string. Messages are static so
 * that no attempted value can ever appear in an error.
 */
const positiveSafeInt = z
  .string()
  .regex(/^\d+$/, "must be a positive safe integer")
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value > 0, "must be a positive safe integer");

/** Credential and model fields shared with `BackendEnvSchema`. */
export const PROVIDER_CREDENTIAL_ENV_FIELDS = {
  LLM_PROVIDER: z.literal("gemini"),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  SEARCH_PROVIDER: z.literal("tavily"),
  SEARCH_API_KEY: z.string().min(1),
} as const;

/** No defaults: every value comes from backend configuration (see `.env.example`). */
export const ProviderEnvSchema = z.object({
  ...PROVIDER_CREDENTIAL_ENV_FIELDS,
  LLM_TIMEOUT_MS: positiveSafeInt,
  SEARCH_TIMEOUT_MS: positiveSafeInt,
  EXTRACTION_TIMEOUT_MS: positiveSafeInt,
  ECONOMIC_DATA_TIMEOUT_MS: positiveSafeInt,
  PROVIDER_MAX_RESPONSE_BYTES: positiveSafeInt,
  LLM_MAX_INPUT_CHARS: positiveSafeInt,
  LLM_MAX_OUTPUT_TOKENS: positiveSafeInt,
  /** Optional reasoning effort sent to Gemini. Unset leaves the model default. */
  LLM_THINKING_LEVEL: z.enum(["minimal", "low", "medium", "high"]).optional(),
  EXTRACTION_MAX_CONTENT_CHARS: positiveSafeInt,
  /**
   * Optional fallback LLM (Groq). It is enabled by setting `LLM_FALLBACK_API_KEY`; the other
   * four fallback variables are then required. The input and output caps are the fallback's
   * own, because its rate limits are lower than the primary model's.
   */
  LLM_FALLBACK_PROVIDER: z.literal("groq").optional(),
  LLM_FALLBACK_API_KEY: z.string().min(1).optional(),
  LLM_FALLBACK_MODEL: z.string().min(1).optional(),
  LLM_FALLBACK_MAX_INPUT_CHARS: positiveSafeInt.optional(),
  LLM_FALLBACK_MAX_OUTPUT_TOKENS: positiveSafeInt.optional(),
});
const FALLBACK_REQUIRED_FIELDS = [
  "LLM_FALLBACK_PROVIDER",
  "LLM_FALLBACK_MODEL",
  "LLM_FALLBACK_MAX_INPUT_CHARS",
  "LLM_FALLBACK_MAX_OUTPUT_TOKENS",
] as const;
export type ProviderEnv = z.infer<typeof ProviderEnvSchema>;

/**
 * Validates the provider environment. On failure the thrown error names only
 * the offending variables; no value (valid or invalid) is ever included.
 */
export function parseProviderEnv(raw: Record<string, string | undefined>): ProviderEnv {
  const result = ProviderEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid provider environment configuration for: ${names.join(", ")}`);
  }
  // A fallback key without its settings, or settings without a key, is a configuration mistake:
  // fail at startup rather than discover a missing fallback during a provider outage.
  const anyFallback = [
    result.data.LLM_FALLBACK_API_KEY,
    ...FALLBACK_REQUIRED_FIELDS.map((name) => result.data[name]),
  ].some((value) => value !== undefined);
  if (anyFallback) {
    const missing = [
      ...(result.data.LLM_FALLBACK_API_KEY === undefined ? ["LLM_FALLBACK_API_KEY"] : []),
      ...FALLBACK_REQUIRED_FIELDS.filter((name) => result.data[name] === undefined),
    ];
    if (missing.length > 0) {
      throw new Error(`Invalid provider environment configuration for: ${missing.join(", ")}`);
    }
  }
  return result.data;
}
