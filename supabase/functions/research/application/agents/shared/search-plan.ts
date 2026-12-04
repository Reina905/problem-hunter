import type { SourceType } from "@problem-hunter/contracts";
import { countryCodeForRegion } from "../../../domain/evidence/region-country.ts";
import type { SearchResult } from "../../ports/search-provider.ts";
import type { StageServices } from "../../ports/stage-handler.ts";
import type { AgentRuntime } from "./agent-runtime.ts";
import { onSearchFailure } from "./degrade.ts";

/** Source types a search plan can target (never `official_statistics`). */
export type SearchableSourceType = Exclude<SourceType, "official_statistics">;

/** Stages that issue searches under Decision D4. */
export type SearchPlanStage =
  | "audience_research"
  | "pain_discovery"
  | "pain_validation"
  | "market_research"
  | "market_gap_analysis"
  | "evidence_audit";

/** One planned query before language assignment. */
export interface PlanEntry {
  readonly sourceType: SearchableSourceType;
  /**
   * The query may use `advanced` depth: pricing and limitation queries in market_research,
   * and first-person `community` queries in pain_discovery (see `advancedAllowance`).
   */
  readonly advancedCandidate?: boolean;
}

/** A planned query with its language assigned round-robin. */
export interface ResolvedPlanEntry {
  readonly sourceType: SearchableSourceType;
  readonly depth: "basic" | "advanced";
  readonly language: string;
}

const repeat = (count: number, entry: PlanEntry): PlanEntry[] =>
  Array.from({ length: count }, () => entry);

/** Reference plans of Decision D4. */
export const SEARCH_PLANS: Readonly<Record<SearchPlanStage, readonly PlanEntry[]>> = {
  audience_research: [
    { sourceType: "community" },
    { sourceType: "web" },
    { sourceType: "community" },
    { sourceType: "web" },
  ],
  // Tavily `basic` returns snippets of about 140 characters for Reddit and Quora, too short to
  // quote a first-person account. `advanced` returns chunks of about 800 characters, at 2
  // credits per search instead of 1, so only the community entries pay for it.
  pain_discovery: [
    { sourceType: "community", advancedCandidate: true },
    { sourceType: "tech_community" },
    { sourceType: "developer_issues" },
    { sourceType: "web" },
    { sourceType: "community", advancedCandidate: true },
    { sourceType: "web" },
  ],
  // First-person Source_Types come first: people describe their own problems on communities
  // and tech communities, rarely in reviews or on general web pages. A Pain_Point found on one
  // community still gets a new community query, because its title finds different threads.
  pain_validation: [
    { sourceType: "community" },
    { sourceType: "tech_community" },
    { sourceType: "web" },
    { sourceType: "reviews" },
  ],
  market_research: [
    { sourceType: "reviews" },
    { sourceType: "web", advancedCandidate: true },
    { sourceType: "reviews" },
    { sourceType: "web", advancedCandidate: true },
    { sourceType: "reviews" },
    { sourceType: "web", advancedCandidate: true },
  ],
  market_gap_analysis: [{ sourceType: "reviews" }, { sourceType: "web" }],
  evidence_audit: repeat(2, { sourceType: "web" }),
};

/**
 * Truncates a plan to `limit` entries. The first entry of each distinct source type
 * is kept before any repeat; among repeats, `web` entries come before a second entry
 * of a targeted type (Requirement 2.3). Surviving entries keep plan order.
 */
export function truncatePlan<T extends { readonly sourceType: SearchableSourceType }>(
  plan: readonly T[],
  limit: number,
): T[] {
  const size = Math.max(0, Math.floor(limit));
  if (size >= plan.length) return [...plan];
  const seen = new Set<SearchableSourceType>();
  const firsts: number[] = [];
  const webRepeats: number[] = [];
  const otherRepeats: number[] = [];
  plan.forEach((entry, index) => {
    if (!seen.has(entry.sourceType)) {
      seen.add(entry.sourceType);
      firsts.push(index);
    } else if (entry.sourceType === "web") webRepeats.push(index);
    else otherRepeats.push(index);
  });
  const chosen = [...firsts, ...webRepeats, ...otherRepeats].slice(0, size);
  return chosen.sort((a, b) => a - b).map((index) => plan[index] as T);
}

/**
 * How many `advancedCandidate` entries of a truncated plan get `advanced` depth. The decision
 * depends only on the stage and the number of entries, so a resumed attempt resolves the same
 * plan. market_research pays for at most floor(queries / 3) pricing and limitation queries.
 * pain_discovery gives every surviving community entry the depth (at most two per plan, so two
 * extra credits per research). Other stages stay `basic`.
 */
function advancedAllowance(stage: SearchPlanStage, entryCount: number): number {
  if (stage === "market_research") return Math.floor(entryCount / 3);
  if (stage === "pain_discovery") return entryCount;
  return 0;
}

/**
 * Resolves a stage plan against a query allotment: truncates, rotates languages
 * round-robin (Requirement 4.10), and gives `advanced` depth to the `advancedCandidate`
 * entries within `advancedAllowance`.
 */
export function resolvePlan(
  stage: SearchPlanStage,
  languages: readonly string[],
  queryLimit: number,
): ResolvedPlanEntry[] {
  if (languages.length === 0) return [];
  const entries = truncatePlan(SEARCH_PLANS[stage], queryLimit);
  let advancedLeft = advancedAllowance(stage, entries.length);
  return entries.map((entry, index) => {
    const advanced = entry.advancedCandidate === true && advancedLeft > 0;
    if (advanced) advancedLeft -= 1;
    return {
      sourceType: entry.sourceType,
      depth: advanced ? "advanced" : "basic",
      language: languages[index % languages.length] as string,
    };
  });
}

/**
 * Appends the region to a query topic unless the topic already names it, so a planned query
 * such as "designers in Latin America" does not become "... Latin America Latin America".
 */
export function withRegion(topic: string, region: string): string {
  const cleanTopic = topic.trim();
  const cleanRegion = region.trim();
  if (cleanRegion === "") return cleanTopic;
  if (cleanTopic.toLowerCase().includes(cleanRegion.toLowerCase())) return cleanTopic;
  return `${cleanTopic} ${cleanRegion}`.trim();
}

export interface ExecutePlanInput {
  readonly stage: SearchPlanStage;
  readonly region: string;
  readonly languages: readonly string[];
  /** Topic text for the query, written in the entry's language (Requirement 4.10). */
  readonly topicFor: (entry: ResolvedPlanEntry) => string;
  /** Planned results per query before the source allotment cap. Default 5. */
  readonly plannedResults?: number;
  /** Entries already executed in an earlier attempt are skipped by index. */
  readonly startIndex?: number;
}

export interface ExecutePlanResult {
  readonly results: readonly SearchResult[];
  /** Index after the last entry processed; resume point for a later attempt. */
  readonly nextIndex: number;
  readonly planLength: number;
  readonly stoppedBy: "deadline" | "allotment_exhausted" | null;
}

/**
 * Runs a stage plan through `services.search`. Every call, targeted or `web`, is
 * charged to the query allotment via the runtime. `maxResults` is the planned value
 * capped by the remaining source allotment; an entry is skipped when that is zero
 * (Requirement 4.7). Provider errors propagate to the caller.
 */
export async function executePlan(
  services: Pick<StageServices, "search">,
  runtime: AgentRuntime,
  input: ExecutePlanInput,
): Promise<ExecutePlanResult> {
  // Total query allotment (used + remaining) keeps the truncated plan stable across attempts.
  const queryAllotment = runtime.used().queries + runtime.remaining("queries");
  const plan = resolvePlan(input.stage, input.languages, queryAllotment);
  const planned = input.plannedResults ?? 5;
  const countryCode = countryCodeForRegion(input.region);
  const results: SearchResult[] = [];
  let index = Math.max(0, input.startIndex ?? 0);
  let stoppedBy: ExecutePlanResult["stoppedBy"] = null;

  for (; index < plan.length; index += 1) {
    const entry = plan[index] as ResolvedPlanEntry;
    const maxResults = Math.min(planned, runtime.remaining("sources"), 20);
    if (maxResults <= 0) {
      if (runtime.limitations.count("allotment_exhausted") === 0) {
        runtime.limitations.add("allotment_exhausted");
      }
      continue;
    }
    const decision = runtime.begin("search", "queries");
    if (!decision.ok) {
      stoppedBy = decision.reason;
      break;
    }
    let found: readonly SearchResult[];
    try {
      found = await services.search.search({
        query: withRegion(input.topicFor(entry), input.region),
        sourceType: entry.sourceType,
        maxResults,
        searchDepth: entry.depth,
        ...(countryCode === undefined ? {} : { countryCode }),
      });
    } catch (error) {
      // A refused budget, or a provider outage on the last attempt, ends the searching but
      // keeps the sources already found. Any other failure is retried by the stage.
      onSearchFailure(error, runtime);
      index = plan.length;
      break;
    }
    const accepted = found.slice(0, maxResults);
    runtime.consumeSources(accepted.length);
    results.push(...accepted);
  }

  return { results, nextIndex: index, planLength: plan.length, stoppedBy };
}
