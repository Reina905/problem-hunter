import { z } from "zod";

const CROSS_FIELD_MESSAGE =
  "SCOPE_STANDARD_MAX_EXTRACTIONS must not exceed SCOPE_STANDARD_MAX_SOURCES";

/**
 * Positive safe integer read from an environment string. Messages are static so
 * that no attempted value can ever appear in an error.
 */
const positiveSafeInt = z
  .string()
  .regex(/^\d+$/, "must be a positive safe integer")
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value > 0, "must be a positive safe integer");

/** No defaults: every value comes from backend configuration (see `.env.example`). */
export const ResearchCoreEnvSchema = z
  .object({
    ANONYMOUS_SESSION_TTL_SECONDS: positiveSafeInt,
    SCOPE_STANDARD_MAX_SOURCES: positiveSafeInt,
    SCOPE_STANDARD_MAX_QUERIES: positiveSafeInt,
    SCOPE_STANDARD_MAX_EXTRACTIONS: positiveSafeInt,
    SCOPE_STANDARD_MAX_ANALYSES: positiveSafeInt,
    SCOPE_STANDARD_MAX_CONCURRENCY: positiveSafeInt,
    ANONYMOUS_MAX_ACTIVE_SESSIONS: positiveSafeInt,
    USER_MAX_ACTIVE_SESSIONS: positiveSafeInt,
  })
  .refine((env) => env.SCOPE_STANDARD_MAX_EXTRACTIONS <= env.SCOPE_STANDARD_MAX_SOURCES, {
    message: CROSS_FIELD_MESSAGE,
  });
export type ResearchCoreEnv = z.infer<typeof ResearchCoreEnvSchema>;

/**
 * Validates the Research Core environment. On failure the thrown error names
 * only the offending variables; no value (valid or invalid) is ever included.
 */
export function parseResearchCoreEnv(raw: Record<string, string | undefined>): ResearchCoreEnv {
  const result = ResearchCoreEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [
      ...new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : CROSS_FIELD_MESSAGE,
        ),
      ),
    ];
    throw new Error(`Invalid research core environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}
