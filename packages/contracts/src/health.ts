import { z } from "zod";

/** Response body of the Health Edge Function. */
export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("problem-hunter-health"),
  timestamp: z.string().datetime(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
