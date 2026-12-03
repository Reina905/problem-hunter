import {
  AuditStatusSchema,
  ClaimTypeSchema,
  EvidenceClassSchema,
  ExcerptOriginSchema,
} from "@problem-hunter/contracts";
import type {
  AuditStatus,
  ClaimType,
  ExcerptOrigin,
  SourceAccessibility,
  SourceType,
  Stance,
} from "@problem-hunter/contracts";
import { z } from "zod";
import type { StageCheckpoint } from "./checkpoint-store.ts";

/**
 * Placement note (task 6.1): the evidence and claim input types are defined here,
 * in the Port module, because every unit type in `findings-store.ts` embeds them
 * and the handler modules import the Ports, not the reverse. No module under
 * `agents/` is imported from a Port, so no cycle can form.
 */

/** Upper bound of an Excerpt; equals the contracts ceiling. */
const EXCERPT_MAX = 2000;

export const EvidenceInputSchema = z
  .object({
    sourceId: z.string().uuid(),
    /** Verbatim span of the source, already verified by the handler. */
    excerpt: z.string().min(1).max(EXCERPT_MAX),
    excerptOrigin: ExcerptOriginSchema,
    evidenceClass: EvidenceClassSchema,
  })
  .strict();
export type EvidenceInput = z.infer<typeof EvidenceInputSchema>;

export const ClaimInputSchema = z
  .object({
    statement: z.string().min(1).max(500),
    claimType: ClaimTypeSchema,
    minIndependentSources: z.number().int().positive().max(10),
    /** Indexes into the evidence list of the same unit. Each link has stance `supports`. */
    evidence: z.array(z.number().int().nonnegative()).max(20),
  })
  .strict();
export type ClaimInput = z.infer<typeof ClaimInputSchema>;

/** One Pool_Source, as the Evidence_Auditor needs it to re-check an Excerpt. */
export interface AuditSourceRow {
  readonly sourceId: string;
  readonly sourceType: SourceType;
  readonly canonicalUrl: string;
  readonly contentHash: string | null;
  readonly extractedContent: string | null;
  readonly accessibility: SourceAccessibility;
}

export interface ClaimAuditLinkRow {
  readonly evidenceId: string;
  readonly stance: Stance;
  readonly excerpt: string;
  readonly excerptOrigin: ExcerptOrigin;
  readonly source: AuditSourceRow;
}

/** One Claim with its linked evidence, in ascending `dedupeKey` order. */
export interface ClaimAuditRow {
  readonly claimId: string;
  readonly dedupeKey: string;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly minIndependentSources: number;
  readonly auditStatus: AuditStatus;
  readonly links: readonly ClaimAuditLinkRow[];
}

export const AuditBatchSchema = z
  .object({
    /** Sources whose accessibility was determined. `unchecked` is never written. */
    accessibility: z
      .array(
        z
          .object({ sourceId: z.string().uuid(), status: z.enum(["accessible", "inaccessible"]) })
          .strict(),
      )
      .max(100),
    duplicates: z
      .array(
        z.object({ sourceId: z.string().uuid(), duplicateOfSourceId: z.string().uuid() }).strict(),
      )
      .max(100),
    /** Contradicting links. The Excerpt has already verified against its source. */
    contradictions: z
      .array(z.object({ claimId: z.string().uuid(), evidence: EvidenceInputSchema }).strict())
      .max(200),
    claimStatuses: z
      .array(z.object({ claimId: z.string().uuid(), auditStatus: AuditStatusSchema }).strict())
      .max(200),
  })
  .strict();
export type AuditBatch = z.infer<typeof AuditBatchSchema>;

export interface EvidenceStore {
  /** Idempotent by (sourceId, excerptHash). Rejects a source of another session. Returns ids in input order. */
  upsertEvidence(sessionId: string, evidence: readonly EvidenceInput[]): Promise<readonly string[]>;
  /** Idempotent by (session, dedupeKey). Type and status of an existing claim never change. Returns ids in input order. */
  upsertClaims(
    sessionId: string,
    claims: readonly (ClaimInput & { readonly evidenceIds: readonly string[] })[],
  ): Promise<readonly string[]>;
  listClaimsForAudit(
    sessionId: string,
    afterDedupeKey: string | null,
    limit: number,
  ): Promise<readonly ClaimAuditRow[]>;
  listOpportunityClaimLinks(
    sessionId: string,
  ): Promise<readonly { readonly opportunityId: string; readonly claimId: string }[]>;
  /** One transaction: accessibility, duplicate marks, contradicting links, claim statuses, checkpoint. */
  applyAuditBatch(sessionId: string, batch: AuditBatch, checkpoint: StageCheckpoint): Promise<void>;
}
