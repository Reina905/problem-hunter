import type { SessionStatus } from "@problem-hunter/contracts";
import type { AssemblyLineModule } from "../../components/assembly-line/AssemblyLine";
import { STAGE_LABELS } from "../progress/progress-model";

export const SLOGAN =
  "Research the audience. Discover the pain. Understand the market. Build the solution.";
export const PRINCIPLE = "Evidence Before Ideas";

export const STAGE_ORDER = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
] as const satisfies readonly SessionStatus[];

const STAGE_DESCRIPTIONS: Readonly<Record<(typeof STAGE_ORDER)[number], string>> = {
  audience_research: "Describes who the audience is in the region and languages you chose.",
  pain_discovery:
    "Looks for recurring problems, frustrations, and workarounds that people describe.",
  pain_validation: "Checks each problem against independent sources before it is kept.",
  market_research: "Finds existing products, alternatives, documented pricing, and known limits.",
  market_gap_analysis: "Marks where the documented solutions leave a need unserved.",
  opportunity_generation: "Proposes business opportunities that answer a documented problem.",
  opportunity_evaluation:
    "Estimates each opportunity along several dimensions, labeled as estimates.",
  evidence_audit: "Reviews every claim and marks whether its evidence supports it.",
};

export const STAGES: readonly {
  readonly key: string;
  readonly label: string;
  readonly description: string;
}[] = STAGE_ORDER.map((key) => ({
  key,
  label: STAGE_LABELS[key],
  description: STAGE_DESCRIPTIONS[key],
}));

export const HAVE_YOU_EVER = [
  "Had a business idea and wondered whether anyone actually has that problem?",
  "Spent weeks building a product, only to find nobody wanted it?",
  "Scrolled through forums and reviews for hours trying to understand what people need?",
  "Found out too late that three competitors already solve it, and cheaper?",
] as const;

export const AGENTS = [
  {
    name: "Pain Hunter",
    role: "Finds the problems",
    text: "Reads what people write in their own words and pulls out recurring problems, frustrations, and workarounds. It separates what people said from what it assumes.",
    reads: ["Reddit", "Quora", "Indie Hackers", "Hacker News", "GitHub Issues"],
  },
  {
    name: "Market Hunter",
    role: "Maps the market",
    text: "Investigates existing products, competitors, pricing, and the limits customers complain about. When a price is not published, it says so.",
    reads: ["G2", "Capterra", "Product Hunt", "Trustpilot", "Product websites"],
  },
  {
    name: "Opportunity Architect",
    role: "Designs the opportunity",
    text: "Turns documented problems and market gaps into business opportunities, each linked to the problems and claims behind it.",
    reads: ["Pain Hunter findings", "Market Hunter findings"],
  },
  {
    name: "Evidence Auditor",
    role: "Checks every claim",
    text: "Checks each claim against its evidence, looks for contradictions, and never marks a source it could not reach as verified.",
    reads: ["Every collected source", "World Bank Open Data"],
  },
] as const;

export const SOURCE_CATEGORIES = [
  {
    label: "Communities",
    text: "Discussion forums and question sites where people describe their problems in their own words.",
    glyph: "community",
  },
  {
    label: "Reviews and products",
    text: "Review sites and product listings that show what existing solutions offer, cost, and lack.",
    glyph: "reviews",
  },
  {
    label: "Technical communities",
    text: "Developer discussions and issue trackers that show demand for tools and fixes.",
    glyph: "code",
  },
  {
    label: "Economic and statistical sources",
    text: "Public economic data and industry reports that give context about a region.",
    glyph: "economy",
  },
] as const satisfies readonly { label: string; text: string; glyph: AssemblyLineModule["glyph"] }[];

export const STAGE_MODULES: readonly AssemblyLineModule[] = STAGES.map((stage) => ({
  key: stage.key,
  label: stage.label,
  glyph: "stage",
  state: "idle",
}));

export const SOURCE_MODULES: readonly AssemblyLineModule[] = [
  ...SOURCE_CATEGORIES.map((category) => ({
    key: category.glyph,
    label: category.label,
    glyph: category.glyph,
    state: "done" as const,
  })),
  { key: "result", label: "One evidence-backed result", glyph: "result", state: "done" },
];

export const HONESTY_KINDS = [
  {
    label: "Documented facts",
    text: "Statements that a source supports. The source is always shown.",
  },
  { label: "Interpretations", text: "Readings of the evidence by the agents. They can be wrong." },
  { label: "Estimates", text: "Scores produced by AI. They are not measurements." },
  { label: "Hypotheses", text: "Ideas to test with real customers. They are not evidence." },
] as const;
