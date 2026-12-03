import { z } from "zod";

export const ExtractionRequestSchema = z.object({ url: z.string().min(1).max(2048) }).strict();
export type ExtractionRequest = z.infer<typeof ExtractionRequestSchema>;

export const ExtractedContentSchema = z
  .object({
    url: z.string().url(),
    host: z.string().min(1),
    text: z.string(),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    truncated: z.boolean(),
    provider: z.literal("tavily"),
    extractedAt: z.string().datetime(),
  })
  .strict();
export type ExtractedContent = z.infer<typeof ExtractedContentSchema>;

export interface ExtractionProvider {
  extract(request: ExtractionRequest): Promise<ExtractedContent>;
}
