import {
  AuditStatusSchema,
  ClaimTypeSchema,
  EvidenceClassSchema,
  ExcerptOriginSchema,
  HttpUrlSchema,
  PersonaViewSchema,
  ScoreDimensionSchema,
  SessionViewSchema,
  SourceAccessibilitySchema,
  SourceTypeSchema,
} from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  ABSENT_ID,
  ADVERSARIAL_TEXTS,
  KIRO_MUTATIONS,
  completedSessionView,
  opportunityDetailRows,
  opportunityDetailWithText,
  traceBundle,
  type KiroDocumentsFixture,
} from "./fixtures/export-fixtures.ts";

// **Validates: Requirements 25.16, 26.17, 35.3**
describe("export fixtures", () => {
  it("builds a Session_View that satisfies the Contracts_Package schema", () => {
    expect(SessionViewSchema.parse(completedSessionView)).toEqual(completedSessionView);
  });

  it("builds an Opportunity detail whose enums and persona satisfy the schemas", () => {
    const detail = opportunityDetailRows;
    expect(AuditStatusSchema.safeParse(detail.auditStatus).success).toBe(true);
    expect(PersonaViewSchema.safeParse(detail.persona).success).toBe(true);
    for (const score of detail.scores) {
      expect(ScoreDimensionSchema.safeParse(score.dimension).success).toBe(true);
    }
    for (const claim of detail.claims) {
      expect(ClaimTypeSchema.safeParse(claim.claimType).success).toBe(true);
    }
    for (const row of detail.evidence) {
      expect(EvidenceClassSchema.safeParse(row.evidenceClass).success).toBe(true);
      expect(ExcerptOriginSchema.safeParse(row.excerptOrigin).success).toBe(true);
    }
  });

  it("builds a Trace_Bundle with valid enums, http URLs, and consistent references", () => {
    const sourceIds = new Set(traceBundle.sources.map((source) => source.sourceId));
    const claimIds = new Set(traceBundle.claims.map((claim) => claim.claimId));
    expect(new Set(traceBundle.sources.map((s) => s.sourceType)).size).toBeGreaterThanOrEqual(2);
    for (const source of traceBundle.sources) {
      expect(SourceTypeSchema.safeParse(source.sourceType).success).toBe(true);
      expect(SourceAccessibilitySchema.safeParse(source.accessibility).success).toBe(true);
      expect(HttpUrlSchema.safeParse(source.url).success).toBe(true);
    }
    for (const evidence of traceBundle.evidence) {
      expect(sourceIds.has(evidence.sourceId)).toBe(true);
      for (const claimId of evidence.claimIds) expect(claimIds.has(claimId)).toBe(true);
    }
    expect(traceBundle.opportunityId).toBe(opportunityDetailRows.opportunityId);
    expect(traceBundle.painPoint.painPointId).toBe(opportunityDetailRows.painPointId);
    expect(sourceIds.has(ABSENT_ID)).toBe(false);
  });

  it("covers the enumerated adversarial set with unique names and a very long entry", () => {
    const names = ADVERSARIAL_TEXTS.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    expect(ADVERSARIAL_TEXTS.some((entry) => entry.text.length > 1000)).toBe(true);
    expect(
      ADVERSARIAL_TEXTS.some((entry) => /[\u202A-\u202E\u2066-\u2069]/u.test(entry.text)),
    ).toBe(true);
    expect(opportunityDetailWithText("x").mainFeatures[0]).toBe("x");
  });

  it("applies every mutation to a sample document set and changes it", () => {
    const sample: KiroDocumentsFixture = {
      requirements:
        "# Requirements Document\n\n## Requirements\n\n**Evidence:** pain point 11111111-1111-4111-8111-111111111111 (`t`)\n",
      design: "# Design Document\n",
      tasks: "# Implementation Plan\n\n- [ ] 1. Do it\n  - _Requirements: 1_\n",
    };
    expect(KIRO_MUTATIONS.map((mutation) => mutation.expected)).toEqual([
      "missing_evidence",
      "task_without_checkbox",
      "task_without_requirements",
      "missing_heading",
      "unknown_reference",
      "too_large",
    ]);
    for (const mutation of KIRO_MUTATIONS) {
      expect(mutation.apply(sample, 100)).not.toEqual(sample);
    }
    expect(KIRO_MUTATIONS[4]!.apply(sample, 100).requirements).toContain(ABSENT_ID);
  });
});
