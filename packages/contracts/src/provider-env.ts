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
});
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
  return result.data;
}
