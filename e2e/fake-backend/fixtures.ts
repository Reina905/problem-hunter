/**
 * Fixtures of the Fake_Backend (Decision D15, Requirement 35.3).
 *
 * One realistic, fully traceable research result: two pain points, three opportunities,
 * three competitors, two market gaps, seven evidence records from six sources. Every value
 * is data for the Contracts_Package schemas, and `fixtures.test.ts` validates all of it.
 * The Product_Specification, the opportunity file, and the Kiro ZIP are built with the real
 * domain functions, so the export journeys read genuine documents. Hosts are example hosts
 * only. No content comes from live pages.
 */
import type {
  AuditStatus,
  AuditView,
  ClaimType,
  ClaimView,
  CompetitorView,
  EvidencePage,
  EvidenceView,
  MarketAnalysisView,
  MarketGapView,
  OpportunityCard,
  OpportunityDetail,
  PainPointDetail,
  PainPointSummary,
  ProductSpecification,
  ResultsOverview,
  ScoreView,
  SessionView,
  SourceRef,
} from "@problem-hunter/contracts";
import { opportunitySlug } from "../../supabase/functions/research/domain/export/opportunity-slug.ts";
import { renderKiroExport } from "../../supabase/functions/research/domain/export/kiro-export.ts";
import { renderOpportunityFile } from "../../supabase/functions/research/domain/export/opportunity-file.ts";
import {
  composeProductSpecification,
  type ComposerTrace,
} from "../../supabase/functions/research/domain/export/specification-composer.ts";
import {
  kiroArchiveEntries,
  writeStoreZip,
} from "../../supabase/functions/research/domain/export/zip-writer.ts";

/** `kind` groups the identifiers; `n` numbers them inside the group. Version 4, variant 8. */
function uuid(kind: number, n: number): string {
  return `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

export const PAIN_POINT_IDS = { invoices: uuid(1, 1), triage: uuid(1, 2) } as const;
export const OPPORTUNITY_IDS = {
  reminders: uuid(2, 1),
  statusPage: uuid(2, 2),
  triageDigest: uuid(2, 3),
} as const;
/** The opportunity that has no audit: `opportunity-audit` answers 404 for it. */
export const UNAUDITED_OPPORTUNITY_ID = OPPORTUNITY_IDS.statusPage;
/** An identifier that exists nowhere in the fixtures. */
export const UNKNOWN_ID = uuid(9, 9);

const COLLECTED_AT = "2026-01-10T12:00:00.000Z";

function source(
  n: number,
  sourceType: SourceRef["sourceType"],
  url: string,
  title: string | null,
  publishedAt: string | null,
  accessibility: SourceRef["accessibility"],
): SourceRef {
  return {
    sourceId: uuid(3, n),
    sourceType,
    url,
    title,
    publishedAt,
    collectedAt: COLLECTED_AT,
    accessibility,
  };
}

export const SOURCES = {
  community: source(
    1,
    "community",
    "https://forum.example.com/t/late-invoices",
    "Chasing late client payments",
    "2025-11-03T09:00:00.000Z",
    "accessible",
  ),
  reviews: source(
    2,
    "reviews",
    "https://reviews.example.org/invoice-tool",
    "Invoice tool reviews",
    null,
    "accessible",
  ),
  techCommunity: source(
    3,
    "tech_community",
    "https://news.example.net/item/1001",
    "Ask: how do you triage issues?",
    "2025-12-01T15:30:00.000Z",
    "accessible",
  ),
  developerIssues: source(
    4,
    "developer_issues",
    "https://issues.example.dev/acme/widgets/issues/42",
    "Too many untriaged issues",
    "2025-10-20T08:00:00.000Z",
    "accessible",
  ),
  statistics: source(
    5,
    "official_statistics",
    "https://data.example.org/indicator/NY.GDP.PCAP.CD",
    "GDP per capita indicator",
    null,
    "unchecked",
  ),
  // The title carries markup on purpose: it must always be shown as escaped text.
  web: source(
    6,
    "web",
    "https://blog.example.com/freelance-payment-delays",
    "Freelance <i>payment</i> delays",
    null,
    "inaccessible",
  ),
} as const satisfies Record<string, SourceRef>;

interface EvidenceSpec {
  readonly n: number;
  readonly excerpt: string;
  readonly evidenceClass: EvidenceView["evidenceClass"];
  readonly stance: "supports" | "contradicts";
  readonly source: SourceRef;
}

const EVIDENCE_SPECS: readonly EvidenceSpec[] = [
  {
    n: 1,
    excerpt: "Freelancers describe waiting weeks for payment and chasing clients by email.",
    evidenceClass: "direct",
    stance: "supports",
    source: SOURCES.community,
  },
  {
    n: 2,
    excerpt: "Reviewers list automatic reminders as a missing feature in small-team tools.",
    evidenceClass: "commercial",
    stance: "supports",
    source: SOURCES.reviews,
  },
  {
    n: 3,
    excerpt: "Maintainers say that sorting new issues takes more time than fixing them.",
    evidenceClass: "direct",
    stance: "supports",
    source: SOURCES.techCommunity,
  },
  {
    n: 4,
    excerpt: "The tracker holds hundreds of open issues with no labels or owner.",
    evidenceClass: "direct",
    stance: "supports",
    source: SOURCES.developerIssues,
  },
  {
    n: 5,
    excerpt: "Self-employment makes up a large share of the workforce in the region.",
    evidenceClass: "contextual",
    stance: "supports",
    source: SOURCES.statistics,
  },
  {
    n: 6,
    excerpt: "A freelancer blog lists late payment as the top business risk.",
    evidenceClass: "direct",
    stance: "supports",
    source: SOURCES.web,
  },
  {
    n: 7,
    excerpt: "Some maintainers report that a simple label template already solves triage.",
    evidenceClass: "direct",
    stance: "contradicts",
    source: SOURCES.developerIssues,
  },
];

function evidenceView(spec: EvidenceSpec): EvidenceView {
  return {
    evidenceId: uuid(4, spec.n),
    excerpt: spec.excerpt,
    excerptOrigin: "search_snippet",
    evidenceClass: spec.evidenceClass,
    stance: spec.stance,
    source: spec.source,
  };
}

export const EVIDENCE: readonly EvidenceView[] = EVIDENCE_SPECS.map(evidenceView);

function evidenceByNumbers(...numbers: readonly number[]): EvidenceView[] {
  return numbers.map((n) => {
    const found = EVIDENCE.find((row) => row.evidenceId === uuid(4, n));
    if (found === undefined) throw new Error(`unknown evidence ${n}`);
    return found;
  });
}

interface ClaimSpec {
  readonly n: number;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly auditStatus: AuditStatus;
  readonly minIndependentSources: number;
  readonly evidence: readonly number[];
}

const CLAIM_SPECS: readonly ClaimSpec[] = [
  {
    n: 1,
    statement: "Freelancers report late payments as a recurring problem.",
    claimType: "fact",
    auditStatus: "verified",
    minIndependentSources: 2,
    evidence: [1, 6],
  },
  {
    n: 2,
    statement: "Existing invoicing tools lack automatic reminders for solo users.",
    claimType: "interpretation",
    auditStatus: "partially_supported",
    minIndependentSources: 2,
    evidence: [2],
  },
  {
    n: 3,
    statement: "Freelancers would pay a monthly fee for automatic reminders.",
    claimType: "hypothesis",
    auditStatus: "unsupported",
    minIndependentSources: 2,
    evidence: [],
  },
  {
    n: 4,
    statement: "Self-employed workers are a large share of the regional workforce.",
    claimType: "estimate",
    auditStatus: "needs_review",
    minIndependentSources: 1,
    evidence: [5],
  },
  {
    n: 5,
    statement: "Maintainers spend more time sorting issues than resolving them.",
    claimType: "fact",
    auditStatus: "verified",
    minIndependentSources: 2,
    evidence: [3, 4],
  },
  {
    n: 6,
    statement: "A weekly digest would remove the need for manual triage.",
    claimType: "interpretation",
    auditStatus: "contradicted",
    minIndependentSources: 2,
    evidence: [7, 3],
  },
];

function claimView(spec: ClaimSpec): ClaimView {
  return {
    claimId: uuid(5, spec.n),
    statement: spec.statement,
    claimType: spec.claimType,
    auditStatus: spec.auditStatus,
    minIndependentSources: spec.minIndependentSources,
  };
}

export const CLAIMS: readonly ClaimView[] = CLAIM_SPECS.map(claimView);

function claimsByNumbers(...numbers: readonly number[]): ClaimView[] {
  return numbers.map((n) => {
    const found = CLAIMS.find((row) => row.claimId === uuid(5, n));
    if (found === undefined) throw new Error(`unknown claim ${n}`);
    return found;
  });
}

function uniqueSources(rows: readonly EvidenceView[]): SourceRef[] {
  const seen = new Map<string, SourceRef>();
  for (const row of rows) seen.set(row.source.sourceId, row.source);
  return [...seen.values()];
}

function sourceTypesOf(rows: readonly EvidenceView[]): SourceRef["sourceType"][] {
  return [...new Set(rows.map((row) => row.source.sourceType))];
}

const PAIN_POINT_EVIDENCE = {
  invoices: evidenceByNumbers(1, 2, 5, 6),
  triage: evidenceByNumbers(3, 4, 7),
} as const;

export const PAIN_POINTS: readonly PainPointSummary[] = [
  {
    painPointId: PAIN_POINT_IDS.invoices,
    title: "Freelancers wait too long for invoice payments",
    description:
      "Freelancers report long waits for payment and awkward follow-up emails to clients.",
    category: "finance",
    observedFrequency: "recurring",
    independentSourceCount: 4,
    estimatedIntensity: { level: "high", label: "ai_estimate" },
    confidence: { level: "medium", independentSourceCount: 4, sourceTypeCount: 4 },
    validationStatus: "validated",
    sourceTypes: sourceTypesOf(PAIN_POINT_EVIDENCE.invoices),
  },
  {
    painPointId: PAIN_POINT_IDS.triage,
    title: "Open-source maintainers cannot keep up with issue triage",
    description: "Maintainers describe untriaged issue backlogs that slow down every release.",
    category: "developer tools",
    observedFrequency: "recurring",
    independentSourceCount: 2,
    estimatedIntensity: null,
    confidence: { level: "low", independentSourceCount: 2, sourceTypeCount: 2 },
    validationStatus: "candidate",
    sourceTypes: sourceTypesOf(PAIN_POINT_EVIDENCE.triage),
  },
];

function card(
  opportunityId: string,
  painPointIndex: 0 | 1,
  name: string,
  shortDescription: string,
  auditStatus: AuditStatus,
  rows: readonly EvidenceView[],
): OpportunityCard {
  const painPoint = PAIN_POINTS[painPointIndex] as PainPointSummary;
  return {
    opportunityId,
    painPointId: painPoint.painPointId,
    painPointTitle: painPoint.title,
    name,
    shortDescription,
    auditStatus,
    sourceIndicator: {
      sourceCount: uniqueSources(rows).length,
      sourceTypes: sourceTypesOf(rows),
    },
  };
}

const OPPORTUNITY_EVIDENCE = {
  reminders: evidenceByNumbers(1, 2, 5, 6),
  statusPage: evidenceByNumbers(1, 2),
  triageDigest: evidenceByNumbers(3, 4, 7),
} as const;

export const OPPORTUNITY_CARDS: readonly OpportunityCard[] = [
  card(
    OPPORTUNITY_IDS.reminders,
    0,
    "Invoice reminders for freelance designers",
    "A small tool that sends polite payment reminders on the freelancer's behalf.",
    "partially_supported",
    OPPORTUNITY_EVIDENCE.reminders,
  ),
  card(
    OPPORTUNITY_IDS.statusPage,
    0,
    "Payment status page for client invoices",
    "A shareable page that shows each client which invoices are due.",
    "needs_review",
    OPPORTUNITY_EVIDENCE.statusPage,
  ),
  card(
    OPPORTUNITY_IDS.triageDigest,
    1,
    "Issue triage digest for maintainers",
    "A weekly summary that groups new issues and suggests labels.",
    "contradicted",
    OPPORTUNITY_EVIDENCE.triageDigest,
  ),
];

const COMPETITORS: Readonly<Record<"paywise" | "sheets" | "triagebot", CompetitorView>> = {
  paywise: {
    competitorId: uuid(6, 1),
    name: "Paywise",
    competitorType: "direct",
    websiteUrl: "https://paywise.example.com",
    features: ["Invoice tracking", "Manual reminders"],
    businessModel: "Subscription",
    limitations: ["Reminders must be sent by hand"],
    coverage: "partial",
    limitationNote: null,
    pricingStatus: "documented",
    pricing: "From 12 USD per month",
    claims: claimsByNumbers(2),
    sources: [SOURCES.reviews],
    sourceTypeCount: 1,
  },
  sheets: {
    competitorId: uuid(6, 2),
    name: "Spreadsheet templates",
    competitorType: "indirect",
    websiteUrl: null,
    features: ["Free templates"],
    businessModel: null,
    limitations: ["No reminders", "Manual updates"],
    coverage: "partial",
    limitationNote: "Only one source describes this alternative.",
    pricingStatus: "unavailable",
    pricing: null,
    claims: [],
    sources: [SOURCES.community],
    sourceTypeCount: 1,
  },
  triagebot: {
    competitorId: uuid(6, 3),
    name: "TriageBot",
    competitorType: "direct",
    websiteUrl: "https://triagebot.example.dev",
    features: ["Automatic labels"],
    businessModel: "Open-source with paid hosting",
    limitations: ["Rules need manual tuning"],
    coverage: "full",
    limitationNote: null,
    pricingStatus: "unavailable",
    pricing: null,
    claims: claimsByNumbers(6),
    sources: [SOURCES.developerIssues],
    sourceTypeCount: 1,
  },
};

const MARKET_GAPS: Readonly<Record<"reminders" | "triage", MarketGapView>> = {
  reminders: {
    marketGapId: uuid(7, 1),
    painPointId: PAIN_POINT_IDS.invoices,
    title: "No reminder tool built for one-person businesses",
    description:
      "The documented tools target teams with accounting staff. This is an interpretation of the collected sources.",
    claims: claimsByNumbers(2),
    sources: [SOURCES.reviews, SOURCES.community],
  },
  triage: {
    marketGapId: uuid(7, 2),
    painPointId: PAIN_POINT_IDS.triage,
    title: "Triage tools need manual rule tuning",
    description: "Existing bots need rules written by hand. This is an interpretation.",
    claims: claimsByNumbers(6),
    sources: [SOURCES.developerIssues],
  },
};

export const MARKET_ANALYSIS: MarketAnalysisView = {
  analyses: [
    {
      painPointId: PAIN_POINT_IDS.invoices,
      summary: "Two documented alternatives exist and neither automates reminders.",
      competitors: [COMPETITORS.paywise, COMPETITORS.sheets],
      marketGaps: [MARKET_GAPS.reminders],
    },
    {
      painPointId: PAIN_POINT_IDS.triage,
      summary: null,
      competitors: [COMPETITORS.triagebot],
      marketGaps: [MARKET_GAPS.triage],
    },
  ],
  marketContext: {
    indicators: [
      {
        indicatorCode: "NY.GDP.PCAP.CD",
        countryCode: "BR",
        year: 2023,
        value: 10412.3,
        source: SOURCES.statistics,
      },
      {
        indicatorCode: "SL.EMP.SELF.ZS",
        countryCode: "BR",
        year: 2023,
        value: null,
        source: SOURCES.statistics,
      },
    ],
    claims: claimsByNumbers(4),
  },
};

const SCORE_DIRECTIONS: Readonly<Record<ScoreView["dimension"], ScoreView["direction"]>> = {
  frequency: "higher_is_better",
  pain_intensity: "higher_is_better",
  existing_spending: "higher_is_better",
  willingness_to_pay: "higher_is_better",
  market_size: "higher_is_better",
  competition: "higher_is_worse",
  accessibility: "higher_is_better",
  feasibility: "higher_is_better",
};

function scores(values: readonly (number | null)[]): ScoreView[] {
  const dimensions = Object.keys(SCORE_DIRECTIONS) as ScoreView["dimension"][];
  return dimensions.map((dimension, index) => {
    const value = values[index] ?? null;
    return {
      dimension,
      value,
      direction: SCORE_DIRECTIONS[dimension],
      rationale: value === null ? null : "Estimated from the collected sources.",
      label: "ai_estimate",
    };
  });
}

type DetailBody = Omit<
  OpportunityDetail,
  | "opportunityId"
  | "painPointId"
  | "painPointTitle"
  | "name"
  | "auditStatus"
  | "claims"
  | "evidence"
  | "competitors"
  | "marketGaps"
>;

function detail(
  cardRow: OpportunityCard,
  body: DetailBody,
  competitors: CompetitorView[],
  marketGaps: MarketGapView[],
  claimNumbers: readonly number[],
  evidence: readonly EvidenceView[],
): OpportunityDetail {
  return {
    opportunityId: cardRow.opportunityId,
    painPointId: cardRow.painPointId,
    painPointTitle: cardRow.painPointTitle,
    name: cardRow.name,
    auditStatus: cardRow.auditStatus,
    ...body,
    competitors,
    marketGaps,
    claims: claimsByNumbers(...claimNumbers),
    evidence: [...evidence],
  };
}

const [REMINDERS_CARD, STATUS_PAGE_CARD, TRIAGE_CARD] = OPPORTUNITY_CARDS as [
  OpportunityCard,
  OpportunityCard,
  OpportunityCard,
];

export const OPPORTUNITY_DETAILS: Readonly<Record<string, OpportunityDetail>> = {
  [OPPORTUNITY_IDS.reminders]: detail(
    REMINDERS_CARD,
    {
      description: REMINDERS_CARD.shortDescription,
      targetCustomers: "Freelance designers who invoice a handful of clients each month.",
      proposedSolution: "Track each invoice and send escalating reminders by email.",
      valueProposition: "Less time spent chasing payments and fewer overdue invoices.",
      mainFeatures: ["Invoice tracking", "Scheduled email reminders", "Payment status dashboard"],
      differentiation: "Built for one-person businesses instead of accounting teams.",
      businessModel: "Subscription with a free tier.",
      monetizationStrategy: "Monthly fee per freelancer.",
      pricingHypotheses: "A low monthly price may suit solo freelancers.",
      goToMarketStrategy: "Freelance communities and template marketplaces.",
      initialReleaseScope: "Invoice tracking and scheduled email reminders.",
      preliminaryFeasibility: "A small team can build the first release with standard email.",
      risksAndAssumptions: [
        "Clients may ignore automated reminders",
        "Willingness to pay is unproven",
      ],
      successMetrics: ["Share of invoices paid on time", "Weekly active freelancers"],
      persona: {
        label: "ai_synthesized",
        descriptiveLabel: "Solo freelance designer",
        summary: "Works alone and sends invoices after each project.",
        goals: ["Get paid on time"],
        frustrations: ["Awkward follow-up emails"],
        currentWorkarounds: ["Calendar reminders"],
      },
      scores: scores([70, 80, 40, null, 55, 60, 75, 65]),
    },
    [COMPETITORS.paywise, COMPETITORS.sheets],
    [MARKET_GAPS.reminders],
    [1, 2, 3, 4],
    OPPORTUNITY_EVIDENCE.reminders,
  ),
  [OPPORTUNITY_IDS.statusPage]: detail(
    STATUS_PAGE_CARD,
    {
      description: STATUS_PAGE_CARD.shortDescription,
      targetCustomers: "Freelancers who want clients to see what is due.",
      proposedSolution: "Publish a page per client with invoice status.",
      valueProposition: "Clients see their open invoices without an email thread.",
      mainFeatures: ["Client page", "Due date list"],
      differentiation: "A page per client instead of a shared dashboard.",
      businessModel: "Free tier with paid custom domains.",
      monetizationStrategy: "Paid custom domains.",
      pricingHypotheses: "Not enough evidence to propose a price.",
      goToMarketStrategy: "Word of mouth among freelancers.",
      initialReleaseScope: "One page per client.",
      preliminaryFeasibility: "A static page generator is enough for the first release.",
      risksAndAssumptions: ["Clients may not visit the page"],
      successMetrics: ["Pages opened per invoice"],
      persona: null,
      scores: scores([null, null, null, null, null, null, null, null]),
    },
    [COMPETITORS.paywise, COMPETITORS.sheets],
    [MARKET_GAPS.reminders],
    [1, 3],
    OPPORTUNITY_EVIDENCE.statusPage,
  ),
  [OPPORTUNITY_IDS.triageDigest]: detail(
    TRIAGE_CARD,
    {
      description: TRIAGE_CARD.shortDescription,
      targetCustomers: "Maintainers of open-source projects with a public tracker.",
      proposedSolution: "Group new issues weekly and suggest labels.",
      valueProposition: "Less time sorting issues.",
      mainFeatures: ["Weekly digest", "Label suggestions"],
      differentiation: "Suggestions need no hand-written rules.",
      businessModel: "Free for open source, paid for companies.",
      monetizationStrategy: "Paid plans for company repositories.",
      pricingHypotheses: "Pricing is a hypothesis with no supporting evidence.",
      goToMarketStrategy: "Maintainer communities.",
      initialReleaseScope: "A digest for one repository.",
      preliminaryFeasibility: "Feasible with an issue tracker API.",
      risksAndAssumptions: ["A label template may already be enough"],
      successMetrics: ["Issues labeled within a week"],
      persona: {
        label: "ai_synthesized",
        descriptiveLabel: "Volunteer maintainer",
        summary: "Maintains a project in spare time.",
        goals: ["Keep the backlog small"],
        frustrations: ["Unlabeled issues pile up"],
        currentWorkarounds: ["Label templates"],
      },
      scores: scores([60, 50, 30, 20, 45, 70, 80, 85]),
    },
    [COMPETITORS.triagebot],
    [MARKET_GAPS.triage],
    [5, 6],
    OPPORTUNITY_EVIDENCE.triageDigest,
  ),
};

export const OPPORTUNITY_AUDITS: Readonly<Record<string, AuditView>> = {
  [OPPORTUNITY_IDS.reminders]: {
    opportunityId: OPPORTUNITY_IDS.reminders,
    auditStatus: "partially_supported",
    confidenceLevel: "medium",
    findingCodes: ["dependent_sources"],
    summary: "Two claims are supported. One hypothesis has no evidence yet.",
    claims: claimsByNumbers(1, 2, 3, 4).map((claim) => ({
      claimId: claim.claimId,
      auditStatus: claim.auditStatus,
    })),
    duplicateSources: [],
    dependentSourceGroups: [{ sourceIds: [SOURCES.community.sourceId, SOURCES.web.sourceId] }],
    contradictingEvidence: [],
    sources: uniqueSources(OPPORTUNITY_EVIDENCE.reminders),
  },
  [OPPORTUNITY_IDS.triageDigest]: {
    opportunityId: OPPORTUNITY_IDS.triageDigest,
    auditStatus: "contradicted",
    confidenceLevel: "low",
    findingCodes: ["contradicted_claim", "contradicting_evidence"],
    summary: "One claim is contradicted by other evidence.",
    claims: claimsByNumbers(5, 6).map((claim) => ({
      claimId: claim.claimId,
      auditStatus: claim.auditStatus,
    })),
    duplicateSources: [],
    dependentSourceGroups: [],
    contradictingEvidence: evidenceByNumbers(7),
    sources: uniqueSources(OPPORTUNITY_EVIDENCE.triageDigest),
  },
};

function evidenceForFilter(filter: {
  readonly claimId?: string | undefined;
  readonly painPointId?: string | undefined;
  readonly opportunityId?: string | undefined;
}): readonly EvidenceView[] {
  if (filter.claimId !== undefined) {
    const spec = CLAIM_SPECS.find((row) => uuid(5, row.n) === filter.claimId);
    return spec === undefined ? [] : evidenceByNumbers(...spec.evidence);
  }
  if (filter.painPointId !== undefined) {
    if (filter.painPointId === PAIN_POINT_IDS.invoices) return PAIN_POINT_EVIDENCE.invoices;
    if (filter.painPointId === PAIN_POINT_IDS.triage) return PAIN_POINT_EVIDENCE.triage;
    return [];
  }
  if (filter.opportunityId !== undefined) {
    return OPPORTUNITY_DETAILS[filter.opportunityId]?.evidence ?? [];
  }
  return EVIDENCE;
}

/** One page of evidence. The cursor is the decimal offset of the next item. */
export function evidencePage(
  filter: Parameters<typeof evidenceForFilter>[0],
  limit: number,
  cursor: string | undefined,
): EvidencePage {
  const rows = evidenceForFilter(filter);
  const offset = cursor !== undefined && /^\d{1,6}$/.test(cursor) ? Number(cursor) : 0;
  const items = rows.slice(offset, offset + limit);
  const next = offset + limit;
  return { items: [...items], nextCursor: next < rows.length ? String(next) : null };
}

export function painPointDetail(painPointId: string): PainPointDetail | null {
  const summary = PAIN_POINTS.find((row) => row.painPointId === painPointId);
  if (summary === undefined) return null;
  const analysis = MARKET_ANALYSIS.analyses.find((row) => row.painPointId === painPointId);
  const rows = evidenceForFilter({ painPointId });
  const claimIds = new Set(
    OPPORTUNITY_CARDS.filter((row) => row.painPointId === painPointId).flatMap(
      (row) => OPPORTUNITY_DETAILS[row.opportunityId]?.claims ?? [],
    ),
  );
  return {
    summary,
    claims: [...claimIds],
    evidence: [...rows],
    competitors: analysis?.competitors ?? [],
    marketGaps: analysis?.marketGaps ?? [],
    opportunities: OPPORTUNITY_CARDS.filter((row) => row.painPointId === painPointId),
  };
}

export function resultsOverview(session: SessionView): ResultsOverview {
  const counts = {
    verified: 0,
    partially_supported: 0,
    unsupported: 0,
    contradicted: 0,
    needs_review: 0,
  };
  for (const claim of CLAIMS) counts[claim.auditStatus] += 1;
  return {
    session,
    audienceProfile: {
      label: "ai_synthesized",
      summary: "Independent workers who invoice clients directly.",
      segments: ["Freelance designers", "Open-source maintainers"],
      communities: ["Freelance forums", "Developer discussion sites"],
      vocabulary: ["invoice", "retainer", "triage"],
      builtWithoutEvidence: false,
    },
    painPoints: PAIN_POINTS.map((painPoint) => ({
      painPoint,
      opportunities: OPPORTUNITY_CARDS.filter((row) => row.painPointId === painPoint.painPointId),
    })),
    limitations: [{ stage: "pain_validation", code: "single_source_type", count: 1 }],
    counts: {
      painPoints: PAIN_POINTS.length,
      competitors: Object.keys(COMPETITORS).length,
      opportunities: OPPORTUNITY_CARDS.length,
      claimsByAuditStatus: counts,
    },
  };
}

/** The overview of a session whose results are not ready: empty, never invented. */
export function emptyResultsOverview(session: SessionView): ResultsOverview {
  return {
    session,
    audienceProfile: null,
    painPoints: [],
    limitations: [],
    counts: {
      painPoints: 0,
      competitors: 0,
      opportunities: 0,
      claimsByAuditStatus: {
        verified: 0,
        partially_supported: 0,
        unsupported: 0,
        contradicted: 0,
        needs_review: 0,
      },
    },
  };
}

function traceFor(opportunityId: string): ComposerTrace | null {
  const row = OPPORTUNITY_DETAILS[opportunityId];
  if (row === undefined) return null;
  const painPoint = PAIN_POINTS.find((item) => item.painPointId === row.painPointId);
  if (painPoint === undefined) return null;
  const evidenceNumbers = (claimId: string): number[] => {
    const spec = CLAIM_SPECS.find((item) => uuid(5, item.n) === claimId);
    return spec === undefined ? [] : [...spec.evidence];
  };
  return {
    opportunityId,
    painPoint: {
      painPointId: painPoint.painPointId,
      title: painPoint.title,
      description: painPoint.description,
    },
    claims: row.claims.map((claim) => ({
      claimId: claim.claimId,
      statement: claim.statement,
      claimType: claim.claimType,
      auditStatus: claim.auditStatus,
    })),
    evidence: row.evidence.map((item) => ({
      evidenceId: item.evidenceId,
      sourceId: item.source.sourceId,
      claimIds: row.claims
        .filter((claim) =>
          evidenceNumbers(claim.claimId).some((n) => uuid(4, n) === item.evidenceId),
        )
        .map((claim) => claim.claimId),
    })),
    sources: uniqueSources(row.evidence).map((item) => ({
      sourceId: item.sourceId,
      sourceType: item.sourceType,
      url: item.url,
      title: item.title,
    })),
  };
}

/** Composes the Product_Specification with the real domain composer; null for an unknown id. */
export function productSpecification(
  opportunityId: string,
  session: SessionView,
): ProductSpecification | null {
  const row = OPPORTUNITY_DETAILS[opportunityId];
  const trace = traceFor(opportunityId);
  if (row === undefined || trace === null) return null;
  return composeProductSpecification(row, trace, {
    audience: session.configuration.audience,
    region: session.configuration.region,
    updatedAt: session.updatedAt,
  });
}

export interface ExportFile {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
}

export function opportunityFile(opportunityId: string, session: SessionView): ExportFile | null {
  const spec = productSpecification(opportunityId, session);
  const row = OPPORTUNITY_DETAILS[opportunityId];
  if (spec === null || row === undefined) return null;
  return {
    bytes: new TextEncoder().encode(renderOpportunityFile(spec)),
    filename: `${opportunitySlug(row.name, opportunityId)}.md`,
    contentType: "text/markdown; charset=utf-8",
  };
}

export function kiroArchive(opportunityId: string, session: SessionView): ExportFile | null {
  const spec = productSpecification(opportunityId, session);
  const row = OPPORTUNITY_DETAILS[opportunityId];
  if (spec === null || row === undefined) return null;
  const slug = opportunitySlug(row.name, opportunityId);
  return {
    bytes: writeStoreZip(kiroArchiveEntries(slug, renderKiroExport(spec))),
    filename: `${slug}.zip`,
    contentType: "application/zip",
  };
}
