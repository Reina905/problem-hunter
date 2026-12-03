import { z } from "zod";

/**
 * Source categories used to restrict search and tag normalized results.
 * Hacker News maps to `tech_community`, GitHub Issues to `developer_issues`.
 */
export const SOURCE_TYPES = [
  "community",
  "tech_community",
  "developer_issues",
  "reviews",
  "web",
  "official_statistics",
] as const;

export const SourceTypeSchema = z.enum(SOURCE_TYPES);

export type SourceType = z.infer<typeof SourceTypeSchema>;
