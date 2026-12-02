import { z } from "zod";

/**
 * Strict string-to-boolean parse. `z.coerce.boolean()` is not used because it
 * treats any non-empty string (including "false") as true.
 */
const booleanFromString = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");

export const BackendEnvSchema = z.object({
  LLM_PROVIDER: z.literal("gemini"),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  SEARCH_PROVIDER: z.literal("tavily"),
  SEARCH_API_KEY: z.string().min(1),
  CACHE_ENABLED: booleanFromString,
  SEARCH_CACHE_TTL: z.coerce.number().int().positive(),
  EXTRACTION_CACHE_TTL: z.coerce.number().int().positive(),
  AI_CACHE_TTL: z.coerce.number().int().positive(),
  CACHE_REFRESH_ENABLED: booleanFromString,
  CACHE_MAX_ENTRIES: z.coerce.number().int().positive(),
});
export type BackendEnv = z.infer<typeof BackendEnvSchema>;

/**
 * Validates the backend environment. On failure the thrown error names only
 * the offending variables; no value (valid or invalid) is ever included.
 */
export function parseBackendEnv(raw: Record<string, string | undefined>): BackendEnv {
  const result = BackendEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid backend environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}
