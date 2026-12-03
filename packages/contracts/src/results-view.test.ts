import { describe, expect, it } from "vitest";
import type { z } from "zod";

import * as enums from "./evidence-enums";
import {
  AuditViewSchema,
  CompetitorViewSchema,
  EVIDENCE_EXCERPT_CEILING,
  EvidencePageSchema,
  EvidenceViewSchema,
  MarketAnalysisViewSchema,
  OpportunityCardSchema,
  OpportunityDetailSchema,
  PainPointDetailSchema,
  PainPointSummarySchema,
  ResultsEnvelopeSchema,
  ResultsOverviewSchema,
  ScoreViewSchema,
} from "./results-view";

// Feature: evidence-and-opportunities, contract tests for enums and results schemas

const uuid = (n: number): string => `3f2b8c1e-5a4d-4e6f-9a7b-${String(n).padStart(12, "0")}`;
const now = "2025-01-01T00:00:00.000Z";

describe("evidence enums", () => {
  const pairs: ReadonlyArray<readonly [string, readonly string[], z.ZodEnum]> = [
    ["CLAIM_TYPES", enums.CLAIM_TYPES, enums.ClaimTypeSchema],
    ["AUDIT_STATUSES", enums.AUDIT_STATUSES, enums.AuditStatusSchema],
    ["STANCES", enums.STANCES, enums.StanceSchema],
    ["SOURCE_ACCESSIBILITY", enums.SOURCE_ACCESSIBILITY, enums.SourceAccessibilitySchema],
    ["EXCERPT_ORIGINS", enums.EXCERPT_ORIGINS, enums.ExcerptOriginSchema],
    ["EVIDENCE_CLASSES", enums.EVIDENCE_CLASSES, enums.EvidenceClassSchema],
    ["VALIDATION_STATUSES", enums.VALIDATION_STATUSES, enums.ValidationStatusSchema],
    ["OBSERVED_FREQUENCIES", enums.OBSERVED_FREQUENCIES, enums.ObservedFrequencySchema],
    ["LEVELS", enums.LEVELS, enums.LevelSchema],
    ["COVERAGES", enums.COVERAGES, enums.CoverageSchema],
    ["PRICING_STATUSES", enums.PRICING_STATUSES, enums.PricingStatusSchema],
    ["SCORE_DIMENSIONS", enums.SCORE_DIMENSIONS, enums.ScoreDimensionSchema],
    ["LIMITATION_CODES", enums.LIMITATION_CODES, enums.LimitationCodeSchema],
  ];

  it.each(pairs)(
    "%s equals its Zod enum options and rejects unknown values",
    (_n, values, schema) => {
      expect([...schema.options]).toEqual([...values]);
      for (const value of values) expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse("not_a_value").success).toBe(false);
    },
  );

  it("has twelve limitation codes", () => {
    expect(enums.LIMITATION_CODES).toHaveLength(12);
  });
});

const source = {
  sourceId: uuid(1),
  sourceType: "community",
  url: "https://example.com/post",
  title: "A post",
  publishedAt: null,
  collectedAt: now,
  accessibility: "accessible",
};
const evidence = {
  evidenceId: uuid(2),
  excerpt: "People say invoicing is slow.",
  excerptOrigin: "extracted_content",
  evidenceClass: "direct",
  source,
};
const claim = {
  claimId: uuid(3),
  statement: "Invoicing is slow",
  claimType: "fact",
  auditStatus: "verified",
  minIndependentSources: 2,
};
const confidence = { level: "high", independentSourceCount: 3, sourceTypeCount: 2 };
const score = {
  dimension: "competition",
  value: 40,
  direction: "higher_is_worse",
  rationale: null,
  label: "ai_estimate",
};
const card = {
  opportunityId: uuid(4),
  painPointId: uuid(5),
  painPointTitle: "Slow invoicing",
  name: "InvoiceFast",
  shortDescription: "Faster invoices",
  auditStatus: "partially_supported",
  sourceIndicator: { sourceCount: 2, sourceTypes: ["community", "reviews"] },
};
const summary = {
  painPointId: uuid(5),
  title: "Slow invoicing",
  description: "Invoices take too long",
  category: "finance",
  observedFrequency: "recurring",
  independentSourceCount: 2,
  estimatedIntensity: { level: "medium", label: "ai_estimate" },
  confidence,
  validationStatus: "validated",
  sourceTypes: ["community"],
};
const gap = {
  marketGapId: uuid(6),
  painPointId: uuid(5),
  title: "No simple tool",
  description: "Nothing simple exists",
  claims: [claim],
  sources: [source],
};
const competitor = {
  competitorId: uuid(7),
  name: "Rival",
  competitorType: "direct",
  websiteUrl: "https://rival.example.com",
  features: ["invoices"],
  businessModel: null,
  limitations: [],
  coverage: "partial",
  limitationNote: null,
  pricingStatus: "unavailable",
  pricing: null,
  claims: [claim],
  sources: [source],
  sourceTypeCount: 1,
};
const persona = {
  label: "ai_synthesized",
  descriptiveLabel: "Busy freelancer",
  summary: "Works alone",
  goals: ["get paid"],
  frustrations: ["delays"],
  currentWorkarounds: ["spreadsheets"],
};
const detail = {
  opportunityId: uuid(4),
  painPointId: uuid(5),
  painPointTitle: "Slow invoicing",
  name: "InvoiceFast",
  description: "d",
  targetCustomers: "t",
  proposedSolution: "s",
  valueProposition: "v",
  mainFeatures: ["f"],
  differentiation: "d",
  businessModel: "b",
  monetizationStrategy: "m",
  pricingHypotheses: "p",
  goToMarketStrategy: "g",
  initialReleaseScope: "i",
  preliminaryFeasibility: "f",
  risksAndAssumptions: ["r"],
  successMetrics: ["s"],
  auditStatus: "verified",
  persona,
  scores: [score],
  competitors: [competitor],
  marketGaps: [gap],
  claims: [claim],
  evidence: [evidence],
};
const session = {
  id: uuid(8),
  status: "completed",
  configuration: { audience: "freelance designers", region: "Chile", languages: ["es"] },
  scope: "standard",
  isSaved: false,
  createdAt: now,
  updatedAt: now,
};
const overview = {
  session,
  audienceProfile: {
    label: "ai_synthesized",
    summary: "s",
    segments: [],
    communities: [],
    vocabulary: [],
    builtWithoutEvidence: false,
  },
  painPoints: [{ painPoint: summary, opportunities: [card] }],
  limitations: [{ stage: "pain_discovery", code: "stage_truncated", count: 1 }],
  counts: {
    painPoints: 1,
    competitors: 1,
    opportunities: 1,
    claimsByAuditStatus: {
      verified: 1,
      partially_supported: 0,
      unsupported: 0,
      contradicted: 0,
      needs_review: 0,
    },
  },
};
const audit = {
  opportunityId: uuid(4),
  auditStatus: "verified",
  confidenceLevel: "medium",
  findingCodes: [],
  summary: "ok",
  claims: [{ claimId: uuid(3), auditStatus: "verified" }],
  duplicateSources: [],
  dependentSourceGroups: [{ sourceIds: [uuid(1), uuid(9)] }],
  contradictingEvidence: [],
  sources: [source],
};
const marketAnalysis = {
  analyses: [{ painPointId: uuid(5), summary: null, competitors: [competitor], marketGaps: [gap] }],
  marketContext: null,
};
const painPointDetail = {
  summary,
  claims: [claim],
  evidence: [evidence],
  competitors: [competitor],
  marketGaps: [gap],
  opportunities: [card],
};

const views: ReadonlyArray<readonly [string, z.ZodType, unknown]> = [
  ["EvidenceView", EvidenceViewSchema, evidence],
  ["ScoreView", ScoreViewSchema, score],
  ["OpportunityCard", OpportunityCardSchema, card],
  ["PainPointSummary", PainPointSummarySchema, summary],
  ["PainPointDetail", PainPointDetailSchema, painPointDetail],
  ["CompetitorView", CompetitorViewSchema, competitor],
  ["MarketAnalysisView", MarketAnalysisViewSchema, marketAnalysis],
  ["OpportunityDetail", OpportunityDetailSchema, detail],
  ["AuditView", AuditViewSchema, audit],
  ["ResultsOverview", ResultsOverviewSchema, overview],
  ["EvidencePage", EvidencePageSchema, { items: [evidence], nextCursor: null }],
];

describe("results view schemas", () => {
  it.each(views)("%s accepts a valid value", (_n, schema, value) => {
    expect(schema.safeParse(value).success).toBe(true);
  });

  it.each(views)("%s rejects non-object input", (_n, schema) => {
    for (const bad of [null, undefined, "x", 1, []]) {
      expect(schema.safeParse(bad).success).toBe(false);
    }
  });

  const forbidden = ["ownerId", "credentialHash", "checkpoint", "queryPlan", "prompt"];
  describe.each(views)("%s rejects forbidden extra fields", (_n, schema, value) => {
    it.each(forbidden)("top-level %s", (key) => {
      expect(schema.safeParse({ ...(value as object), [key]: "x" }).success).toBe(false);
    });
  });

  it("rejects forbidden fields on nested objects", () => {
    expect(
      OpportunityDetailSchema.safeParse({
        ...detail,
        evidence: [{ ...evidence, source: { ...source, ownerId: uuid(9) } }],
      }).success,
    ).toBe(false);
    expect(
      ResultsOverviewSchema.safeParse({
        ...overview,
        session: { ...session, credentialHash: "abc" },
      }).success,
    ).toBe(false);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "ftp://x.com/a",
  ])("rejects source URL %s", (url) => {
    expect(EvidenceViewSchema.safeParse({ ...evidence, source: { ...source, url } }).success).toBe(
      false,
    );
    expect(CompetitorViewSchema.safeParse({ ...competitor, websiteUrl: url }).success).toBe(false);
  });

  it("accepts http and https source URLs", () => {
    for (const url of ["http://a.example.com/x", "HTTPS://a.example.com/x"]) {
      expect(
        EvidenceViewSchema.safeParse({ ...evidence, source: { ...source, url } }).success,
      ).toBe(true);
    }
  });

  it("bounds an Excerpt at 2000 characters", () => {
    expect(EVIDENCE_EXCERPT_CEILING).toBe(2000);
    const at = { ...evidence, excerpt: "a".repeat(2000) };
    const over = { ...evidence, excerpt: "a".repeat(2001) };
    expect(EvidenceViewSchema.safeParse(at).success).toBe(true);
    expect(EvidenceViewSchema.safeParse(over).success).toBe(false);
  });

  it.each([-1, 101, 50.5])("rejects score value %s", (value) => {
    expect(ScoreViewSchema.safeParse({ ...score, value }).success).toBe(false);
  });

  it("accepts score bounds 0 and 100 and null", () => {
    for (const value of [0, 100, null]) {
      expect(ScoreViewSchema.safeParse({ ...score, value }).success).toBe(true);
    }
  });

  it("requires the ai_estimate label on scores and intensity", () => {
    const { label: _l, ...noLabel } = score;
    expect(ScoreViewSchema.safeParse(noLabel).success).toBe(false);
    expect(ScoreViewSchema.safeParse({ ...score, label: "fact" }).success).toBe(false);
    expect(
      PainPointSummarySchema.safeParse({
        ...summary,
        estimatedIntensity: { level: "low", label: "fact" },
      }).success,
    ).toBe(false);
    expect(
      PainPointSummarySchema.safeParse({ ...summary, estimatedIntensity: { level: "low" } })
        .success,
    ).toBe(false);
  });

  it("requires the ai_synthesized label on persona and audience profile", () => {
    const { label: _l, ...noLabel } = persona;
    expect(OpportunityDetailSchema.safeParse({ ...detail, persona: noLabel }).success).toBe(false);
    expect(
      OpportunityDetailSchema.safeParse({ ...detail, persona: { ...persona, label: "real" } })
        .success,
    ).toBe(false);
    expect(
      ResultsOverviewSchema.safeParse({
        ...overview,
        audienceProfile: { ...overview.audienceProfile, label: "real" },
      }).success,
    ).toBe(false);
    expect(OpportunityDetailSchema.safeParse({ ...detail, persona: null }).success).toBe(true);
  });

  it("rejects an unknown Audit_Status", () => {
    expect(OpportunityCardSchema.safeParse({ ...card, auditStatus: "trusted" }).success).toBe(
      false,
    );
    expect(AuditViewSchema.safeParse({ ...audit, auditStatus: "trusted" }).success).toBe(false);
    expect(
      OpportunityDetailSchema.safeParse({
        ...detail,
        claims: [{ ...claim, auditStatus: "trusted" }],
      }).success,
    ).toBe(false);
  });
});

describe("ResultsEnvelopeSchema", () => {
  const schema = ResultsEnvelopeSchema(EvidencePageSchema);
  const data = { items: [], nextCursor: null };
  const envelope = {
    sessionId: uuid(8),
    sessionStatus: "completed",
    resultsComplete: true,
    data,
  };

  it("accepts a valid envelope", () => {
    expect(schema.safeParse(envelope).success).toBe(true);
  });

  it.each(["sessionId", "sessionStatus", "resultsComplete"])("requires %s", (key) => {
    const { [key]: _removed, ...rest } = envelope as Record<string, unknown>;
    expect(schema.safeParse(rest).success).toBe(false);
  });

  it("rejects extra fields, invalid data, and non-object input", () => {
    expect(schema.safeParse({ ...envelope, ownerId: uuid(1) }).success).toBe(false);
    expect(schema.safeParse({ ...envelope, data: { items: "x" } }).success).toBe(false);
    expect(schema.safeParse(null).success).toBe(false);
  });
});
