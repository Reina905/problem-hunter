import type { EvidenceClass, SourceType } from "@problem-hunter/contracts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import { countryCodeForRegion } from "../../../domain/evidence/region-country.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { locateExcerpt, verifyFactNumbers } from "../../../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../../../domain/evidence/text-normalize.ts";
import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { IndicatorCode, IndicatorObservation } from "../../ports/economic-data-provider.ts";
import type { EvidenceInput } from "../../ports/evidence-store.ts";
import type {
  CompetitorUnit,
  FindingsSnapshot,
  FindingsStore,
  MarketContextUnit,
  SnapshotPainPoint,
} from "../../ports/findings-store.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { SearchResult } from "../../ports/search-provider.ts";
import type {
  AnalysisDescriptor,
  StageContext,
  StageHandler,
  StageOutcome,
} from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import {
  logDiscards,
  advanceCheckpoint,
  createAgentRuntime,
  initialCheckpoint,
  isDone,
  loadCheckpoint,
  type AgentRuntime,
  type Usage,
} from "../shared/agent-runtime.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import { degradeAnalysis, onSearchFailure } from "../shared/degrade.ts";
import { extractPages, isKnownUnextractable } from "../shared/extract-pages.ts";
import { resolvePlan, withRegion, type ResolvedPlanEntry } from "../shared/search-plan.ts";
import { buildHandleMap, resolveHandle, type HandleMap } from "../shared/source-handles.ts";
import { COMPETITORS_DESCRIPTOR, COMPETITORS_SYSTEM_INSTRUCTION } from "./prompts.ts";
import { CompetitorsOutputSchema, type CompetitorItem, type CompetitorsOutput } from "./schemas.ts";

const STAGE = "market_research" as const;
const PAIN_POINT_HANDLE = "P01";
const MAX_RESULTS_PER_SEARCH = 5;
const MAX_CANDIDATES_PER_ANALYSIS = 15;
const MAX_TEXT_FIELD = 300;
const MAX_ECONOMIC_OBSERVATIONS = 4;
const ECONOMIC_LOOKBACK_YEARS = 5;
const ECONOMIC_INDICATORS: readonly IndicatorCode[] = [
  "NY.GDP.PCAP.CD",
  "IT.NET.USER.ZS",
  "SL.EMP.SELF.ZS",
];

type MarketCheckpoint = Extract<StageCheckpoint, { stage: "market_research" }>;

/** Ports the handler needs besides the stage services. Handlers read no environment variable. */
export interface MarketResearchPorts {
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

/** A Pool_Source found by this attempt's searches, with what the prompt and the verifier need. */
interface Candidate {
  readonly canonicalUrl: string;
  readonly pool: PoolSource;
  readonly title: string;
  readonly snippet: string;
  readonly relevance: number;
  /** Extracted text in hand (pooled or extracted by this attempt), else null. */
  extracted: string | null;
}

interface PainPointResult {
  /** `stopped`: the deadline guard refused an operation and work remains. */
  readonly status: "done" | "stopped";
}

/**
 * Market Hunter, stage `market_research` (Requirements 16, 4.12; design DD10, DD13).
 * Searches reviews and the web per validated Pain_Point, extracts within the allotment, analyzes
 * once per Pain_Point with `market-hunter.competitors@1`, verifies every reference, and persists
 * one atomic Competitor unit per Competitor. Then it reads the World Bank indicators.
 */
export function makeMarketResearchHandler(
  ports: MarketResearchPorts,
  settings: AgentSettings,
): StageHandler {
  return {
    stage: STAGE,
    agentType: "market_hunter",
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, scopeLimits, services, attempt } = context;
      const allotments = computeAllotments(scopeLimits);
      const loaded = await loadCheckpoint(ports.checkpoints, sessionId, STAGE);
      let checkpoint: MarketCheckpoint =
        loaded !== null && loaded.stage === STAGE ? loaded : initialCheckpoint(STAGE);
      const runtime = createAgentRuntime({
        settings,
        clock: ports.clock,
        abortSignal: context.abortSignal,
        attempt,
        allotment: allotments.market_research,
        checkpoint: loaded,
      });

      const snapshot = await ports.findings.loadFindings(sessionId);
      const painPoints = validatedPainPoints(snapshot);
      const totalQueries = runtime.used().queries + runtime.remaining("queries");
      const searchedTypes = new Set<SourceType>();
      // Seeded from the checkpoint: a resumed run with nothing left to do found sources earlier.
      let sourcesSeen = runtime.used().sources;
      let stopped = false;

      /** Persists one unit with its checkpoint and keeps the in-hand checkpoint current. */
      const advance = (
        doneKeys: readonly string[],
        cursor: MarketCheckpoint["cursor"],
        used: Usage = runtime.used(),
      ): MarketCheckpoint => {
        checkpoint = advanceCheckpoint(checkpoint, attempt, {
          used,
          doneKeys,
          cursor,
        });
        return checkpoint;
      };

      for (
        let index = checkpoint.cursor.painPointIndex;
        index < painPoints.length && !stopped;
        index += 1
      ) {
        const painPoint = painPoints[index] as SnapshotPainPoint;
        if (isDone(checkpoint, `pp:${painPoint.painPointId}`)) continue;
        const queryBudget =
          Math.floor(totalQueries / painPoints.length) +
          (index < totalQueries % painPoints.length ? 1 : 0);
        // A crash between two units of one Pain_Point re-runs that Pain_Point from its searches
        // (cached in production). Only the last unit records the usage, so the re-run still has
        // the allotment the first run had and is not starved of queries and sources.
        const usedBeforePainPoint = runtime.used();
        const result = await processPainPoint({
          context,
          ports,
          settings,
          runtime,
          snapshot,
          painPoint,
          index,
          painPointCount: painPoints.length,
          queryBudget,
          totalQueries,
          searchedTypes,
          onSources: (count) => {
            sourcesSeen += count;
          },
          persist: async (unit, isLast) => {
            const next = isLast
              ? advance([`pp:${painPoint.painPointId}`], {
                  painPointIndex: index + 1,
                  economicDone: checkpoint.cursor.economicDone,
                })
              : advance(
                  [],
                  { painPointIndex: index, economicDone: checkpoint.cursor.economicDone },
                  usedBeforePainPoint,
                );
            await services.concurrencyLimiter.run(() =>
              ports.findings.persistCompetitorUnit(sessionId, unit, next),
            );
          },
        });
        if (result.status === "stopped") stopped = true;
      }

      if (!stopped && !checkpoint.cursor.economicDone) {
        const economic = await readEconomicContext({
          context,
          settings,
          ports,
          runtime,
          persist: async (unit) => {
            const next = advance([], {
              painPointIndex: checkpoint.cursor.painPointIndex,
              economicDone: true,
            });
            await ports.findings.persistMarketContext(sessionId, unit, next);
          },
        });
        if (economic === "stopped") stopped = true;
        else if (economic === "persisted") searchedTypes.add("official_statistics");
      }

      if (stopped) {
        const remaining = runtime.onWorkRemaining();
        if (remaining.outcome === "continue") return "continue";
      }

      if (painPoints.length > 0) {
        if (sourcesSeen === 0) runtime.limitations.add("no_sources_found");
        else if (searchedTypes.size < 2) runtime.limitations.add("single_source_type");
      }
      logDiscards(STAGE, runtime);
      const records = runtime.limitationRecords();
      if (records.length > 0) {
        await ports.findings.recordLimitations(sessionId, STAGE, records);
      }
      await ports.checkpoints.markComplete(sessionId, STAGE);
      return "completed";
    },
  };
}

/** `validated` Pain_Points (at least two independent sources) in a stable order (normalized title, then identifier). */

function validatedPainPoints(snapshot: FindingsSnapshot): SnapshotPainPoint[] {
  return snapshot.painPoints
    .filter((painPoint) => painPoint.validationStatus === "validated")
    .sort((a, b) => {
      const byTitle = normalizeKey(a.title).localeCompare(normalizeKey(b.title));
      return byTitle !== 0 ? byTitle : a.painPointId.localeCompare(b.painPointId);
    });
}

interface PainPointInput {
  readonly context: StageContext;
  readonly ports: MarketResearchPorts;
  readonly settings: AgentSettings;
  readonly runtime: AgentRuntime;
  readonly snapshot: FindingsSnapshot;
  readonly painPoint: SnapshotPainPoint;
  readonly index: number;
  readonly painPointCount: number;
  readonly queryBudget: number;
  readonly totalQueries: number;
  readonly searchedTypes: Set<SourceType>;
  readonly onSources: (count: number) => void;
  readonly persist: (unit: CompetitorUnit, isLast: boolean) => Promise<void>;
}

async function processPainPoint(input: PainPointInput): Promise<PainPointResult> {
  const { context, runtime, painPoint, settings, ports } = input;
  const { services, sessionId, configuration } = context;

  // 1. Searches (reviews and web). Queries come from the title and marketPhrases, no analysis (DD10).
  const plan = resolvePlan("market_research", configuration.languages, input.queryBudget);
  const phrases = input.snapshot.audienceProfile?.marketPhrases ?? [];
  const countryCode = countryCodeForRegion(configuration.region);
  const sourcesTotal = runtime.used().sources + runtime.remaining("sources");
  const plannedResults = Math.max(
    1,
    Math.min(MAX_RESULTS_PER_SEARCH, Math.floor(sourcesTotal / Math.max(1, input.totalQueries))),
  );
  const found = new Map<string, SearchResult>();
  for (const [position, entry] of plan.entries()) {
    const maxResults = Math.min(plannedResults, runtime.remaining("sources"), 20);
    if (maxResults <= 0) {
      if (runtime.limitations.count("allotment_exhausted") === 0) {
        runtime.limitations.add("allotment_exhausted");
      }
      continue;
    }
    const decision = runtime.begin("search", "queries");
    if (!decision.ok) {
      if (decision.reason === "deadline") return { status: "stopped" };
      break;
    }
    let results: Awaited<ReturnType<typeof services.search.search>>;
    try {
      results = await services.search.search({
        query: buildQuery(entry, position, painPoint.title, phrases, configuration.region),
        sourceType: entry.sourceType,
        maxResults,
        searchDepth: entry.depth,
        ...(countryCode === undefined ? {} : { countryCode }),
      });
    } catch (error) {
      // A refused budget, or an outage on the last attempt, ends the searching.
      onSearchFailure(error, runtime);
      break;
    }
    const accepted = results.slice(0, maxResults);
    runtime.consumeSources(accepted.length);
    input.onSources(accepted.length);
    for (const result of accepted) {
      input.searchedTypes.add(result.sourceType);
      const canonical = canonicalizeUrl(result.url);
      if (canonical.ok && !found.has(canonical.url)) found.set(canonical.url, result);
    }
  }

  // 2. Resolve the results to Pool_Sources. A source the pool refused is skipped.
  const candidates: Candidate[] = [];
  for (const [canonicalUrl, result] of found) {
    const pool = await services.researchPool.getByCanonicalUrl(sessionId, canonicalUrl);
    if (pool === null) continue;
    candidates.push({
      canonicalUrl,
      pool,
      title: result.title,
      snippet: result.snippet,
      relevance: result.relevanceScore ?? 0,
      extracted: pool.extractedContent,
    });
  }
  candidates.sort((a, b) => b.relevance - a.relevance);
  const limited = candidates.slice(0, MAX_CANDIDATES_PER_ANALYSIS);

  // 3. Extract the most relevant sources within a fair share of the extraction allotment.
  const pendingPainPoints = Math.max(1, input.painPointCount - input.index);
  const extractionQuota = Math.max(
    1,
    Math.floor(runtime.remaining("extractions") / pendingPainPoints),
  );
  const toRead = limited
    .filter((candidate) => candidate.extracted === null)
    .filter((candidate) => !isKnownUnextractable(candidate.pool.originalUrl))
    .slice(0, Math.max(0, extractionQuota));
  const byUrl = new Map(toRead.map((candidate) => [candidate.pool.originalUrl, candidate]));
  const read = await extractPages({
    services,
    runtime,
    urls: toRead.map((candidate) => candidate.pool.originalUrl),
    width: context.scopeLimits.maxConcurrency,
    onRead: (url, text) => {
      const candidate = byUrl.get(url);
      if (candidate !== undefined) candidate.extracted = text;
    },
  });
  if (read.stoppedByDeadline) return { status: "stopped" };

  // DD5: a source with neither extracted content nor a snippet in hand cannot be cited.
  const citable = limited.filter(
    (candidate) => candidate.extracted !== null || candidate.snippet.trim() !== "",
  );
  if (citable.length === 0) return { status: "done" };

  // 4. One analysis for this Pain_Point.
  const decision = runtime.begin("analysis", "analyses");
  if (!decision.ok) {
    return decision.reason === "deadline" ? { status: "stopped" } : { status: "done" };
  }
  const handles = buildHandleMap(citable);
  let response;
  try {
    response = await services.analyze(
      {
        systemInstruction: COMPETITORS_SYSTEM_INSTRUCTION,
        untrustedContent: buildUntrustedContent(painPoint, handles, settings.llmMaxInputChars),
        outputSchema: CompetitorsOutputSchema,
        temperature: 0,
      },
      toAnalysisDescriptor(),
    );
  } catch (error) {
    // One answer that cannot be used loses this Pain_Point's competitors, not the research.
    if (degradeAnalysis(error, runtime) === null) throw error;
    return { status: "done" };
  }
  await ports.runs.recordRun(sessionId, STAGE, {
    model: response.model,
    promptVersion: COMPETITORS_DESCRIPTOR.promptVersion,
  });
  const output = response.value;
  if (output.insufficientEvidence) runtime.limitations.add("insufficient_evidence");

  // 5. Verify references and build the units.
  const units = buildCompetitorUnits({
    output,
    handles,
    painPoint,
    snapshot: input.snapshot,
    settings,
    runtime,
  });
  if (units.length === 0) {
    if (!output.insufficientEvidence) runtime.limitations.add("insufficient_evidence");
    return { status: "done" };
  }
  for (const [position, unit] of units.entries()) {
    await input.persist(unit, position === units.length - 1);
  }
  return { status: "done" };
}

function toAnalysisDescriptor(): AnalysisDescriptor {
  return {
    agentType: COMPETITORS_DESCRIPTOR.agentType,
    promptVersion: COMPETITORS_DESCRIPTOR.promptVersion,
    outputSchemaVersion: String(COMPETITORS_DESCRIPTOR.outputSchemaVersion),
  };
}

const CONTROL_CHARACTERS = /\p{Cc}/gu;

/** Query text from the title and the per-language phrases of the Audience_Profile. */
function buildQuery(
  entry: ResolvedPlanEntry,
  position: number,
  title: string,
  phrases: readonly {
    readonly language: string;
    readonly alternatives: readonly string[];
    readonly pricing: readonly string[];
    readonly complaints: readonly string[];
  }[],
  region: string,
): string {
  const forLanguage = phrases.find((phrase) => phrase.language === entry.language);
  const pick = (list: readonly string[] | undefined, fallback: string): string =>
    list !== undefined && list.length > 0 ? (list[position % list.length] as string) : fallback;
  let qualifier: string;
  if (entry.sourceType === "reviews") qualifier = pick(forLanguage?.complaints, "reviews");
  else if (entry.depth === "advanced") qualifier = pick(forLanguage?.pricing, "pricing");
  else qualifier = pick(forLanguage?.alternatives, "alternatives");
  const topic = `${title} ${qualifier}`.replace(CONTROL_CHARACTERS, " ").slice(0, 300);
  return withRegion(topic, region)
    .replace(CONTROL_CHARACTERS, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 400);
}

/** Labeled Untrusted_Content parts. Handles come from the pool, never from source text. */
function buildUntrustedContent(
  painPoint: SnapshotPainPoint,
  handles: HandleMap<Candidate>,
  maxInputChars: number,
): string[] {
  const parts = [
    `[${PAIN_POINT_HANDLE} title] ${painPoint.title}`,
    `[${PAIN_POINT_HANDLE} description] ${painPoint.description}`,
  ];
  const share = Math.max(200, Math.floor(maxInputChars / (handles.handles.length + 1)));
  for (const handle of handles.handles) {
    const candidate = handles.sources.get(handle) as Candidate;
    if (candidate.title !== "") parts.push(`[${handle} title] ${candidate.title.slice(0, 300)}`);
    if (candidate.extracted !== null) {
      parts.push(`[${handle} text] ${candidate.extracted.slice(0, share)}`);
    }
    if (candidate.snippet.trim() !== "") {
      parts.push(`[${handle} snippet] ${candidate.snippet.slice(0, 500)}`);
    }
  }
  return parts.slice(0, 50);
}

interface BuildUnitsInput {
  readonly output: CompetitorsOutput;
  readonly handles: HandleMap<Candidate>;
  readonly painPoint: SnapshotPainPoint;
  readonly snapshot: FindingsSnapshot;
  readonly settings: AgentSettings;
  readonly runtime: AgentRuntime;
}

function buildCompetitorUnits(input: BuildUnitsInput): CompetitorUnit[] {
  const { output, painPoint, snapshot, settings, runtime } = input;
  const alreadyLinked = new Set(
    snapshot.competitors
      .filter((competitor) =>
        competitor.painPointLinks.some((link) => link.painPointId === painPoint.painPointId),
      )
      .map((competitor) => normalizeKey(competitor.name)),
  );
  const slots = Math.max(0, settings.competitorsPerPainPointMax - alreadyLinked.size);
  const seen = new Set<string>();
  let newCount = 0;
  const built: Omit<CompetitorUnit, "painPointLinks">[] = [];
  const coverages: CompetitorItem["coverage"][number][] = [];
  const linkOf: { coverage: CompetitorItem["coverage"][number] }[] = [];

  for (const item of output.competitors) {
    const nameKey = normalizeKey(item.name);
    const coverage = item.coverage.find((entry) => entry.painPoint === PAIN_POINT_HANDLE);
    const isNew = !alreadyLinked.has(nameKey);
    if (seen.has(nameKey) || coverage === undefined || (isNew && newCount >= slots)) {
      runtime.discard();
      continue;
    }
    const unit = verifyCompetitor(item, input.handles, settings);
    if (unit === null) {
      runtime.discard();
      continue;
    }
    seen.add(nameKey);
    if (isNew) newCount += 1;
    built.push(unit);
    coverages.push(coverage);
    linkOf.push({ coverage });
  }

  const summary = analysisSummary(coverages, input.handles.handles.length);
  return built.map((unit, position) => {
    const coverage = (linkOf[position] as { coverage: CompetitorItem["coverage"][number] })
      .coverage;
    return {
      ...unit,
      painPointLinks: [
        {
          painPointId: painPoint.painPointId,
          coverage: coverage.coverage,
          limitationNote: coverage.limitationNote,
          analysisSummary: summary,
        },
      ],
    };
  });
}

/** Fixed wording built from counts. The model's text is never used as the analysis summary. */
function analysisSummary(
  coverages: readonly CompetitorItem["coverage"][number][],
  sourceCount: number,
): string {
  const count = (value: "none" | "partial" | "full") =>
    coverages.filter((entry) => entry.coverage === value).length;
  return (
    `Automated competitor analysis over ${sourceCount} source(s): ${coverages.length} competitor(s) ` +
    `found (coverage full ${count("full")}, partial ${count("partial")}, none ${count("none")}). ` +
    "This is not a guarantee."
  );
}

/** Verifies one competitor. Returns null when no verified evidence supports it. */
function verifyCompetitor(
  item: CompetitorItem,
  handles: HandleMap<Candidate>,
  settings: AgentSettings,
): Omit<CompetitorUnit, "painPointLinks"> | null {
  const evidence: EvidenceInput[] = [];
  const classes: EvidenceClass[] = [];
  const candidates: Candidate[] = [];
  const indexByKey = new Map<string, number>();
  const mapped = item.evidence.map((entry): number | null => {
    const candidate = resolveHandle(handles, entry.handle);
    if (candidate === undefined) return null;
    const verdict = locateExcerpt({
      excerpt: entry.excerpt,
      extractedContent: candidate.extracted,
      snippets: [candidate.snippet],
      maxChars: settings.evidenceExcerptMaxChars,
    });
    if (!verdict.ok) return null;
    const key = `${candidate.pool.id}|${verdict.excerptHash}|${entry.class}`;
    const existing = indexByKey.get(key);
    if (existing !== undefined) return existing;
    evidence.push({
      sourceId: candidate.pool.id,
      excerpt: verdict.span,
      excerptOrigin: verdict.origin,
      evidenceClass: entry.class,
    });
    classes.push(entry.class);
    candidates.push(candidate);
    indexByKey.set(key, evidence.length - 1);
    return evidence.length - 1;
  });

  const claims: CompetitorUnit["claims"][number][] = [];
  const commercialExcerpts: string[] = [];
  const usedEvidence = new Set<number>();
  for (const statement of item.statements) {
    const refs = [
      ...new Set(
        statement.evidenceRefs.flatMap((ref) => {
          const index = mapped[ref];
          return index === null || index === undefined ? [] : [index];
        }),
      ),
    ];
    if (refs.length === 0) continue;
    const excerpts = refs.map((ref) => (evidence[ref] as EvidenceInput).excerpt);
    if (statement.type === "fact" && !verifyFactNumbers(statement.text, excerpts)) continue;
    claims.push({
      statement: statement.text,
      claimType: statement.type,
      minIndependentSources: 1,
      evidence: refs,
    });
    refs.forEach((ref) => usedEvidence.add(ref));
    if (statement.kind === "pricing") {
      for (const ref of refs) {
        if (classes[ref] === "commercial")
          commercialExcerpts.push((evidence[ref] as EvidenceInput).excerpt);
      }
    }
  }
  if (claims.length === 0) return null;

  // Keep only the evidence that a surviving claim cites, and re-index the claims.
  const keep = [...usedEvidence].sort((a, b) => a - b);
  const reindex = new Map(keep.map((oldIndex, newIndex) => [oldIndex, newIndex]));
  const keptEvidence = keep.map((index) => evidence[index] as EvidenceInput);
  const keptCandidates = keep.map((index) => candidates[index] as Candidate);
  const keptClaims = claims.map((claim) => ({
    ...claim,
    evidence: claim.evidence.map((ref) => reindex.get(ref) as number),
  }));

  // Requirement 16.5: documented only with a verified commercial Excerpt that states the price.
  const documented =
    item.pricingStatus === "documented" &&
    item.pricingText !== null &&
    commercialExcerpts.length > 0 &&
    verifyFactNumbers(item.pricingText, commercialExcerpts);

  return {
    name: item.name,
    competitorType: item.type,
    websiteUrl: websiteFor(item.name, keptCandidates),
    features: item.features.filter((feature) => feature.length <= MAX_TEXT_FIELD),
    businessModel: item.businessModel,
    limitations: item.limitations.filter((limitation) => limitation.length <= MAX_TEXT_FIELD),
    pricingStatus: documented ? "documented" : "unavailable",
    pricing: documented ? (item.pricingText as string).slice(0, MAX_TEXT_FIELD) : null,
    evidence: keptEvidence,
    claims: keptClaims,
  };
}

const compact = (text: string): string => normalizeKey(text).replace(/\s+/gu, "");

/** Requirement 16.7: a Pool_Source canonical URL whose host or title ties to the name, else null. */
function websiteFor(name: string, cited: readonly Candidate[]): string | null {
  const key = compact(name);
  if (key.length < 3) return null;
  for (const candidate of cited) {
    const host = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/u.exec(candidate.canonicalUrl)?.[1] ?? "";
    if (compact(host).includes(key) || compact(candidate.title).includes(key)) {
      return candidate.canonicalUrl;
    }
  }
  return null;
}

interface EconomicInput {
  readonly context: StageContext;
  readonly settings: AgentSettings;
  readonly ports: MarketResearchPorts;
  readonly runtime: AgentRuntime;
  readonly persist: (unit: MarketContextUnit) => Promise<void>;
}

/** Requirements 16.8 to 16.11. Each call counts as one Reserve query unit (DD13). */
async function readEconomicContext(
  input: EconomicInput,
): Promise<"persisted" | "skipped" | "stopped"> {
  const { context, runtime, ports } = input;
  const { configuration, services, sessionId } = context;
  const countryCode = countryCodeForRegion(configuration.region);
  if (countryCode === undefined) {
    runtime.limitations.add("no_economic_context");
    return "skipped";
  }
  const endYear = ports.clock.now().getUTCFullYear() - 1;
  const observations: IndicatorObservation[] = [];
  for (const indicatorCode of ECONOMIC_INDICATORS) {
    const decision = runtime.begin("economicData", null);
    if (!decision.ok) return "stopped";
    const rows = await services.economicData.getIndicator({
      indicatorCode,
      codes: [countryCode],
      startYear: endYear - ECONOMIC_LOOKBACK_YEARS + 1,
      endYear,
    });
    const own = rows
      .filter((row) => row.indicatorCode === indicatorCode)
      .sort((a, b) => b.year - a.year);
    // Latest observation with a value; otherwise the latest one, reported as unavailable.
    const chosen = own.find((row) => row.value !== null) ?? own[0];
    if (chosen !== undefined) observations.push(chosen);
  }
  const limited = observations.slice(0, MAX_ECONOMIC_OBSERVATIONS);

  const indicators: MarketContextUnit["indicators"][number][] = [];
  const evidence: EvidenceInput[] = [];
  const claims: MarketContextUnit["claims"][number][] = [];
  for (const observation of limited) {
    const canonical = canonicalizeUrl(observation.sourceUrl);
    if (!canonical.ok) continue;
    const source = await services.researchPool.getByCanonicalUrl(sessionId, canonical.url);
    if (source === null) continue;
    indicators.push({
      indicatorCode: observation.indicatorCode,
      countryCode: observation.code,
      year: observation.year,
      // A null value stays null: unavailable, never zero or an estimate (Requirement 16.10).
      value: observation.value,
      sourceId: source.id,
    });
    if (observation.value === null) continue;
    const statement =
      `${observation.indicatorName}, ${observation.name}, ${observation.year}: ${observation.value}`.slice(
        0,
        500,
      );
    evidence.push({
      sourceId: source.id,
      excerpt: statement,
      excerptOrigin: "search_snippet",
      evidenceClass: "contextual",
    });
    claims.push({
      statement,
      claimType: "fact",
      minIndependentSources: 1,
      evidence: [evidence.length - 1],
    });
  }
  if (indicators.length === 0) {
    runtime.limitations.add("no_economic_context");
    return "skipped";
  }
  await input.persist({ indicators, evidence, claims });
  return "persisted";
}
