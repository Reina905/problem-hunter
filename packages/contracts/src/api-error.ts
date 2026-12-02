import { z } from "zod";

/**
 * Error body returned by every API endpoint. Deliberately has no field for
 * stack traces or internal details: `message` must be safe to show to users.
 */
export const ApiErrorSchema = z.object({
  /** Machine-readable error code, e.g. "VALIDATION_FAILED". */
  code: z.string().min(1),
  /** User-safe description. */
  message: z.string().min(1),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
