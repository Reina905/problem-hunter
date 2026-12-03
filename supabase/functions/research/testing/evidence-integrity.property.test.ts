// Feature: evidence-and-opportunities, Property 1: Evidence relationships stay intact under every generated operation sequence
// Validates: Requirements 7.4, 8.1, 8.2, 14.4, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.7
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import {
  evidenceOperationSequenceArbitrary,
  type ClaimRef,
  type EvidenceOperation,
  type EvidenceRef,
  type PainPointRef,
  type SessionIndex,
  type SourceRef,
} from "./arbitraries/evidence-operations.arbitrary.ts";
import {
  EvidenceDataError,
  InMemoryEvidenceData,
  type EvidenceTables,
} from "./in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "./in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "./in-memory-findings-store.ts";
import { InMemoryResultsReader } from "./in-memory-results-reader.ts";
import { createInMemoryCacheProviderHarness } from "./in-memory-cache-provider.ts";
import type {
  ClaimType,
  EvidenceClass,
  ExcerptOrigin,
  SourceType,
} from "@problem-hunter/contracts";
import type { CacheKind } from "../application/ports/cache-provider.ts";

const NUM_RUNS = 100;
const CACHE_KINDS: readonly CacheKind[] = ["search", "extraction", "ai_analysis"];

/** Parents of every link table, as [left table, right table]. */
const LINK_PARENTS = {
  claimEvidence: ["claims", "evidence"],
  painPointEvidence: ["painPoints", "evidence"],
  painPointClaims: ["painPoints", "claims"],
  competitorPainPoints: ["competitors", "painPoints"],
  competitorClaims: ["competitors", "claims"],
  marketGapClaims: ["marketGaps", "claims"],
  opportunityMarketGaps: ["opportunities", "marketGaps"],
  opportunityCompetitors: ["opportunities", "competitors"],
  opportunityClaims: ["opportunities", "claims"],
} as const satisfies Record<string, readonly [keyof EvidenceTables, keyof EvidenceTables]>;

let checkpointSequence = 0;
const nextCheckpoint = (): StageCheckpoint => ({
  stage: "pain_discovery",
  version: 1,
  sequence: ++checkpointSequence,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 0,
  cursor: { batchIndex: 0 },
});

/** Independent oracle for the verified rule (Requirement 8.1), reading raw tables. */
function hasAccessibleSupport(t: EvidenceTables, claimId: string): boolean {
  for (const link of t.claimEvidence.values()) {
    if (link.left !== claimId || link.stance !== "supports") continue;
    const evidence = t.evidence.get(link.right);
    const source = evidence === undefined ? undefined : t.sources.get(evidence.sourceId);
    if (evidence?.excerptOrigin === "extracted_content" && source?.accessibility === "accessible") {
      return true;
    }
  }
  return false;
}

function sortedIds(table: ReadonlyMap<string, unknown>): string[] {
  return [...table.keys()].sort();
}

function snapshot(data: InMemoryEvidenceData): EvidenceTables {
  return structuredClone(data.tables);
}

/** Every invariant of Property 1 that is checkable on the tables alone. */
function expectTableInvariants(data: InMemoryEvidenceData): void {
  const t = data.tables;
  for (const [tableName, [leftName, rightName]] of Object.entries(LINK_PARENTS)) {
    const links = t[tableName as keyof typeof LINK_PARENTS];
    const left = t[leftName];
    const right = t[rightName];
    for (const link of links.values()) {
      const leftRow = left.get(link.left);
      const rightRow = right.get(link.right);
      expect(leftRow, `${tableName}.left`).toBeDefined();
      expect(rightRow, `${tableName}.right`).toBeDefined();
      expect(leftRow?.sessionId).toBe(link.sessionId);
      expect(rightRow?.sessionId).toBe(link.sessionId);
    }
  }
  for (const evidence of t.evidence.values()) {
    expect(t.sources.get(evidence.sourceId)?.sessionId).toBe(evidence.sessionId);
  }
  for (const claim of t.claims.values()) {
    if (claim.auditStatus !== "verified") continue;
    expect(claim.claimType).toBe("fact");
    expect(hasAccessibleSupport(t, claim.id)).toBe(true);
  }
}

async function expectRejected(
  attempt: () => Promise<unknown>,
  data: InMemoryEvidenceData,
  code: string,
): Promise<void> {
  const before = snapshot(data);
  const counts = data.rowCounts();
  let thrown: unknown;
  try {
    await attempt();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(EvidenceDataError);
  expect((thrown as EvidenceDataError).code).toBe(code);
  expect(data.tables).toEqual(before);
  expect(data.rowCounts()).toEqual(counts);
}

async function runSequence(operations: readonly EvidenceOperation[]): Promise<void> {
  const data = new InMemoryEvidenceData();
  const evidenceStore = new InMemoryEvidenceStore(data);
  const findings = new InMemoryFindingsStore(data);
  const reader = new InMemoryResultsReader(data);
  const { provider: cache, advanceSeconds } = createInMemoryCacheProviderHarness();
  const sessions: readonly [string, string] = [data.createSession(), data.createSession()];
  const sessionId = (index: SessionIndex): string => sessions[index];

  // Cache entries of every kind, some short-lived, so each invalidation mode has rows to delete.
  for (const kind of CACHE_KINDS) {
    let n = 0;
    for (const key of ["key-a", "key-b", "key-c"]) {
      for (const category of ["problems", "competitors"]) {
        await cache.set(kind, key + category, "value", category, n++ % 2 === 0 ? 1 : 3600, {
          scopeId: sessions[n % 2],
        });
      }
      await cache.set(kind, key, "value", "problems", n++ % 2 === 0 ? 1 : 3600, {
        scopeId: sessions[n % 2],
      });
    }
  }

  const sourceIds = new Map<string, string>();
  const evidenceIds = new Map<string, string>();
  const painPointIds = new Map<string, string>();
  const claimIds = new Map<string, { id: string; statement: string }>();
  const sourceKey = (r: SourceRef) => `${r.session}/${r.source}`;
  const evidenceKey = (r: EvidenceRef) => `${sourceKey(r)}/${r.excerpt}`;
  const claimKey = (r: ClaimRef) => `${r.session}/${r.claim}`;
  const painKey = (r: PainPointRef) => `${r.session}/${r.painPoint}`;

  async function ensurePainPoint(ref: PainPointRef): Promise<string> {
    const known = painPointIds.get(painKey(ref));
    if (known !== undefined) return known;
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId(ref.session),
      {
        title: `Pain ${ref.painPoint}`,
        description: "A recurring problem",
        affectedAudience: "Freelancers",
        category: "finance",
        consequences: [],
        currentSolutions: [],
        evidence: [],
        claims: [],
      },
      nextCheckpoint(),
    );
    painPointIds.set(painKey(ref), painPointId);
    return painPointId;
  }

  // A reference to a row that was never generated is persisted with neutral defaults first, so
  // links, statuses, and accessibility changes meet real rows instead of missing ones.
  function ensureSource(ref: SourceRef, sourceType: SourceType = "web"): string {
    const known = sourceIds.get(sourceKey(ref));
    if (known !== undefined) return known;
    const id = data.seedSource(sessionId(ref.session), {
      sourceType,
      url: `https://example.com/${ref.session}/${ref.source}`,
      extractedContent: "Freelancers lose hours chasing invoices",
    });
    sourceIds.set(sourceKey(ref), id);
    return id;
  }

  async function ensureEvidence(
    ref: EvidenceRef,
    excerptOrigin: ExcerptOrigin = "extracted_content",
    evidenceClass: EvidenceClass = "direct",
  ): Promise<string> {
    const sourceId = ensureSource(ref);
    const [id] = await evidenceStore.upsertEvidence(sessionId(ref.session), [
      { sourceId, excerpt: `excerpt ${ref.excerpt}`, excerptOrigin, evidenceClass },
    ]);
    const known = evidenceIds.get(evidenceKey(ref));
    if (known !== undefined) expect(id).toBe(known);
    evidenceIds.set(evidenceKey(ref), id ?? "");
    return id ?? "";
  }

  async function ensureClaim(
    ref: ClaimRef,
    claimType: ClaimType = "fact",
    minIndependentSources = 1,
  ): Promise<{ id: string; statement: string }> {
    const known = claimIds.get(claimKey(ref));
    const statement = known?.statement ?? `Claim ${ref.claim} of ${ref.session}`;
    const [id] = await evidenceStore.upsertClaims(sessionId(ref.session), [
      { statement, claimType, minIndependentSources, evidence: [], evidenceIds: [] },
    ]);
    if (known !== undefined) expect(id).toBe(known.id);
    const entry = { id: id ?? "", statement };
    claimIds.set(claimKey(ref), entry);
    return entry;
  }

  async function apply(op: EvidenceOperation): Promise<void> {
    switch (op.kind) {
      case "persist_source": {
        const known = sourceIds.get(sourceKey(op.ref));
        ensureSource(op.ref, op.sourceType);
        // Persisting twice keeps the first row.
        if (known !== undefined) expect(sourceIds.get(sourceKey(op.ref))).toBe(known);
        return;
      }
      case "persist_evidence": {
        await ensureEvidence(op.ref, op.excerptOrigin, op.evidenceClass);
        return;
      }
      case "persist_claim": {
        await ensureClaim(op.ref, op.claimType, op.minIndependentSources);
        return;
      }
      case "link_evidence_to_claim": {
        const claim = await ensureClaim(op.claim);
        const evidenceId = await ensureEvidence(op.evidence);
        const claimRow = data.tables.claims.get(claim.id);
        if (claimRow === undefined) return;
        const link = () =>
          evidenceStore.upsertClaims(sessionId(op.claim.session), [
            {
              statement: claim.statement,
              claimType: claimRow.claimType,
              minIndependentSources: claimRow.minIndependentSources,
              evidence: [],
              evidenceIds: [evidenceId],
            },
          ]);
        if (op.claim.session !== op.evidence.session) {
          await expectRejected(link, data, "CROSS_SESSION_LINK");
        } else {
          await link();
          expect(data.tables.claimEvidence.has(`${claim.id}|${evidenceId}`)).toBe(true);
        }
        return;
      }
      case "link_claim_to_pain_point": {
        const claim = await ensureClaim(op.claim);
        const painPointId = await ensurePainPoint(op.painPoint);
        const link = () =>
          data.write("persistPainPointUnit", () => {
            const t = data.tables;
            const claimRow = t.claims.get(claim.id);
            const painPoint = t.painPoints.get(painPointId);
            if (claimRow === undefined || painPoint === undefined) {
              throw new EvidenceDataError("REFERENCE_NOT_FOUND");
            }
            data.link(t.painPointClaims, sessionId(op.claim.session), painPoint, claimRow);
          });
        if (op.claim.session !== op.painPoint.session) {
          await expectRejected(link, data, "CROSS_SESSION_LINK");
        } else {
          await link();
        }
        return;
      }
      case "set_source_accessibility": {
        const sourceId = ensureSource(op.ref);
        const session = sessionId(op.ref.session);
        const before = snapshot(data);
        const afterUpdate = structuredClone(before);
        const source = afterUpdate.sources.get(sourceId);
        if (source !== undefined) source.accessibility = op.status;
        const violates = [...afterUpdate.claims.values()].some(
          (claim) =>
            claim.auditStatus === "verified" && !hasAccessibleSupport(afterUpdate, claim.id),
        );
        if (violates) {
          await expectRejected(
            () => data.setSourceAccessibility(session, sourceId, op.status),
            data,
            "VERIFIED_WITHOUT_SUPPORT",
          );
        } else {
          await data.setSourceAccessibility(session, sourceId, op.status);
          expect(data.tables.sources.get(sourceId)?.accessibility).toBe(op.status);
        }
        return;
      }
      case "set_claim_audit_status": {
        const claim = await ensureClaim(op.ref);
        const row = data.tables.claims.get(claim.id);
        if (row === undefined) return;
        const apply = () =>
          evidenceStore.applyAuditBatch(
            sessionId(op.ref.session),
            {
              accessibility: [],
              duplicates: [],
              contradictions: [],
              claimStatuses: [{ claimId: claim.id, auditStatus: op.auditStatus }],
            },
            nextCheckpoint(),
          );
        if (op.auditStatus === "verified" && row.claimType !== "fact") {
          await expectRejected(apply, data, "VERIFIED_NOT_FACT");
        } else if (op.auditStatus === "verified" && !hasAccessibleSupport(data.tables, claim.id)) {
          await expectRejected(apply, data, "VERIFIED_WITHOUT_SUPPORT");
        } else {
          await apply();
          expect(data.tables.claims.get(claim.id)?.auditStatus).toBe(op.auditStatus);
        }
        return;
      }
      case "remove_link": {
        const claim = claimIds.get(claimKey(op.claim));
        const table = op.link === "claim_evidence" ? "claimEvidence" : "painPointClaims";
        let key: string | undefined;
        if (op.link === "claim_evidence") {
          const evidenceId = evidenceIds.get(evidenceKey(op.evidence));
          if (claim !== undefined && evidenceId !== undefined) key = `${claim.id}|${evidenceId}`;
        } else {
          const painPointId = painPointIds.get(painKey(op.painPoint));
          if (claim !== undefined && painPointId !== undefined) key = `${painPointId}|${claim.id}`;
        }
        if (key === undefined || !data.tables[table].has(key)) return;
        const removalKey = key;
        const before = snapshot(data);
        const after = structuredClone(before);
        after[table].delete(removalKey);
        const violates = [...after.claims.values()].some(
          (c) => c.auditStatus === "verified" && !hasAccessibleSupport(after, c.id),
        );
        const remove = () =>
          data.write("upsertClaims", () => {
            data.tables[table].delete(removalKey);
          });
        if (violates) {
          await expectRejected(remove, data, "VERIFIED_WITHOUT_SUPPORT");
        } else {
          await remove();
          expect(data.tables[table].has(removalKey)).toBe(false);
        }
        return;
      }
      case "invalidate_key":
        await cache.invalidate({ mode: "key", kind: op.cacheKind, cacheKey: op.cacheKey });
        return;
      case "invalidate_category":
        await cache.invalidate({ mode: "category", kind: op.cacheKind, category: op.category });
        return;
      case "invalidate_expired":
        await advanceSeconds(2);
        await cache.invalidate({ mode: "expired", kind: op.cacheKind });
        return;
      case "invalidate_session_analyses":
        await cache.invalidate({ mode: "session_analyses", scopeId: sessionId(op.session) });
        return;
    }
  }

  /** Keeps one Opportunity per session that cites every persisted claim, so Trace_Bundles have content. */
  async function refreshOpportunities(): Promise<string[]> {
    const ids: string[] = [];
    for (const session of sessions) {
      const painPoint = [...data.tables.painPoints.values()].find((p) => p.sessionId === session);
      if (painPoint === undefined) continue;
      const claims = [...data.tables.claims.values()].filter((c) => c.sessionId === session);
      const { opportunityId } = await findings.persistOpportunityUnit(
        session,
        {
          painPointId: painPoint.id,
          name: "Invoice chaser",
          shortDescription: "Chases invoices",
          description: "Chases late invoices",
          targetCustomers: "Freelancers",
          proposedSolution: "Automatic reminders",
          valueProposition: "Less chasing",
          mainFeatures: [],
          differentiation: "Focus",
          businessModel: "Subscription",
          monetizationStrategy: "Monthly fee",
          pricingHypotheses: "Hypothesis",
          goToMarketStrategy: "Communities",
          initialReleaseScope: "Reminders",
          preliminaryFeasibility: "Feasible",
          risksAndAssumptions: [],
          successMetrics: [],
          persona: null,
          marketGapIds: [],
          competitorIds: [],
          claimIds: claims.map((c) => c.id),
          hypotheses: [],
        },
        nextCheckpoint(),
      );
      ids.push(opportunityId);
    }
    return ids;
  }

  async function expectTraceBundlesInsideSession(opportunityIds: readonly string[]): Promise<void> {
    const t = data.tables;
    for (const opportunityId of opportunityIds) {
      const opportunity = t.opportunities.get(opportunityId);
      expect(opportunity).toBeDefined();
      const session = opportunity?.sessionId ?? "";
      const other = sessions.find((s) => s !== session) ?? "";
      const bundle = await reader.traceBundle(session, opportunityId);
      expect(bundle).not.toBeNull();
      if (bundle === null) continue;
      const inSession = (table: ReadonlyMap<string, { readonly sessionId: string }>, id: string) =>
        table.get(id)?.sessionId === session;
      expect(inSession(t.painPoints, bundle.painPoint.painPointId)).toBe(true);
      for (const claim of bundle.claims) expect(inSession(t.claims, claim.claimId)).toBe(true);
      for (const evidence of bundle.evidence) {
        expect(inSession(t.evidence, evidence.evidenceId)).toBe(true);
        expect(inSession(t.sources, evidence.sourceId)).toBe(true);
        for (const claimId of evidence.claimIds) expect(inSession(t.claims, claimId)).toBe(true);
      }
      for (const source of bundle.sources) expect(inSession(t.sources, source.sourceId)).toBe(true);
      // The other session cannot read this Opportunity.
      expect(await reader.traceBundle(other, opportunityId)).toBeNull();
    }
  }

  for (const operation of operations) {
    const sourcesBefore = sortedIds(data.tables.sources);
    const evidenceBefore = sortedIds(data.tables.evidence);
    const tablesBefore = snapshot(data);
    await apply(operation);
    if (operation.kind.startsWith("invalidate_")) {
      // Every Cache_Invalidation_Mode leaves evidence and pool sources untouched.
      expect(sortedIds(data.tables.sources)).toEqual(sourcesBefore);
      expect(sortedIds(data.tables.evidence)).toEqual(evidenceBefore);
      expect(data.tables).toEqual(tablesBefore);
    }
    expectTableInvariants(data);
    const opportunityIds = await refreshOpportunities();
    expectTableInvariants(data);
    await expectTraceBundlesInsideSession(opportunityIds);
  }
}

describe("Evidence relationship integrity property", () => {
  // Feature: evidence-and-opportunities, Property 1: Evidence relationships stay intact under every generated operation sequence
  it("keeps links, verified claims, cache invalidation, and Trace_Bundles intact for every generated operation sequence", async () => {
    // fast-check prints the seed and the counterexample path when a sequence fails.
    await fc.assert(fc.asyncProperty(evidenceOperationSequenceArbitrary, runSequence), {
      numRuns: NUM_RUNS,
      verbose: true,
    });
  }, 120_000);
});
