import { PersonaViewSchema, type ProductSpecification } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  ADVERSARIAL_TEXTS,
  KIRO_MUTATIONS,
  opportunityDetailRows,
  opportunityDetailWithText,
  completedSessionView,
  traceBundle,
} from "../../testing/fixtures/export-fixtures.ts";
import {
  parseKiroExport,
  renderKiroExport,
  validateKiroExport,
  type KiroDocuments,
} from "./kiro-export.ts";
import {
  composeProductSpecification,
  type ComposerOpportunity,
  type ComposerSession,
} from "./specification-composer.ts";
import { sanitizeItemText } from "./text-escape.ts";

const MAX_BYTES = 262144;
const session: ComposerSession = {
  audience: completedSessionView.configuration.audience,
  region: completedSessionView.configuration.region,
  updatedAt: completedSessionView.updatedAt,
};
const baseOpportunity: ComposerOpportunity = {
  ...opportunityDetailRows,
  auditStatus: opportunityDetailRows.auditStatus ?? "needs_review",
  persona: PersonaViewSchema.parse(opportunityDetailRows.persona),
  scores: opportunityDetailRows.scores,
};
const composeWith = (overrides: Partial<ComposerOpportunity>): ProductSpecification =>
  composeProductSpecification({ ...baseOpportunity, ...overrides }, traceBundle, session);

const pickText = (
  detail: ReturnType<typeof opportunityDetailWithText>,
): Partial<ComposerOpportunity> => ({
  description: detail.description,
  mainFeatures: detail.mainFeatures,
});

const itemTexts = (spec: ProductSpecification, key: string, origin = "research"): string[] =>
  (spec.sections.find((section) => section.key === key)?.items ?? [])
    .filter((item) => item.origin === origin)
    .map((item) => sanitizeItemText(item.text));

const headingLines = (text: string): string[] =>
  text.split("\n").filter((line) => line.startsWith("#"));

// Feature: application, Property 2: The Kiro_Spec_Export round-trips and keeps every requirement's evidence
// **Validates: Requirements 26.3, 26.5, 26.6, 26.7, 26.8, 26.9, 26.17**
describe("Kiro_Spec_Export round trip", () => {
  const cases = [
    { name: "baseline fixture", overrides: {} },
    ...ADVERSARIAL_TEXTS.map(({ name, text }) => ({
      name,
      overrides: pickText(opportunityDetailWithText(text)),
    })),
  ];

  it.each(cases)("round-trips and validates: $name", ({ overrides }) => {
    const spec = composeWith(overrides);
    const documents = renderKiroExport(spec);
    const parsed = parseKiroExport(documents);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      return;
    }

    // Requirements: one per feature plus the metrics requirement.
    const features = itemTexts(spec, "functional_requirements").filter((text) =>
      text.startsWith("The product provides: "),
    );
    const metrics = itemTexts(spec, "acceptance_criteria").filter((text) =>
      text.includes("THE team SHALL measure"),
    );
    const featureCriteria = itemTexts(spec, "acceptance_criteria").filter(
      (text) => !text.includes("THE team SHALL measure"),
    );
    const stories = itemTexts(spec, "user_stories");
    expect(parsed.requirements).toHaveLength(features.length + (metrics.length > 0 ? 1 : 0));
    features.forEach((_, index) => {
      const requirement = parsed.requirements[index];
      expect(requirement?.userStory).toBe(stories[index]);
      expect(requirement?.criteria).toEqual(featureCriteria.slice(index * 2, index * 2 + 2));
      expect(requirement?.assumption).toBe(true);
    });
    expect(parsed.requirements[features.length]?.criteria).toEqual(
      metrics.length > 0 ? metrics : undefined,
    );

    // Every requirement keeps a non-empty Reference_Set with URLs.
    for (const requirement of parsed.requirements) {
      expect(requirement.evidence.painPointId).toBe(spec.painPointId);
      expect(requirement.evidence.claimIds).toEqual(spec.claims.map((claim) => claim.claimId));
      expect(requirement.evidence.sources).toEqual(
        spec.sources.map((source) => ({ sourceId: source.sourceId, url: source.url })),
      );
    }

    // Design items and tasks.
    expect(parsed.designSections.map((section) => section.title)).toEqual([
      "Overview",
      "Core Features",
      "Non-functional Considerations",
      "Technical Considerations",
      "Differentiation",
    ]);
    expect(parsed.designSections[1]?.items).toEqual(itemTexts(spec, "core_features"));
    const workflows = (spec.sections.find((s) => s.key === "main_workflows")?.items ?? []).map(
      (item) => ({ template: item.origin === "template", text: sanitizeItemText(item.text) }),
    );
    expect(parsed.tasks).toHaveLength(workflows.length + 1);
    workflows.forEach((workflow, index) => {
      expect(parsed.tasks[index]?.template).toBe(workflow.template);
      expect(parsed.tasks[index]?.text).toBe(
        workflow.template ? workflow.text : `Implement: ${workflow.text}`,
      );
    });
    for (const task of parsed.tasks) {
      expect(task.requirementNumbers.length).toBeGreaterThan(0);
    }

    // Structure: fixed headings only, scaffolding only in tasks.md, no Excerpt.
    expect(headingLines(documents.requirements)).toEqual([
      "# Requirements Document",
      "## Introduction",
      "## Glossary",
      "## Requirements",
      ...parsed.requirements.flatMap((requirement) => [
        `### Requirement ${requirement.number}`,
        "#### Acceptance Criteria",
      ]),
    ]);
    expect(headingLines(documents.design)).toHaveLength(6);
    expect(headingLines(documents.tasks)).toEqual(["# Implementation Plan"]);
    expect(documents.requirements).not.toContain("generic scaffolding");
    expect(documents.design).not.toContain("generic scaffolding");
    expect(documents.tasks).toContain("generic scaffolding");
    for (const text of [documents.requirements, documents.design, documents.tasks]) {
      expect(text).not.toMatch(/excerpt/i);
      expect(text.startsWith("# ")).toBe(true);
    }

    expect(renderKiroExport(spec)).toEqual(documents);
    expect(validateKiroExport(documents, spec, MAX_BYTES)).toEqual({ ok: true });
  });

  it("marks a requirement from a non-hypothesis item without the assumption line", () => {
    const spec = composeWith({});
    const adjusted: ProductSpecification = {
      ...spec,
      sections: spec.sections.map((section) =>
        section.key === "functional_requirements" || section.key === "user_stories"
          ? {
              ...section,
              items: section.items.map((item) => ({ ...item, kind: "interpretation" as const })),
            }
          : section,
      ),
    };
    const parsed = parseKiroExport(renderKiroExport(adjusted));
    expect(parsed?.requirements[0]?.assumption).toBe(false);
  });

  it("builds one requirement from the Value Proposition when there is no feature or metric", () => {
    const spec = composeWith({ mainFeatures: [], successMetrics: [] });
    const documents = renderKiroExport(spec);
    expect(parseKiroExport(documents)?.requirements).toHaveLength(1);
    expect(validateKiroExport(documents, spec, MAX_BYTES)).toEqual({ ok: true });
  });
});

describe("validateKiroExport mutations", () => {
  const spec = composeWith({});
  const documents: KiroDocuments = renderKiroExport(spec);

  it.each(KIRO_MUTATIONS.map((mutation) => [mutation.name, mutation] as const))(
    "rejects %s",
    (_name, mutation) => {
      const mutated = mutation.apply(documents, MAX_BYTES);
      expect(mutated).not.toEqual(documents);
      expect(validateKiroExport(mutated, spec, MAX_BYTES)).toEqual({
        ok: false,
        failure: mutation.expected,
      });
    },
  );

  it("rejects empty documents and a specification mismatch", () => {
    expect(validateKiroExport({ ...documents, tasks: "" }, spec, MAX_BYTES)).toEqual({
      ok: false,
      failure: "empty",
    });
    const otherClaims: ProductSpecification = { ...spec, claims: [] };
    expect(validateKiroExport(documents, otherClaims, MAX_BYTES)).toEqual({
      ok: false,
      failure: "unknown_reference",
    });
  });
});
