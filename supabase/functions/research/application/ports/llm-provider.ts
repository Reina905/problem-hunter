import { z } from "zod";
import type { ZodType } from "zod";

/**
 * Request data that can be validated structurally. `systemInstruction` is trusted;
 * `untrustedContent` holds retrieved text and never shares a field with it (Req 8.2).
 */
export const LLMRequestFieldsSchema = z.object({
  systemInstruction: z.string().min(1),
  untrustedContent: z.array(z.string()).max(50),
  temperature: z.number().min(0).max(2).optional(),
  // The upper bound is enforced by the Adapter against the configured ceiling.
  maxOutputTokens: z.number().int().min(1).optional(),
});

/** `outputSchema` is a validation rule rather than request data, so it sits outside the Zod object. */
export type LLMRequest<T = unknown> = z.infer<typeof LLMRequestFieldsSchema> & {
  readonly outputSchema: ZodType<T>;
};

export interface LLMResponse<T> {
  readonly value: T;
  readonly model: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface LLMProvider {
  generate<T>(request: LLMRequest<T>): Promise<LLMResponse<T>>;
}
