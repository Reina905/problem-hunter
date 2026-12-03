import { z } from "zod";
import {
  ClaimTypeSchema,
  EvidenceClassSchema,
  ExcerptOriginSchema,
  LevelSchema,
} from "@problem-hunter/contracts";
import { noUrl } from "../shared/no-url.ts";

// Output_Schemas of the Pain Hunter (Requirements 9.4, 9.9, 10.2, 11.3, 12.8, 13.5).
// Strict objects, bounded strings and arrays, no URL anywhere (noUrl on every string),
// no quotation field in the audience output. Each carries schemaVersion and insufficientEvidence.

export const PAIN_HUNTER_SCHEMA_VERSION = 1 as const;

const MAX_EXCERPT_CHARS = 2000; // Fixed ceiling; the configured limit is checked by the verifier.

const shortText = (max: number) => noUrl(z.string().trim().min(1).max(max));
const longText = (max: number) => noUrl(z.string().trim().min(1).max(max));

/** Source_Handle, assigned per request: S01, S02, ... */
const HandleSchema = z.string().regex(/^S\d{2,3}$/);

const Common = {
  schemaVersion: z.literal(PAIN_HUNTER_SCHEMA_VERSION),
  insufficientEvidence: z.boolean(),
};

// ---------- audience ----------

const SearchableSourceTypeSchema = z.enum([
  "community",
  "tech_community",
  "developer_issues",
  "reviews",
  "web",
]);

const QueryPlanEntrySchema = z
  .object({
    stage: z.enum(["pain_discovery", "pain_validation", "market_research", "market_gap_analysis"]),
    language: shortText(35),
    text: noUrl(z.string().min(1).max(400)),
    sourceType: SearchableSourceTypeSchema,
  })
  .strict();

const MarketPhrasesSchema = z
  .object({
    language: shortText(35),
    alternatives: z.array(shortText(120)).max(8),
    pricing: z.array(shortText(120)).max(8),
    complaints: z.array(shortText(120)).max(8),
  })
  .strict();

/** Audience_Profile is an interpretation: there is deliberately no quotation or fact field. */
export const AudienceOutputSchema = z
  .object({
    ...Common,
    summary: longText(1200),
    segments: z.array(shortText(200)).max(8),
    communities: z.array(shortText(120)).max(12),
    vocabulary: z.array(shortText(80)).max(30),
    queryPlan: z.array(QueryPlanEntrySchema).max(24),
    marketPhrases: z.array(MarketPhrasesSchema).max(10),
  })
  .strict();

export type AudienceOutput = z.infer<typeof AudienceOutputSchema>;

// ---------- evidence and claims (discovery and validation) ----------

const EvidenceItemSchema = z
  .object({
    handle: HandleSchema,
    excerpt: noUrl(z.string().min(1).max(MAX_EXCERPT_CHARS)),
    origin: ExcerptOriginSchema,
    class: EvidenceClassSchema,
  })
  .strict();

const ClaimItemSchema = z
  .object({
    statement: shortText(500),
    type: ClaimTypeSchema,
    /** Indexes into the evidence array of the same pain point (or output, for validation). */
    evidenceRefs: z.array(z.number().int().min(0).max(19)).min(1).max(10),
    /** True when the claim asserts recurrence or a pattern (min_independent_sources = 2). */
    assertsPattern: z.boolean(),
  })
  .strict();

// ---------- discovery ----------

const PainPointItemSchema = z
  .object({
    title: shortText(160),
    description: longText(1200),
    affectedAudience: shortText(300),
    category: shortText(60),
    consequences: z.array(shortText(300)).max(8),
    currentSolutions: z.array(shortText(300)).max(8),
    evidence: z.array(EvidenceItemSchema).min(1).max(20),
    claims: z.array(ClaimItemSchema).max(12),
  })
  .strict();

export const DiscoveryOutputSchema = z
  .object({
    ...Common,
    painPoints: z.array(PainPointItemSchema).max(10),
  })
  .strict();

export type DiscoveryOutput = z.infer<typeof DiscoveryOutputSchema>;

// ---------- validation ----------

export const ValidationOutputSchema = z
  .object({
    ...Common,
    intensity: LevelSchema,
    intensityRationale: shortText(500),
    evidence: z.array(EvidenceItemSchema).max(20),
    claims: z.array(ClaimItemSchema).max(12),
  })
  .strict();

export type ValidationOutput = z.infer<typeof ValidationOutputSchema>;
