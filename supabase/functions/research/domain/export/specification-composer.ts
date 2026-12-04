// Specification_Composer (Application spec Decision D2, Requirements 25.4 to 25.9).
// Pure and deterministic: no clock, random source, provider, environment, or infrastructure imports.
// Every reference identifier comes from the Trace_Bundle. Every sentence is a persisted field or a fixed template.
import {
  AUDIT_STATUSES,
  SCORE_DIMENSIONS,
  SPECIFICATION_SECTION_KEYS,
  type AuditStatus,
  type ClaimType,
  type ContentKind,
  type PersonaView,
  type ProductSpecification,
  type ReferenceSet,
  type ScoreDimension,
  type SourceType,
  type SpecificationItem,
  type SpecificationSectionKey,
} from "@problem-hunter/contracts";
import { clipText, sanitizeItemText } from "./text-escape.ts";

export const SPECIFICATION_GENERATOR_VERSION = 1;

const ITEM_MAX_CHARS = 1000;
const USER_STORY_VALUE_MAX_CHARS = 300;

/** The persisted fields the composer reads. Structurally satisfied by OpportunityDetailRows and TraceBundle. */
export interface ComposerOpportunity {
  readonly opportunityId: string;
  readonly painPointId: string;
  readonly painPointTitle: string;
  readonly name: string;
  readonly description: string;
  readonly targetCustomers: string;
  readonly valueProposition: string;
  readonly mainFeatures: readonly string[];
  readonly differentiation: string;
  readonly businessModel: string;
  readonly monetizationStrategy: string;
  readonly pricingHypotheses: string;
  readonly goToMarketStrategy: string;
  readonly initialReleaseScope: string;
  readonly preliminaryFeasibility: string;
  readonly risksAndAssumptions: readonly string[];
  readonly successMetrics: readonly string[];
  /** "needs_review" when not yet audited. */
  readonly auditStatus: AuditStatus;
  /** Already validated by validatePersona. */
  readonly persona: PersonaView | null;
  readonly scores: readonly { dimension: ScoreDimension; value: number | null }[];
}

export interface ComposerTrace {
  readonly opportunityId: string;
  readonly painPoint: {
    readonly painPointId: string;
    readonly title: string;
    readonly description: string;
  };
  readonly claims: readonly {
    claimId: string;
    statement: string;
    claimType: ClaimType;
    auditStatus: AuditStatus;
  }[];
  readonly evidence: readonly {
    evidenceId: string;
    sourceId: string;
    claimIds: readonly string[];
  }[];
  readonly sources: readonly {
    sourceId: string;
    sourceType: SourceType;
    url: string;
    title: string | null;
  }[];
}

/** The completed session. `updatedAt` is stable once the session is completed (DD8). */
export interface ComposerSession {
  readonly audience: string;
  readonly region: string;
  readonly updatedAt: string;
}

const CLAIM_TYPE_LABELS: Readonly<Record<ClaimType, string>> = {
  fact: "Fact",
  interpretation: "Interpretation",
  estimate: "Estimate",
  hypothesis: "Hypothesis",
};

const AUDIT_STATUS_LABELS: Readonly<Record<AuditStatus, string>> = {
  verified: "Verified",
  partially_supported: "Partially supported",
  unsupported: "Unsupported",
  contradicted: "Contradicted",
  needs_review: "Needs review",
};

const DIMENSION_LABELS: Readonly<Record<ScoreDimension, string>> = {
  frequency: "Frequency",
  pain_intensity: "Pain intensity",
  existing_spending: "Existing spending",
  willingness_to_pay: "Willingness to pay",
  market_size: "Market size",
  competition: "Competition",
  accessibility: "Accessibility",
  feasibility: "Feasibility",
};

/** NFKC, lower case, collapsed whitespace (DD10). */
function normalizeForContainment(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Builds the item list of one section. Items with empty sanitized text are dropped. */
class SectionBuilder {
  readonly items: SpecificationItem[] = [];

  add(
    kind: ContentKind,
    text: string,
    references: ReferenceSet,
    origin: "research" | "template" = "research",
  ): void {
    const clipped = clipText(sanitizeItemText(text), ITEM_MAX_CHARS);
    if (clipped.length === 0) {
      return;
    }
    this.items.push({ kind, text: clipped, origin, references });
  }

  /** Adds `prefix + value` only when the value itself has text. */
  addLabeled(
    kind: ContentKind,
    prefix: string,
    value: string,
    references: ReferenceSet,
    suffix = "",
  ): void {
    if (sanitizeItemText(value).length === 0) {
      return;
    }
    this.add(kind, `${prefix}${sanitizeItemText(value)}${suffix}`, references);
  }
}

export function composeProductSpecification(
  opportunity: ComposerOpportunity,
  trace: ComposerTrace,
  session: ComposerSession,
): ProductSpecification {
  const painPointId = trace.painPoint.painPointId;
  const refsAll: ReferenceSet = {
    painPointId,
    claimIds: trace.claims.map((claim) => claim.claimId),
    sourceIds: trace.sources.map((source) => source.sourceId),
  };
  const refsClaim = (claimId: string): ReferenceSet => {
    const supporting = new Set(
      trace.evidence.filter((row) => row.claimIds.includes(claimId)).map((row) => row.sourceId),
    );
    return {
      painPointId,
      claimIds: [claimId],
      sourceIds: trace.sources
        .map((s) => s.sourceId)
        .filter((sourceId) => supporting.has(sourceId)),
    };
  };

  const features = opportunity.mainFeatures;
  const normalizedScope = normalizeForContainment(opportunity.initialReleaseScope);
  const inInitialRelease = (feature: string): boolean => {
    const normalized = normalizeForContainment(feature);
    return normalized.length > 0 && normalizedScope.includes(normalized);
  };
  const actor =
    opportunity.persona !== null &&
    sanitizeItemText(opportunity.persona.descriptiveLabel).length > 0
      ? sanitizeItemText(opportunity.persona.descriptiveLabel)
      : sanitizeItemText(session.audience);

  const sections = new Map<SpecificationSectionKey, SectionBuilder>(
    SPECIFICATION_SECTION_KEYS.map((key) => [key, new SectionBuilder()]),
  );
  const section = (key: SpecificationSectionKey): SectionBuilder =>
    sections.get(key) as SectionBuilder;

  // 1. Product Overview
  const overview = section("product_overview");
  overview.addLabeled("hypothesis", "Opportunity: ", opportunity.name, refsAll);
  overview.add("hypothesis", opportunity.description, refsAll);

  // 2. Problem Statement
  const problem = section("problem_statement");
  problem.addLabeled("interpretation", "Problem: ", trace.painPoint.title, refsAll);
  problem.add("interpretation", trace.painPoint.description, refsAll);
  for (const claim of trace.claims) {
    if (claim.claimType === "fact") {
      problem.add("fact", claim.statement, refsClaim(claim.claimId));
    }
  }

  // 3. Target Users
  const users = section("target_users");
  users.add("interpretation", opportunity.targetCustomers, refsAll);
  users.add(
    "interpretation",
    `Research audience: ${sanitizeItemText(session.audience)}. Region: ${sanitizeItemText(session.region)}.`,
    refsAll,
  );

  // 4. Value Proposition
  const value = section("value_proposition");
  value.addLabeled("hypothesis", "Value proposition: ", opportunity.valueProposition, refsAll);
  value.addLabeled("hypothesis", "Differentiation: ", opportunity.differentiation, refsAll);

  // 5. User Personas (omitted when null)
  const persona = opportunity.persona;
  if (persona !== null) {
    const personas = section("user_personas");
    personas.add(
      "interpretation",
      `${sanitizeItemText(persona.descriptiveLabel)}: ${sanitizeItemText(persona.summary)}`,
      refsAll,
    );
    for (const goal of persona.goals) {
      personas.addLabeled("interpretation", "Goal: ", goal, refsAll);
    }
    for (const frustration of persona.frustrations) {
      personas.addLabeled("interpretation", "Frustration: ", frustration, refsAll);
    }
    for (const workaround of persona.currentWorkarounds) {
      personas.addLabeled("interpretation", "Current workaround: ", workaround, refsAll);
    }
  }

  // 6. Functional Requirements
  const functional = section("functional_requirements");
  for (const feature of features) {
    functional.addLabeled(
      "hypothesis",
      "The product provides: ",
      feature,
      refsAll,
      inInitialRelease(feature) ? " (initial release)" : " (later release)",
    );
  }
  functional.addLabeled(
    "hypothesis",
    "Initial release scope: ",
    opportunity.initialReleaseScope,
    refsAll,
  );

  // 7. Core Features
  for (const feature of features) {
    section("core_features").add("hypothesis", feature, refsAll);
  }

  // 8. User Stories
  const valueClip = clipText(
    sanitizeItemText(opportunity.valueProposition),
    USER_STORY_VALUE_MAX_CHARS,
  );
  for (const feature of features) {
    const featureText = sanitizeItemText(feature);
    if (featureText.length === 0 || valueClip.length === 0) {
      continue;
    }
    section("user_stories").add(
      "hypothesis",
      `As ${actor}, I want ${featureText}, so that ${valueClip}`,
      refsAll,
    );
  }

  // 9. Acceptance Criteria
  const criteria = section("acceptance_criteria");
  for (const feature of features) {
    const featureText = sanitizeItemText(feature);
    if (featureText.length === 0) {
      continue;
    }
    criteria.add(
      "hypothesis",
      `Proposed criterion to refine: THE product SHALL provide ${featureText}.`,
      refsAll,
    );
    criteria.add(
      "hypothesis",
      `Proposed criterion to refine: WHEN ${actor} uses ${featureText}, THE product SHALL report the outcome to the user.`,
      refsAll,
    );
  }
  for (const metric of opportunity.successMetrics) {
    criteria.addLabeled(
      "hypothesis",
      "Proposed criterion to refine: THE team SHALL measure ",
      metric,
      refsAll,
      ".",
    );
  }

  // 10. Main Workflows
  const workflows = section("main_workflows");
  workflows.add(
    "hypothesis",
    "Set up the project structure, configuration, and automated checks.",
    refsAll,
    "template",
  );
  const indexed = features.map((feature, index) => ({ feature, step: index + 1 }));
  const ordered = [
    ...indexed.filter((entry) => inInitialRelease(entry.feature)),
    ...indexed.filter((entry) => !inInitialRelease(entry.feature)),
  ];
  for (const entry of ordered) {
    workflows.addLabeled(
      "hypothesis",
      inInitialRelease(entry.feature)
        ? `Initial release, step ${entry.step}: `
        : `Later release, step ${entry.step}: `,
      entry.feature,
      refsAll,
    );
  }

  // 11. Non-functional Requirements
  const nonFunctional = section("non_functional_requirements");
  nonFunctional.addLabeled(
    "hypothesis",
    "Preliminary feasibility: ",
    opportunity.preliminaryFeasibility,
    refsAll,
  );
  for (const risk of opportunity.risksAndAssumptions) {
    nonFunctional.addLabeled("hypothesis", "Risk or assumption: ", risk, refsAll);
  }

  // 12. Technical Considerations
  const technical = section("technical_considerations");
  technical.addLabeled("hypothesis", "Business model: ", opportunity.businessModel, refsAll);
  technical.addLabeled(
    "hypothesis",
    "Monetization strategy: ",
    opportunity.monetizationStrategy,
    refsAll,
  );
  technical.addLabeled(
    "hypothesis",
    "Pricing hypotheses: ",
    opportunity.pricingHypotheses,
    refsAll,
  );
  technical.addLabeled(
    "hypothesis",
    "Go-to-market strategy: ",
    opportunity.goToMarketStrategy,
    refsAll,
  );

  // 13. Evidence and Assumptions
  const evidenceSection = section("evidence_and_assumptions");
  for (const claim of trace.claims) {
    evidenceSection.addLabeled(
      claim.claimType,
      `${CLAIM_TYPE_LABELS[claim.claimType]} claim, audit status ${AUDIT_STATUS_LABELS[claim.auditStatus]}: `,
      claim.statement,
      refsClaim(claim.claimId),
    );
  }
  for (const dimension of SCORE_DIMENSIONS) {
    const score = opportunity.scores.find((candidate) => candidate.dimension === dimension);
    if (score === undefined) {
      continue;
    }
    const rendered = score.value === null ? "not enough evidence" : `${score.value} of 100`;
    evidenceSection.add(
      "estimate",
      `${DIMENSION_LABELS[dimension]} score: ${rendered} (AI estimate)`,
      refsAll,
    );
  }
  evidenceSection.add(
    "interpretation",
    `Opportunity audit status: ${AUDIT_STATUS_LABELS[opportunity.auditStatus]}. The audit is an automated check, not a guarantee.`,
    refsAll,
  );

  // DD25 indexes
  const claimStatusById = new Map(trace.claims.map((claim) => [claim.claimId, claim.auditStatus]));
  const sources = trace.sources.map((source) => {
    const statuses = new Set<AuditStatus>();
    for (const row of trace.evidence) {
      if (row.sourceId !== source.sourceId) {
        continue;
      }
      for (const claimId of row.claimIds) {
        const status = claimStatusById.get(claimId);
        if (status !== undefined) {
          statuses.add(status);
        }
      }
    }
    return {
      sourceId: source.sourceId,
      sourceType: source.sourceType,
      url: source.url,
      title: source.title,
      claimAuditStatuses: AUDIT_STATUSES.filter((status) => statuses.has(status)),
    };
  });

  return {
    generator: { kind: "deterministic", version: SPECIFICATION_GENERATOR_VERSION },
    opportunityId: opportunity.opportunityId,
    painPointId,
    generatedAt: session.updatedAt,
    opportunityAuditStatus: opportunity.auditStatus,
    sections: SPECIFICATION_SECTION_KEYS.map((key) => ({ key, items: section(key).items })),
    sources,
    claims: trace.claims.map((claim) => ({
      claimId: claim.claimId,
      claimType: claim.claimType,
      auditStatus: claim.auditStatus,
    })),
  };
}

export type TraceConsistency =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        "opportunity_mismatch" | "pain_point_mismatch" | "claim_missing" | "source_missing";
    };

/** Requirement 25.4: the Trace_Bundle belongs to the Opportunity and holds every claim and source of its detail. */
export function checkTraceConsistency(
  detail: {
    opportunityId: string;
    painPointId: string;
    claims: readonly { claimId: string }[];
    evidence: readonly { source: { sourceId: string } }[];
  },
  trace: ComposerTrace,
): TraceConsistency {
  if (trace.opportunityId !== detail.opportunityId) {
    return { ok: false, reason: "opportunity_mismatch" };
  }
  if (trace.painPoint.painPointId !== detail.painPointId) {
    return { ok: false, reason: "pain_point_mismatch" };
  }
  const claimIds = new Set(trace.claims.map((claim) => claim.claimId));
  if (detail.claims.some((claim) => !claimIds.has(claim.claimId))) {
    return { ok: false, reason: "claim_missing" };
  }
  const sourceIds = new Set(trace.sources.map((source) => source.sourceId));
  if (detail.evidence.some((row) => !sourceIds.has(row.source.sourceId))) {
    return { ok: false, reason: "source_missing" };
  }
  return { ok: true };
}

/** Requirement 25.9: every identifier of the specification exists in the Trace_Bundle. */
export function checkReferenceIntegrity(spec: ProductSpecification, trace: ComposerTrace): boolean {
  if (spec.opportunityId !== trace.opportunityId) {
    return false;
  }
  const painPointId = trace.painPoint.painPointId;
  if (spec.painPointId !== painPointId) {
    return false;
  }
  const claimIds = new Set(trace.claims.map((claim) => claim.claimId));
  const sourceIds = new Set(trace.sources.map((source) => source.sourceId));
  if (
    spec.claims.some((claim) => !claimIds.has(claim.claimId)) ||
    spec.sources.some((source) => !sourceIds.has(source.sourceId))
  ) {
    return false;
  }
  return spec.sections.every((section) =>
    section.items.every(
      (item) =>
        item.references.painPointId === painPointId &&
        item.references.claimIds.every((claimId) => claimIds.has(claimId)) &&
        item.references.sourceIds.every((sourceId) => sourceIds.has(sourceId)),
    ),
  );
}
