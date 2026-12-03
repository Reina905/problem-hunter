import {
  AUDIT_STATUSES,
  CLAIM_TYPES,
  EVIDENCE_CLASSES,
  EXCERPT_ORIGINS,
  SOURCE_TYPES,
} from "@problem-hunter/contracts";
import type {
  AuditStatus,
  ClaimType,
  EvidenceClass,
  ExcerptOrigin,
  SourceType,
} from "@problem-hunter/contracts";
import * as fc from "fast-check";
import type { CacheKind } from "../../application/ports/cache-provider.ts";

/**
 * Arbitraries of Property 1 (evidence relationship integrity). A sequence is plain data
 * over a tiny identifier pool, so generated operations collide often: the same source
 * persisted twice, a link between parents of different sessions, a status set on a claim
 * that was never persisted. The test of task 7.3 maps each operation onto the
 * In_Memory_Doubles (`InMemoryEvidenceData`, its stores, and `InMemoryCacheProvider`)
 * and decides which outcomes are rejections. Nothing here touches a double.
 *
 * References are pool coordinates, never real ids: the test resolves them to the ids the
 * doubles return, and an unresolved reference models a link to a row that does not exist.
 */

/** Two sessions, four sources, six claims, three excerpts, two pain points. */
export const SESSION_POOL = [0, 1] as const;
export const SOURCE_POOL_SIZE = 4;
export const CLAIM_POOL_SIZE = 6;
export const EXCERPT_POOL_SIZE = 3;
export const PAIN_POINT_POOL_SIZE = 2;
export const CACHE_KEY_POOL = ["key-a", "key-b", "key-c"] as const;
export const CACHE_CATEGORY_POOL = ["problems", "competitors"] as const;
const CACHE_KINDS: readonly CacheKind[] = ["search", "extraction", "ai_analysis"];

export type SessionIndex = (typeof SESSION_POOL)[number];

/** A Pool_Source slot. Persisting it in a session creates that session's own row. */
export interface SourceRef {
  readonly session: SessionIndex;
  readonly source: number;
}
/** An Evidence_Record is unique per (source, excerpt), so the pool coordinates identify it. */
export interface EvidenceRef extends SourceRef {
  readonly excerpt: number;
}
export interface ClaimRef {
  readonly session: SessionIndex;
  readonly claim: number;
}
export interface PainPointRef {
  readonly session: SessionIndex;
  readonly painPoint: number;
}

export type CacheInvalidationOperation =
  | { readonly kind: "invalidate_key"; readonly cacheKind: CacheKind; readonly cacheKey: string }
  | {
      readonly kind: "invalidate_category";
      readonly cacheKind: CacheKind;
      readonly category: string;
    }
  | { readonly kind: "invalidate_expired"; readonly cacheKind: CacheKind | "all" }
  | { readonly kind: "invalidate_session_analyses"; readonly session: SessionIndex };

export type EvidenceOperation =
  | {
      readonly kind: "persist_source";
      readonly ref: SourceRef;
      readonly sourceType: SourceType;
    }
  | {
      readonly kind: "persist_evidence";
      readonly ref: EvidenceRef;
      readonly excerptOrigin: ExcerptOrigin;
      readonly evidenceClass: EvidenceClass;
    }
  | {
      readonly kind: "persist_claim";
      readonly ref: ClaimRef;
      readonly claimType: ClaimType;
      readonly minIndependentSources: number;
    }
  /** The two refs may name different sessions: a cross-session pair the doubles must reject. */
  | {
      readonly kind: "link_evidence_to_claim";
      readonly claim: ClaimRef;
      readonly evidence: EvidenceRef;
    }
  | {
      readonly kind: "link_claim_to_pain_point";
      readonly claim: ClaimRef;
      readonly painPoint: PainPointRef;
    }
  | {
      readonly kind: "set_source_accessibility";
      readonly ref: SourceRef;
      readonly status: "accessible" | "inaccessible";
    }
  | {
      readonly kind: "set_claim_audit_status";
      readonly ref: ClaimRef;
      readonly auditStatus: AuditStatus;
    }
  | {
      readonly kind: "remove_link";
      readonly link: "claim_evidence" | "pain_point_claim";
      readonly claim: ClaimRef;
      readonly evidence: EvidenceRef;
      readonly painPoint: PainPointRef;
    }
  | CacheInvalidationOperation;

const sessionArbitrary: fc.Arbitrary<SessionIndex> = fc.constantFrom(...SESSION_POOL);
const sourceRefArbitrary: fc.Arbitrary<SourceRef> = fc.record({
  session: sessionArbitrary,
  source: fc.integer({ min: 0, max: SOURCE_POOL_SIZE - 1 }),
});
const evidenceRefArbitrary: fc.Arbitrary<EvidenceRef> = fc.record({
  session: sessionArbitrary,
  source: fc.integer({ min: 0, max: SOURCE_POOL_SIZE - 1 }),
  excerpt: fc.integer({ min: 0, max: EXCERPT_POOL_SIZE - 1 }),
});
const claimRefArbitrary: fc.Arbitrary<ClaimRef> = fc.record({
  session: sessionArbitrary,
  claim: fc.integer({ min: 0, max: CLAIM_POOL_SIZE - 1 }),
});
const painPointRefArbitrary: fc.Arbitrary<PainPointRef> = fc.record({
  session: sessionArbitrary,
  painPoint: fc.integer({ min: 0, max: PAIN_POINT_POOL_SIZE - 1 }),
});
const cacheKindArbitrary: fc.Arbitrary<CacheKind> = fc.constantFrom(...CACHE_KINDS);

export const cacheInvalidationOperationArbitrary: fc.Arbitrary<CacheInvalidationOperation> =
  fc.oneof(
    fc.record({
      kind: fc.constant("invalidate_key" as const),
      cacheKind: cacheKindArbitrary,
      cacheKey: fc.constantFrom(...CACHE_KEY_POOL),
    }),
    fc.record({
      kind: fc.constant("invalidate_category" as const),
      cacheKind: cacheKindArbitrary,
      category: fc.constantFrom(...CACHE_CATEGORY_POOL),
    }),
    fc.record({
      kind: fc.constant("invalidate_expired" as const),
      cacheKind: fc.constantFrom<CacheKind | "all">(...CACHE_KINDS, "all"),
    }),
    fc.record({
      kind: fc.constant("invalidate_session_analyses" as const),
      session: sessionArbitrary,
    }),
  );

export const evidenceOperationArbitrary: fc.Arbitrary<EvidenceOperation> = fc.oneof(
  { arbitrary: persistSourceArbitrary(), weight: 4 },
  { arbitrary: persistEvidenceArbitrary(), weight: 4 },
  { arbitrary: persistClaimArbitrary(), weight: 4 },
  { arbitrary: linkEvidenceArbitrary(), weight: 5 },
  { arbitrary: linkPainPointArbitrary(), weight: 2 },
  { arbitrary: accessibilityArbitrary(), weight: 3 },
  { arbitrary: auditStatusArbitrary(), weight: 4 },
  { arbitrary: removeLinkArbitrary(), weight: 2 },
  { arbitrary: cacheInvalidationOperationArbitrary, weight: 3 },
);

/** Sequences are long enough to reach persist, link, verify, then degrade, in order. */
export const evidenceOperationSequenceArbitrary: fc.Arbitrary<readonly EvidenceOperation[]> =
  fc.array(evidenceOperationArbitrary, { minLength: 20, maxLength: 40, size: "max" });

function persistSourceArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("persist_source" as const),
    ref: sourceRefArbitrary,
    sourceType: fc.constantFrom(...SOURCE_TYPES),
  });
}

function persistEvidenceArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("persist_evidence" as const),
    ref: evidenceRefArbitrary,
    excerptOrigin: fc.constantFrom(...EXCERPT_ORIGINS),
    evidenceClass: fc.constantFrom(...EVIDENCE_CLASSES),
  });
}

function persistClaimArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("persist_claim" as const),
    ref: claimRefArbitrary,
    claimType: fc.constantFrom(...CLAIM_TYPES),
    minIndependentSources: fc.integer({ min: 1, max: 3 }),
  });
}

function linkEvidenceArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("link_evidence_to_claim" as const),
    claim: claimRefArbitrary,
    evidence: evidenceRefArbitrary,
  });
}

function linkPainPointArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("link_claim_to_pain_point" as const),
    claim: claimRefArbitrary,
    painPoint: painPointRefArbitrary,
  });
}

function accessibilityArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("set_source_accessibility" as const),
    ref: sourceRefArbitrary,
    status: fc.constantFrom("accessible" as const, "inaccessible" as const),
  });
}

function auditStatusArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("set_claim_audit_status" as const),
    ref: claimRefArbitrary,
    // `verified` is drawn as often as any status so the verified rule is hit often.
    auditStatus: fc.constantFrom(...AUDIT_STATUSES),
  });
}

function removeLinkArbitrary(): fc.Arbitrary<EvidenceOperation> {
  return fc.record({
    kind: fc.constant("remove_link" as const),
    link: fc.constantFrom("claim_evidence" as const, "pain_point_claim" as const),
    claim: claimRefArbitrary,
    evidence: evidenceRefArbitrary,
    painPoint: painPointRefArbitrary,
  });
}
