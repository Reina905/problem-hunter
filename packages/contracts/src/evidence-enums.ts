import { z } from "zod";

/** Evidence and Opportunities enums. Values match the database CHECK constraints. */

export const CLAIM_TYPES = ["fact", "interpretation", "estimate", "hypothesis"] as const;
export const ClaimTypeSchema = z.enum(CLAIM_TYPES);
export type ClaimType = z.infer<typeof ClaimTypeSchema>;

export const AUDIT_STATUSES = [
  "verified",
  "partially_supported",
  "unsupported",
  "contradicted",
  "needs_review",
] as const;
export const AuditStatusSchema = z.enum(AUDIT_STATUSES);
export type AuditStatus = z.infer<typeof AuditStatusSchema>;

export const STANCES = ["supports", "contradicts"] as const;
export const StanceSchema = z.enum(STANCES);
export type Stance = z.infer<typeof StanceSchema>;

export const SOURCE_ACCESSIBILITY = ["unchecked", "accessible", "inaccessible"] as const;
export const SourceAccessibilitySchema = z.enum(SOURCE_ACCESSIBILITY);
export type SourceAccessibility = z.infer<typeof SourceAccessibilitySchema>;

export const EXCERPT_ORIGINS = ["extracted_content", "search_snippet"] as const;
export const ExcerptOriginSchema = z.enum(EXCERPT_ORIGINS);
export type ExcerptOrigin = z.infer<typeof ExcerptOriginSchema>;

export const EVIDENCE_CLASSES = ["direct", "commercial", "contextual"] as const;
export const EvidenceClassSchema = z.enum(EVIDENCE_CLASSES);
export type EvidenceClass = z.infer<typeof EvidenceClassSchema>;

export const VALIDATION_STATUSES = ["candidate", "validated", "weak"] as const;
export const ValidationStatusSchema = z.enum(VALIDATION_STATUSES);
export type ValidationStatus = z.infer<typeof ValidationStatusSchema>;

export const OBSERVED_FREQUENCIES = ["isolated", "recurring", "widespread"] as const;
export const ObservedFrequencySchema = z.enum(OBSERVED_FREQUENCIES);
export type ObservedFrequency = z.infer<typeof ObservedFrequencySchema>;

/** Intensity and confidence levels. */
export const LEVELS = ["low", "medium", "high"] as const;
export const LevelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof LevelSchema>;

export const COVERAGES = ["none", "partial", "full"] as const;
export const CoverageSchema = z.enum(COVERAGES);
export type Coverage = z.infer<typeof CoverageSchema>;

export const PRICING_STATUSES = ["documented", "unavailable"] as const;
export const PricingStatusSchema = z.enum(PRICING_STATUSES);
export type PricingStatus = z.infer<typeof PricingStatusSchema>;

export const SCORE_DIMENSIONS = [
  "frequency",
  "pain_intensity",
  "existing_spending",
  "willingness_to_pay",
  "market_size",
  "competition",
  "accessibility",
  "feasibility",
] as const;
export const ScoreDimensionSchema = z.enum(SCORE_DIMENSIONS);
export type ScoreDimension = z.infer<typeof ScoreDimensionSchema>;

export const LIMITATION_CODES = [
  "allotment_exhausted",
  "stage_truncated",
  "single_source_type",
  "no_sources_found",
  "insufficient_evidence",
  "items_discarded",
  "no_validated_pain_points",
  "no_gap_found",
  "no_economic_context",
  "commercial_viability_unproven",
  "persona_rejected",
  "audit_incomplete",
] as const;
export const LimitationCodeSchema = z.enum(LIMITATION_CODES);
export type LimitationCode = z.infer<typeof LimitationCodeSchema>;
