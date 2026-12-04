import {
  PersonaViewSchema,
  ProductSpecificationSchema,
  SPECIFICATION_SECTION_KEYS,
} from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  ABSENT_ID,
  CLAIM_FACT_ID,
  CLAIM_HYPOTHESIS_ID,
  OPPORTUNITY_ID,
  PAIN_POINT_ID,
  SOURCE_COMMUNITY_ID,
  SOURCE_REVIEWS_ID,
  completedSessionView,
  opportunityDetailRows,
  traceBundle,
} from "../../testing/fixtures/export-fixtures.ts";
import {
  SPECIFICATION_GENERATOR_VERSION,
  checkReferenceIntegrity,
  checkTraceConsistency,
  composeProductSpecification,
  type ComposerOpportunity,
  type ComposerSession,
} from "./specification-composer.ts";

const opportunity: ComposerOpportunity = {
  ...opportunityDetailRows,
  auditStatus: opportunityDetailRows.auditStatus ?? "needs_review",
  persona: PersonaViewSchema.parse(opportunityDetailRows.persona),
  scores: opportunityDetailRows.scores,
};
const session: ComposerSession = {
  audience: completedSessionView.configuration.audience,
  region: completedSessionView.configuration.region,
  updatedAt: completedSessionView.updatedAt,
};
const compose = (o: ComposerOpportunity = opportunity) =>
  composeProductSpecification(o, traceBundle, session);
const items = (spec: ReturnType<typeof compose>, key: string) =>
  spec.sections.find((section) => section.key === key)?.items ?? [];

describe("composeProductSpecification", () => {
  it("is deterministic and validates against ProductSpecificationSchema", () => {
    const first = compose();
    expect(JSON.stringify(compose())).toBe(JSON.stringify(first));
    expect(ProductSpecificationSchema.safeParse(first).success).toBe(true);
    expect(first.generator).toEqual({
      kind: "deterministic",
      version: SPECIFICATION_GENERATOR_VERSION,
    });
    expect(first.generatedAt).toBe(session.updatedAt);
    expect(first.opportunityId).toBe(OPPORTUNITY_ID);
    expect(first.painPointId).toBe(PAIN_POINT_ID);
    expect(first.opportunityAuditStatus).toBe("partially_supported");
  });

  it("emits all thirteen sections in order", () => {
    expect(compose().sections.map((section) => section.key)).toEqual([
      ...SPECIFICATION_SECTION_KEYS,
    ]);
  });

  it("assigns Content_Kind and origin per source field", () => {
    const spec = compose();
    expect(items(spec, "product_overview").map((i) => i.kind)).toEqual([
      "hypothesis",
      "hypothesis",
    ]);
    expect(items(spec, "problem_statement").map((i) => i.kind)).toEqual([
      "interpretation",
      "interpretation",
      "fact",
    ]);
    expect(items(spec, "problem_statement")[2]?.text).toBe(traceBundle.claims[0]?.statement);
    expect(items(spec, "target_users").every((i) => i.kind === "interpretation")).toBe(true);
    expect(items(spec, "user_personas").every((i) => i.kind === "interpretation")).toBe(true);
    expect(items(spec, "technical_considerations").every((i) => i.kind === "hypothesis")).toBe(
      true,
    );
    const evidence = items(spec, "evidence_and_assumptions");
    expect(evidence[0]).toMatchObject({ kind: "fact" });
    expect(evidence[1]).toMatchObject({ kind: "hypothesis" });
    expect(evidence.filter((i) => i.kind === "estimate").map((i) => i.text)).toEqual([
      "Frequency score: 70 of 100 (AI estimate)",
      "Willingness to pay score: not enough evidence (AI estimate)",
    ]);
    expect(evidence.at(-1)?.kind).toBe("interpretation");
    const workflows = items(spec, "main_workflows");
    expect(workflows[0]?.origin).toBe("template");
    expect(workflows.slice(1).every((i) => i.origin === "research")).toBe(true);
  });

  it("groups features by initial release scope (DD10)", () => {
    const spec = compose();
    expect(items(spec, "functional_requirements").map((i) => i.text)).toEqual([
      "The product provides: Invoice tracking (initial release)",
      "The product provides: Scheduled email reminders (initial release)",
      "The product provides: Payment status dashboard (later release)",
      "Initial release scope: Invoice tracking and scheduled email reminders.",
    ]);
    expect(items(spec, "main_workflows").map((i) => i.text)).toEqual([
      "Set up the project structure, configuration, and automated checks.",
      "Initial release, step 1: Invoice tracking",
      "Initial release, step 2: Scheduled email reminders",
      "Later release, step 3: Payment status dashboard",
    ]);
  });

  it("uses only Trace_Bundle identifiers in every reference set and index", () => {
    const spec = compose();
    expect(checkReferenceIntegrity(spec, traceBundle)).toBe(true);
    const fact = items(spec, "problem_statement")[2];
    expect(fact?.references).toEqual({
      painPointId: PAIN_POINT_ID,
      claimIds: [CLAIM_FACT_ID],
      sourceIds: [SOURCE_COMMUNITY_ID, SOURCE_REVIEWS_ID],
    });
    expect(items(spec, "evidence_and_assumptions")[1]?.references.sourceIds).toEqual([]);
    expect(spec.claims.map((c) => c.claimId)).toEqual([CLAIM_FACT_ID, CLAIM_HYPOTHESIS_ID]);
    expect(spec.sources.map((s) => [s.sourceId, s.claimAuditStatuses])).toEqual([
      [SOURCE_COMMUNITY_ID, ["verified"]],
      [SOURCE_REVIEWS_ID, ["verified"]],
    ]);
  });

  it("returns empty sections for missing data and omits the persona when null", () => {
    const empty = compose({
      ...opportunity,
      persona: null,
      mainFeatures: [],
      risksAndAssumptions: [],
      successMetrics: [],
      scores: [],
      businessModel: " ",
      monetizationStrategy: "",
      pricingHypotheses: "",
      goToMarketStrategy: "",
      preliminaryFeasibility: "",
      initialReleaseScope: "",
    });
    for (const key of [
      "user_personas",
      "core_features",
      "functional_requirements",
      "user_stories",
      "acceptance_criteria",
      "non_functional_requirements",
      "technical_considerations",
    ]) {
      expect(items(empty, key)).toEqual([]);
    }
    expect(ProductSpecificationSchema.safeParse(empty).success).toBe(true);
  });

  it("clips long text at 1000 characters and strips control characters", () => {
    const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    const spec = compose({ ...opportunity, description: `${long}\u202E` });
    const text = items(spec, "product_overview")[1]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(1000);
    expect(text.endsWith("…")).toBe(true);
    expect(text).not.toContain("\u202E");
    expect(ProductSpecificationSchema.safeParse(spec).success).toBe(true);
  });
});

describe("checkReferenceIntegrity", () => {
  it("rejects an identifier that is absent from the trace", () => {
    const spec = compose();
    const tampered = {
      ...spec,
      sections: spec.sections.map((section, index) =>
        index === 0
          ? {
              ...section,
              items: section.items.map((item) => ({
                ...item,
                references: { ...item.references, sourceIds: [ABSENT_ID] },
              })),
            }
          : section,
      ),
    };
    expect(checkReferenceIntegrity(tampered, traceBundle)).toBe(false);
  });
});

describe("checkTraceConsistency", () => {
  it("accepts the matching fixtures", () => {
    expect(checkTraceConsistency(opportunityDetailRows, traceBundle)).toEqual({ ok: true });
  });

  it("reports opportunity_mismatch", () => {
    expect(
      checkTraceConsistency({ ...opportunityDetailRows, opportunityId: ABSENT_ID }, traceBundle),
    ).toEqual({ ok: false, reason: "opportunity_mismatch" });
  });

  it("reports pain_point_mismatch", () => {
    expect(
      checkTraceConsistency({ ...opportunityDetailRows, painPointId: ABSENT_ID }, traceBundle),
    ).toEqual({ ok: false, reason: "pain_point_mismatch" });
  });

  it("reports claim_missing", () => {
    expect(
      checkTraceConsistency(opportunityDetailRows, {
        ...traceBundle,
        claims: traceBundle.claims.slice(1),
      }),
    ).toEqual({ ok: false, reason: "claim_missing" });
  });

  it("reports source_missing", () => {
    expect(
      checkTraceConsistency(opportunityDetailRows, {
        ...traceBundle,
        sources: traceBundle.sources.slice(1),
      }),
    ).toEqual({ ok: false, reason: "source_missing" });
  });
});
