import { z } from "zod";

import { ResearchConfigurationSchema } from "./research-configuration.ts";
import { SessionStatusSchema } from "./session-status.ts";

/** Why a research session ended in the Failed status. */
export const FAILURE_CODES = [
  "provider_error",
  "invalid_output",
  "timeout",
  "limit_exceeded",
  "internal_error",
  /** The owner stopped the research before it finished. */
  "cancelled",
] as const;

export const FailureCodeSchema = z.enum(FAILURE_CODES);

export type FailureCode = z.infer<typeof FailureCodeSchema>;

/**
 * The public representation of a research session. Strict: it carries no owner
 * identifier, credential, credential hash, or cause, and any extra field is rejected.
 */
export const SessionViewSchema = z.strictObject({
  id: z.string().uuid(),
  status: SessionStatusSchema,
  configuration: ResearchConfigurationSchema,
  scope: z.literal("standard"),
  failureCode: FailureCodeSchema.optional(),
  isSaved: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type SessionView = z.infer<typeof SessionViewSchema>;

/** Response of `research-cancel`: the session after the stop, and whether this call stopped it. */
export const ResearchCancelResponseSchema = z.object({
  session: SessionViewSchema,
  outcome: z.enum(["cancelled", "already_terminal"]),
});
export type ResearchCancelResponse = z.infer<typeof ResearchCancelResponseSchema>;
