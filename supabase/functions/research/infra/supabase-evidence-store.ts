import {
  AuditStatusSchema,
  ClaimTypeSchema,
  ExcerptOriginSchema,
  SourceAccessibilitySchema,
  SourceTypeSchema,
  StanceSchema,
} from "@problem-hunter/contracts";
import { z } from "zod";
import {
  PersistenceError,
  StageCheckpointSchema,
} from "../application/agents/shared/checkpoint-schemas.ts";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type {
  AuditBatch,
  ClaimAuditRow,
  ClaimInput,
  EvidenceInput,
  EvidenceStore,
} from "../application/ports/evidence-store.ts";
import { excerptHash } from "../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../domain/evidence/text-normalize.ts";
import type { RpcClient } from "./supabase-client.ts";
import { callPersistenceRpc, parseResult } from "./supabase-persistence-rpc.ts";

const IdListSchema = z.array(z.string().uuid());

/** `persist_embedded_findings` has OUT parameters; PostgREST returns one object (or a one-row array). */
const EmbeddedResultSchema = z
  .union([
    z.object({ o_evidence_ids: IdListSchema }),
    z.tuple([z.object({ o_evidence_ids: IdListSchema })]),
  ])
  .transform((value) => (Array.isArray(value) ? value[0] : value).o_evidence_ids);

const AuditSourceSchema = z.object({
  sourceId: z.string().uuid(),
  sourceType: SourceTypeSchema,
  canonicalUrl: z.string(),
  contentHash: z.string().nullable(),
  extractedContent: z.string().nullable(),
  accessibility: SourceAccessibilitySchema,
});

const ClaimAuditRowsSchema = z.array(
  z.object({
    claimId: z.string().uuid(),
    dedupeKey: z.string(),
    statement: z.string(),
    claimType: ClaimTypeSchema,
    minIndependentSources: z.number().int().positive(),
    auditStatus: AuditStatusSchema,
    links: z.array(
      z.object({
        evidenceId: z.string().uuid(),
        stance: StanceSchema,
        excerpt: z.string(),
        excerptOrigin: ExcerptOriginSchema,
        source: AuditSourceSchema,
      }),
    ),
  }),
);

const OpportunityClaimLinksSchema = z.array(
  z.object({ opportunityId: z.string().uuid(), claimId: z.string().uuid() }),
);

/** The evidence payload element the SQL functions expect, with the hash computed by the Domain_Layer. */
function evidencePayload(input: EvidenceInput): Record<string, unknown> {
  return {
    sourceId: input.sourceId,
    excerpt: input.excerpt,
    excerptOrigin: input.excerptOrigin,
    evidenceClass: input.evidenceClass,
    excerptHash: excerptHash(input.excerpt),
  };
}

/**
 * EvidenceStore over the evidence and audit database functions. Dedupe keys and
 * excerpt hashes are computed here with the Domain_Layer so the database and
 * TypeScript never disagree on a normalized key.
 */
export class SupabaseEvidenceStore implements EvidenceStore {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async upsertEvidence(
    sessionId: string,
    evidence: readonly EvidenceInput[],
  ): Promise<readonly string[]> {
    if (evidence.length === 0) return [];
    const data = await callPersistenceRpc(this.#client, "persist_embedded_findings", {
      p_session_id: sessionId,
      p_evidence: evidence.map(evidencePayload),
      p_claims: [],
    });
    const ids = parseResult(EmbeddedResultSchema, data);
    if (ids.length !== evidence.length) throw new PersistenceError("bad_result");
    return ids;
  }

  async upsertClaims(
    sessionId: string,
    claims: readonly (ClaimInput & { readonly evidenceIds: readonly string[] })[],
  ): Promise<readonly string[]> {
    if (claims.length === 0) return [];
    const data = await callPersistenceRpc(this.#client, "upsert_claims_with_evidence", {
      p_session_id: sessionId,
      p_claims: claims.map((claim) => ({
        statement: claim.statement,
        claimType: claim.claimType,
        minIndependentSources: claim.minIndependentSources,
        dedupeKey: normalizeKey(claim.statement),
        evidenceIds: claim.evidenceIds,
      })),
    });
    const ids = parseResult(IdListSchema, data);
    if (ids.length !== claims.length) throw new PersistenceError("bad_result");
    return ids;
  }

  async listClaimsForAudit(
    sessionId: string,
    afterDedupeKey: string | null,
    limit: number,
  ): Promise<readonly ClaimAuditRow[]> {
    const data = await callPersistenceRpc(this.#client, "list_claims_for_audit", {
      p_session_id: sessionId,
      p_after_dedupe_key: afterDedupeKey,
      p_limit: limit,
    });
    return parseResult(ClaimAuditRowsSchema, data);
  }

  async listOpportunityClaimLinks(
    sessionId: string,
  ): Promise<readonly { readonly opportunityId: string; readonly claimId: string }[]> {
    const data = await callPersistenceRpc(this.#client, "list_opportunity_claim_links", {
      p_session_id: sessionId,
    });
    return parseResult(OpportunityClaimLinksSchema, data);
  }

  async applyAuditBatch(
    sessionId: string,
    batch: AuditBatch,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    await callPersistenceRpc(this.#client, "apply_audit_batch", {
      p_session_id: sessionId,
      p_batch: {
        accessibility: batch.accessibility,
        duplicates: batch.duplicates,
        contradictions: batch.contradictions.map((entry) => ({
          claimId: entry.claimId,
          evidence: evidencePayload(entry.evidence),
        })),
        claimStatuses: batch.claimStatuses,
      },
      p_checkpoint: StageCheckpointSchema.parse(checkpoint),
    });
  }
}

export function makeSupabaseEvidenceStore(client: RpcClient): SupabaseEvidenceStore {
  return new SupabaseEvidenceStore(client);
}
