import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type {
  AuditBatch,
  AuditSourceRow,
  ClaimAuditRow,
  ClaimInput,
  EvidenceInput,
  EvidenceStore,
} from "../application/ports/evidence-store.ts";
import type { InMemoryEvidenceData, SourceRec } from "./in-memory-evidence-data.ts";

export function toAuditSourceRow(source: SourceRec): AuditSourceRow {
  return {
    sourceId: source.id,
    sourceType: source.sourceType,
    canonicalUrl: source.canonicalUrl,
    contentHash: source.contentHash,
    extractedContent: source.extractedContent,
    accessibility: source.accessibility,
  };
}

/** Test double of the EvidenceStore. Rules and failure injection live in `InMemoryEvidenceData`. */
export class InMemoryEvidenceStore implements EvidenceStore {
  readonly #data: InMemoryEvidenceData;

  constructor(data: InMemoryEvidenceData) {
    this.#data = data;
  }

  upsertEvidence(
    sessionId: string,
    evidence: readonly EvidenceInput[],
  ): Promise<readonly string[]> {
    return this.#data.write("upsertEvidence", () =>
      this.#data.upsertEvidenceRows(sessionId, evidence),
    );
  }

  upsertClaims(
    sessionId: string,
    claims: readonly (ClaimInput & { readonly evidenceIds: readonly string[] })[],
  ): Promise<readonly string[]> {
    return this.#data.write("upsertClaims", () => this.#data.upsertClaimRows(sessionId, claims));
  }

  listClaimsForAudit(
    sessionId: string,
    afterDedupeKey: string | null,
    limit: number,
  ): Promise<readonly ClaimAuditRow[]> {
    return this.#data.read("listClaimsForAudit", () => {
      const t = this.#data.tables;
      return [...t.claims.values()]
        .filter(
          (claim) =>
            claim.sessionId === sessionId &&
            (afterDedupeKey === null || claim.dedupeKey > afterDedupeKey),
        )
        .sort((a, b) => (a.dedupeKey < b.dedupeKey ? -1 : a.dedupeKey > b.dedupeKey ? 1 : 0))
        .slice(0, Math.max(0, limit))
        .map((claim): ClaimAuditRow => {
          const links = [...t.claimEvidence.values()]
            .filter((link) => link.left === claim.id)
            .flatMap((link) => {
              const evidence = t.evidence.get(link.right);
              const source = evidence === undefined ? undefined : t.sources.get(evidence.sourceId);
              if (evidence === undefined || source === undefined || link.stance === undefined) {
                return [];
              }
              return [
                {
                  evidenceId: evidence.id,
                  stance: link.stance,
                  excerpt: evidence.excerpt,
                  excerptOrigin: evidence.excerptOrigin,
                  source: toAuditSourceRow(source),
                },
              ];
            });
          return {
            claimId: claim.id,
            dedupeKey: claim.dedupeKey,
            statement: claim.statement,
            claimType: claim.claimType,
            minIndependentSources: claim.minIndependentSources,
            auditStatus: claim.auditStatus,
            links,
          };
        });
    });
  }

  listOpportunityClaimLinks(
    sessionId: string,
  ): Promise<readonly { readonly opportunityId: string; readonly claimId: string }[]> {
    return this.#data.read("listOpportunityClaimLinks", () =>
      [...this.#data.tables.opportunityClaims.values()]
        .filter((link) => link.sessionId === sessionId)
        .map((link) => ({ opportunityId: link.left, claimId: link.right })),
    );
  }

  applyAuditBatch(
    sessionId: string,
    batch: AuditBatch,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    return this.#data.write("applyAuditBatch", () => {
      const d = this.#data;
      const t = d.tables;
      for (const entry of batch.accessibility) {
        d.resolve(t.sources, sessionId, entry.sourceId).accessibility = entry.status;
      }
      for (const entry of batch.duplicates) {
        const source = d.resolve(t.sources, sessionId, entry.sourceId);
        const original = d.resolve(t.sources, sessionId, entry.duplicateOfSourceId);
        source.duplicateOfSourceId = original.id;
      }
      for (const entry of batch.contradictions) {
        const claim = d.resolve(t.claims, sessionId, entry.claimId);
        const [evidenceId] = d.upsertEvidenceRows(sessionId, [entry.evidence]);
        const evidence = d.resolve(t.evidence, sessionId, evidenceId ?? "");
        d.link(t.claimEvidence, sessionId, claim, evidence, { stance: "contradicts" });
      }
      for (const entry of batch.claimStatuses) {
        d.resolve(t.claims, sessionId, entry.claimId).auditStatus = entry.auditStatus;
      }
      d.saveCheckpoint(sessionId, checkpoint);
    });
  }
}
