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

/** No defaults: every value comes from backend configuration (see `.env.example`). */
export const ApplicationEnvSchema = z.object({
  EXPORT_LIMIT_ANONYMOUS_PER_PERIOD: positiveSafeInt,
  EXPORT_LIMIT_USER_PER_PERIOD: positiveSafeInt,
  EXPORT_LIMIT_PERIOD_SECONDS: positiveSafeInt,
  EXPORT_MAX_BYTES: positiveSafeInt,
  LIBRARY_PAGE_SIZE_MAX: positiveSafeInt,
});
export type ApplicationEnv = z.infer<typeof ApplicationEnvSchema>;

/**
 * Validates the Application server environment. On failure the thrown error
 * names only the offending variables; no value is ever included.
 */
export function parseApplicationEnv(raw: Record<string, string | undefined>): ApplicationEnv {
  const result = ApplicationEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [
      ...new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : issue.message,
        ),
      ),
    ];
    throw new Error(`Invalid application environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}
