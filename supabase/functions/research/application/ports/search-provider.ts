import { SourceTypeSchema } from "@problem-hunter/contracts";
import { z } from "zod";

/** Every Source_Type except "official_statistics", which only the economic data port serves. */
export const SEARCHABLE_SOURCE_TYPES = [
  "community",
  "tech_community",
  "developer_issues",
  "reviews",
  "web",
] as const;

export const SearchRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(400),
    sourceType: z.enum(SEARCHABLE_SOURCE_TYPES),
    maxResults: z.number().int().min(1).max(20).default(10),
    searchDepth: z.enum(["basic", "advanced"]).default("basic"),
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
  })
  .strict();
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export const SearchResultSchema = z
  .object({
    url: z.string().url(),
    host: z.string().min(1),
    title: z.string().max(300),
    snippet: z.string().max(2000),
    sourceType: SourceTypeSchema,
    provider: z.literal("tavily"),
    relevanceScore: z.number().optional(),
    publishedAt: z.string().datetime().optional(),
    retrievedAt: z.string().datetime(),
  })
  .strict();
export type SearchResult = z.infer<typeof SearchResultSchema>;

export interface SearchProvider {
  search(request: SearchRequest): Promise<SearchResult[]>;
}
