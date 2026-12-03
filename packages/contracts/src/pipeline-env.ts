import { z } from "zod";

/**
 * Positive safe integer read from an environment string. Messages are static so
 * that no attempted value can ever appear in an error. Duplicated from
 * `research-core-env.ts` to avoid widening that module's public surface.
 */
const positiveSafeInt = z
  .string()
  .regex(/^\d+$/, "must be a positive safe integer")
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value > 0, "must be a positive safe integer");

const secretAtLeast32Chars = z.string().min(32, "must be at least 32 characters");

/** No defaults: every value comes from backend configuration (see `.env.example`). */
export const PipelineEnvSchema = z
  .object({
    // Job and worker (Decisions D5, D26; INT-6)
    STAGE_LEASE_SECONDS: positiveSafeInt,
    PIPELINE_WORKER_BUDGET_MS: positiveSafeInt,
    STAGE_MAX_ATTEMPTS: positiveSafeInt,
    STAGE_RETRY_BASE_DELAY_SECONDS: positiveSafeInt,
    STAGE_RETRY_MAX_DELAY_SECONDS: positiveSafeInt,
    WORKER_BATCH_SIZE: positiveSafeInt,
    SESSION_STALL_TIMEOUT_SECONDS: positiveSafeInt,
    RECOVERY_SWEEP_BATCH_SIZE: positiveSafeInt,
    // Cache categories (Decision D10)
    CACHE_TTL_SEARCH_PROBLEMS: positiveSafeInt,
    CACHE_TTL_SEARCH_GENERAL: positiveSafeInt,
    CACHE_TTL_SEARCH_COMPETITORS: positiveSafeInt,
    CACHE_TTL_SEARCH_PRICING: positiveSafeInt,
    CACHE_TTL_SEARCH_TIME_SENSITIVE: positiveSafeInt,
    CACHE_TTL_EXTRACTION_COMMUNITY: positiveSafeInt,
    CACHE_TTL_EXTRACTION_ARTICLE: positiveSafeInt,
    CACHE_TTL_EXTRACTION_DOCUMENTATION: positiveSafeInt,
    CACHE_TTL_EXTRACTION_PRICING: positiveSafeInt,
    // Locks (Decision D12)
    CACHE_LOCK_TTL_SECONDS: positiveSafeInt,
    CACHE_LOCK_WAIT_TIMEOUT_MS: positiveSafeInt,
    CACHE_LOCK_POLL_INTERVAL_MS: positiveSafeInt,
    // Progress (Decision D23)
    PROGRESS_MIN_INTERVAL_MS: positiveSafeInt,
    // Internal secrets (Decision D22)
    PIPELINE_WORKER_SECRET: secretAtLeast32Chars,
    CACHE_ADMIN_SECRET: secretAtLeast32Chars,
  })
  .refine((env) => env.PIPELINE_WORKER_BUDGET_MS < env.STAGE_LEASE_SECONDS * 1000, {
    message: "PIPELINE_WORKER_BUDGET_MS must be smaller than STAGE_LEASE_SECONDS * 1000",
  })
  .refine((env) => env.STAGE_RETRY_MAX_DELAY_SECONDS >= env.STAGE_RETRY_BASE_DELAY_SECONDS, {
    message:
      "STAGE_RETRY_MAX_DELAY_SECONDS must not be smaller than STAGE_RETRY_BASE_DELAY_SECONDS",
  })
  .refine((env) => env.SESSION_STALL_TIMEOUT_SECONDS > env.STAGE_LEASE_SECONDS, {
    message: "SESSION_STALL_TIMEOUT_SECONDS must be greater than STAGE_LEASE_SECONDS",
  });
export type PipelineEnv = z.infer<typeof PipelineEnvSchema>;

/**
 * Validates the Research Pipeline environment. On failure the thrown error names
 * only the offending variables (or the violated cross-field rule, which names
 * both variables); no value, valid or invalid, is ever included.
 */
export function parsePipelineEnv(raw: Record<string, string | undefined>): PipelineEnv {
  const result = PipelineEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [
      ...new Set(
        result.error.issues.map((issue) =>
          issue.path.length > 0 ? issue.path.join(".") : issue.message,
        ),
      ),
    ];
    throw new Error(`Invalid pipeline environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}
