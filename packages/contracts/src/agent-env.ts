import { z } from "zod";

/**
 * Positive safe integer read from an environment string. Messages are static so
 * that no attempted value can ever appear in an error. Same definition as the
 * Foundation helper, kept local (as in the other env modules) so that no other
 * module's public surface changes.
 */
const positiveSafeInt = z
  .string()
  .regex(/^\d+$/, "must be a positive safe integer")
  .transform(Number)
  .refine((value) => Number.isSafeInteger(value) && value > 0, "must be a positive safe integer");

/** No defaults: every value comes from backend configuration (see `.env.example`). */
export const AgentEnvSchema = z
  .object({
    PAIN_POINTS_MAX: positiveSafeInt,
    COMPETITORS_PER_PAIN_POINT_MAX: positiveSafeInt,
    OPPORTUNITIES_PER_PAIN_POINT_MAX: positiveSafeInt,
    EVIDENCE_EXCERPT_MAX_CHARS: positiveSafeInt,
    AGENT_TIME_MARGIN_MS: positiveSafeInt,
    RESULTS_PAGE_SIZE_MAX: positiveSafeInt,
  })
  .strict();
export type AgentEnv = z.infer<typeof AgentEnvSchema>;

/**
 * Validates the agent environment. On failure the thrown error names only the
 * offending variables; no value, valid or invalid, is ever included.
 */
export function parseAgentEnv(raw: Record<string, string | undefined>): AgentEnv {
  // The raw record is usually the whole process environment, so select only
  // this schema's variables before applying the strict schema.
  const selected = Object.fromEntries(
    Object.keys(AgentEnvSchema.shape)
      .filter((key) => raw[key] !== undefined)
      .map((key) => [key, raw[key]]),
  );
  const result = AgentEnvSchema.safeParse(selected);
  if (!result.success) {
    const names = [
      ...new Set(
        result.error.issues.flatMap((issue) => {
          if (issue.code === "unrecognized_keys") {
            // Name the unexpected keys only; their values are never read.
            return issue.keys;
          }
          return [issue.path.length > 0 ? issue.path.join(".") : issue.message];
        }),
      ),
    ];
    throw new Error(`Invalid agent environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}
