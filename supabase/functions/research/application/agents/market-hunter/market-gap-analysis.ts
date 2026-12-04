import type { EvidenceClass } from "@problem-hunter/contracts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import { countryCodeForRegion } from "../../../domain/evidence/region-country.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { locateExcerpt } from "../../../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../../../domain/evidence/text-normalize.ts";
import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { EvidenceInput } from "../../ports/evidence-store.ts";
import type {
  FindingsSnapshot,
  FindingsStore,
  MarketGapUnit,
  SnapshotCompetitor,
  SnapshotPainPoint,
} from "../../ports/findings-store.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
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
} from "../shared/agent-runtime.ts";
import { degradeAnalysis, onSearchFailure } from "../shared/degrade.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import { resolvePlan, withRegion } from "../shared/search-plan.ts";
import { buildHandleMap, resolveHandle, type HandleMap } from "../shared/source-handles.ts";
import { MARKET_GAPS_DESCRIPTOR, MARKET_GAPS_SYSTEM_INSTRUCTION } from "./prompts.ts";
import {
  MarketGapsOutputSchema,
  type MarketEvidence,
  type MarketGapItem,
  type MarketGapsOutput,
} from "./schemas.ts";

const STAGE = "market_gap_analysis" as const;
const MAX_SOURCES_IN_PROMPT = 15;
const MIN_POOLED_SOURCES = 2;
const MAX_RESULTS_PER_SEARCH = 5;

type GapCheckpoint = Extract<StageCheckpoint, { stage: "market_gap_analysis" }>;

/** Ports the handler needs besides the stage services. Handlers read no environment variable. */
export interface MarketGapAnalysisPorts {
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

/** A Pool_Source the analysis may cite, with the text the verifier checks Excerpts against. */
interface Candidate {
  readonly canonicalUrl: string;
  readonly pool: PoolSource;
  readonly title: string;
  readonly snippet: string;
  readonly extracted: string | null;
}

/**
 * Market Hunter, stage `market_gap_analysis` (Requirement 17).
 * Reuses Pool_Sources before searching, skips a Pain_Point that a Competitor fully covers,
 * analyzes the rest once with `market-hunter.gaps@1`, verifies every reference, and persists
 * at most one Market_Gap per Pain_Point, always backed by an `interpretation` Claim.
 */
export function makeMarketGapAnalysisHandler(
  ports: MarketGapAnalysisPorts,
  settings: AgentSettings,
): StageHandler {
  return {
    stage: STAGE,
    agentType: "market_hunter",
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, scopeLimits, attempt } = context;
      const loaded = await loadCheckpoint(ports.checkpoints, sessionId, STAGE);
      let checkpoint: GapCheckpoint =
        loaded !== null && loaded.stage === STAGE ? loaded : initialCheckpoint(STAGE);
      const runtime = createAgentRuntime({
        settings,
        clock: ports.clock,
        abortSignal: context.abortSignal,
        attempt,
        allotment: computeAllotments(scopeLimits).market_gap_analysis,
        checkpoint: loaded,
      });

      const snapshot = await ports.findings.loadFindings(sessionId);
      const validated = snapshot.painPoints
        // Only a problem with at least two independent sources is a finding.
        .filter((painPoint) => painPoint.validationStatus === "validated")
        .sort((a, b) => {
          const byTitle = normalizeKey(a.title).localeCompare(normalizeKey(b.title));
          return byTitle !== 0 ? byTitle : a.painPointId.localeCompare(b.painPointId);
        });

      // Requirement 17.4 and 17.5: skip fully covered Pain_Points and those that already have a gap.
      const pending: SnapshotPainPoint[] = [];
      for (const painPoint of validated) {
        if (isDone(checkpoint, `pp:${painPoint.painPointId}`)) continue;
        if (snapshot.marketGaps.some((gap) => gap.painPointId === painPoint.painPointId)) continue;
        if (isFullyCovered(snapshot, painPoint.painPointId)) {
          runtime.limitations.add("no_gap_found");
          continue;
        }
        pending.push(painPoint);
      }

      let stopped = false;
      if (pending.length > 0) {
        const candidates = await gatherCandidates(context, runtime, pending, snapshot);
        stopped = candidates === "stopped";
        if (candidates !== "stopped" && candidates.length > 0) {
          const result = await analyzeAndPersist({
            context,
            ports,
            settings,
            runtime,
            snapshot,
            pending,
            candidates,
            getCheckpoint: () => checkpoint,
            setCheckpoint: (next) => {
              checkpoint = next;
            },
          });
          stopped = result === "stopped";
        }
      }

      if (stopped) {
        const remaining = runtime.onWorkRemaining();
        if (remaining.outcome === "continue") return "continue";
      }
      logDiscards(STAGE, runtime);
      const records = runtime.limitationRecords();
      if (records.length > 0) await ports.findings.recordLimitations(sessionId, STAGE, records);
      await ports.checkpoints.markComplete(sessionId, STAGE);
      return "completed";
    },
  };
}

/** A Competitor with `coverage` full for the Pain_Point and no documented limitation. */
function isFullyCovered(snapshot: FindingsSnapshot, painPointId: string): boolean {
  return snapshot.competitors.some(
    (competitor) =>
      competitor.limitations.length === 0 &&
      competitor.painPointLinks.some(
        (link) => link.painPointId === painPointId && link.coverage === "full",
      ),
  );
}

/**
 * Pool_Sources with extracted content come first (Requirement 17.1). Only when fewer than
 * two exist does the handler search, using the stage's two planned queries.
 */
async function gatherCandidates(
  context: StageContext,
  runtime: AgentRuntime,
  pending: readonly SnapshotPainPoint[],
  snapshot: FindingsSnapshot,
): Promise<Candidate[] | "stopped"> {
  const { services, sessionId, configuration } = context;
  const pooled = (await services.researchPool.listSources(sessionId))
    .filter((source) => source.origin !== "economic_data" && source.extractedContent !== null)
    .sort((a, b) => Number(b.sourceType === "reviews") - Number(a.sourceType === "reviews"))
    .slice(0, MAX_SOURCES_IN_PROMPT);
  const byUrl = new Map<string, Candidate>();
  for (const pool of pooled) {
    byUrl.set(pool.canonicalUrl, {
      canonicalUrl: pool.canonicalUrl,
      pool,
      title: "",
      snippet: "",
      extracted: pool.extractedContent,
    });
  }

  if (byUrl.size < MIN_POOLED_SOURCES) {
    const first = pending[0] as SnapshotPainPoint;
    const plan = resolvePlan(STAGE, configuration.languages, runtime.remaining("queries"));
    const complaints = snapshot.audienceProfile?.marketPhrases[0]?.complaints[0] ?? "limitations";
    const countryCode = countryCodeForRegion(configuration.region);
    for (const entry of plan) {
      const maxResults = Math.min(MAX_RESULTS_PER_SEARCH, runtime.remaining("sources"), 20);
      if (maxResults <= 0) break;
      const decision = runtime.begin("search", "queries");
      if (!decision.ok) {
        if (decision.reason === "deadline") return "stopped";
        break;
      }
      const qualifier = entry.sourceType === "reviews" ? complaints : "alternatives";
      const query = withRegion(`${first.title} ${qualifier}`, configuration.region)
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 400);
      let results: Awaited<ReturnType<typeof services.search.search>>;
      try {
        results = await services.search.search({
          query,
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
      for (const result of accepted) {
        const canonical = canonicalizeUrl(result.url);
        if (!canonical.ok || byUrl.has(canonical.url)) continue;
        const pool = await services.researchPool.getByCanonicalUrl(sessionId, canonical.url);
        if (pool === null) continue;
        byUrl.set(canonical.url, {
          canonicalUrl: canonical.url,
          pool,
          title: result.title,
          snippet: result.snippet,
          extracted: pool.extractedContent,
        });
      }
    }
  }
  // DD5: a source with neither text nor snippet in hand cannot be cited.
  return [...byUrl.values()]
    .filter((candidate) => candidate.extracted !== null || candidate.snippet.trim() !== "")
    .slice(0, MAX_SOURCES_IN_PROMPT);
}

interface AnalyzeInput {
  readonly context: StageContext;
  readonly ports: MarketGapAnalysisPorts;
  readonly settings: AgentSettings;
  readonly runtime: AgentRuntime;
  readonly snapshot: FindingsSnapshot;
  readonly pending: readonly SnapshotPainPoint[];
  readonly candidates: readonly Candidate[];
  readonly getCheckpoint: () => GapCheckpoint;
  readonly setCheckpoint: (checkpoint: GapCheckpoint) => void;
}

async function analyzeAndPersist(input: AnalyzeInput): Promise<"done" | "stopped"> {
  const { context, ports, settings, runtime, snapshot, pending } = input;
  const { services, sessionId, attempt } = context;

  const decision = runtime.begin("analysis", "analyses");
  if (!decision.ok) return decision.reason === "deadline" ? "stopped" : "done";

  const handles = buildHandleMap(input.candidates);
  const painPointHandles = new Map(
    pending.map((painPoint, index) => [handleFor("P", index), painPoint] as const),
  );
  const relevantCompetitors = snapshot.competitors.filter((competitor) =>
    competitor.painPointLinks.some((link) =>
      pending.some((painPoint) => painPoint.painPointId === link.painPointId),
    ),
  );
  const competitorHandles = new Map(
    relevantCompetitors.map((competitor, index) => [handleFor("C", index), competitor] as const),
  );

  let response;
  try {
    response = await services.analyze(
      {
        systemInstruction: MARKET_GAPS_SYSTEM_INSTRUCTION,
        untrustedContent: buildUntrustedContent({
          painPointHandles,
          competitorHandles,
          handles,
          maxInputChars: settings.llmMaxInputChars,
        }),
        outputSchema: MarketGapsOutputSchema,
        temperature: 0,
      },
      toAnalysisDescriptor(),
    );
  } catch (error) {
    // An answer that cannot be used means no gap for these Pain_Points; the research
    // continues. The checkpoint marks them done, so a resumed attempt does not ask again.
    if (degradeAnalysis(error, runtime) === null) throw error;
    const base = input.getCheckpoint();
    const next = advanceCheckpoint(base, attempt, {
      used: runtime.used(),
      doneKeys: pending.map((painPoint) => `pp:${painPoint.painPointId}`),
      cursor: { painPointIndex: base.cursor.painPointIndex + pending.length },
    });
    input.setCheckpoint(next);
    await ports.checkpoints.save(sessionId, next);
    return "done";
  }
  await ports.runs.recordRun(sessionId, STAGE, {
    model: response.model,
    promptVersion: MARKET_GAPS_DESCRIPTOR.promptVersion,
  });
  const output: MarketGapsOutput = response.value;
  if (output.insufficientEvidence) runtime.limitations.add("insufficient_evidence");

  const units: MarketGapUnit[] = [];
  let withoutCommercial = 0;
  for (const gap of output.gaps) {
    const painPoint = painPointHandles.get(gap.painPoint);
    const built =
      painPoint === undefined
        ? null
        : buildGapUnit(gap, output, painPoint, competitorHandles, handles, settings);
    if (built === null) {
      runtime.discard();
      continue;
    }
    units.push(built.unit);
    if (!built.hasCommercial) withoutCommercial += 1;
  }
  if (units.length === 0 && !output.insufficientEvidence) {
    runtime.limitations.add("insufficient_evidence");
  }
  runtime.limitations.add("commercial_viability_unproven", withoutCommercial);

  const doneKeys = pending.map((painPoint) => `pp:${painPoint.painPointId}`);
  for (const [position, unit] of units.entries()) {
    const isLast = position === units.length - 1;
    const base = input.getCheckpoint();
    const next = advanceCheckpoint(base, attempt, {
      used: runtime.used(),
      doneKeys: isLast ? doneKeys : [],
      cursor: {
        painPointIndex: isLast
          ? base.cursor.painPointIndex + pending.length
          : base.cursor.painPointIndex,
      },
    });
    input.setCheckpoint(next);
    await services.concurrencyLimiter.run(() =>
      ports.findings.persistMarketGapUnit(sessionId, unit, next),
    );
  }
  return "done";
}

function handleFor(prefix: "P" | "C", index: number): string {
  return `${prefix}${String(index + 1).padStart(2, "0")}`;
}

function toAnalysisDescriptor(): AnalysisDescriptor {
  return {
    agentType: MARKET_GAPS_DESCRIPTOR.agentType,
    promptVersion: MARKET_GAPS_DESCRIPTOR.promptVersion,
    outputSchemaVersion: String(MARKET_GAPS_DESCRIPTOR.outputSchemaVersion),
  };
}

/** Labeled Untrusted_Content parts. Handles come from persisted rows and the pool, never from source text. */
function buildUntrustedContent(input: {
  readonly painPointHandles: ReadonlyMap<string, SnapshotPainPoint>;
  readonly competitorHandles: ReadonlyMap<string, SnapshotCompetitor>;
  readonly handles: HandleMap<Candidate>;
  readonly maxInputChars: number;
}): string[] {
  const parts: string[] = [];
  for (const [handle, painPoint] of input.painPointHandles) {
    parts.push(`[${handle} title] ${painPoint.title}`);
    parts.push(`[${handle} description] ${painPoint.description}`);
  }
  for (const [handle, competitor] of input.competitorHandles) {
    parts.push(`[${handle} name] ${competitor.name}`);
    for (const link of competitor.painPointLinks) {
      for (const [painHandle, painPoint] of input.painPointHandles) {
        if (painPoint.painPointId === link.painPointId) {
          parts.push(`[${handle} coverage ${painHandle}] ${link.coverage}`);
        }
      }
    }
    if (competitor.limitations.length > 0) {
      parts.push(`[${handle} limitations] ${competitor.limitations.join("; ").slice(0, 1000)}`);
    }
  }
  const share = Math.max(200, Math.floor(input.maxInputChars / (input.handles.handles.length + 1)));
  for (const handle of input.handles.handles) {
    const candidate = input.handles.sources.get(handle) as Candidate;
    if (candidate.title !== "") parts.push(`[${handle} title] ${candidate.title.slice(0, 300)}`);
    if (candidate.extracted !== null) {
      parts.push(`[${handle} text] ${candidate.extracted.slice(0, share)}`);
    }
    if (candidate.snippet.trim() !== "") {
      parts.push(`[${handle} snippet] ${candidate.snippet.slice(0, 500)}`);
    }
  }
  return parts.slice(0, 80);
}

/**
 * Builds one gap unit. Every cited Excerpt must verify, every competitor handle must exist,
 * and at least one Claim must keep verified evidence (Requirements 17.2, 17.3).
 */
function buildGapUnit(
  gap: MarketGapItem,
  output: MarketGapsOutput,
  painPoint: SnapshotPainPoint,
  competitorHandles: ReadonlyMap<string, SnapshotCompetitor>,
  handles: HandleMap<Candidate>,
  settings: AgentSettings,
): { readonly unit: MarketGapUnit; readonly hasCommercial: boolean } | null {
  if (gap.competitors.some((handle) => !competitorHandles.has(handle))) return null;

  const evidence: EvidenceInput[] = [];
  const classes: EvidenceClass[] = [];
  const indexByKey = new Map<string, number>();
  const claims: MarketGapUnit["claims"][number][] = [];
  const seenStatements = new Set<string>();

  for (const ref of gap.claimRefs) {
    const claim = output.claims[ref];
    if (claim === undefined || seenStatements.has(normalizeKey(claim.statement))) continue;
    const refs = [
      ...new Set(
        claim.evidence.flatMap((entry) => {
          const index = verifyInto(entry, handles, settings, evidence, classes, indexByKey);
          return index === null ? [] : [index];
        }),
      ),
    ];
    if (refs.length === 0) continue;
    seenStatements.add(normalizeKey(claim.statement));
    claims.push({
      statement: claim.statement,
      // A Market_Gap is an interpretation, never a documented fact (Requirement 17.3).
      claimType: "interpretation",
      minIndependentSources: 1,
      evidence: refs,
    });
  }
  if (claims.length === 0) return null;

  return {
    unit: {
      painPointId: painPoint.painPointId,
      title: gap.title.slice(0, 300),
      description: gap.description,
      evidence,
      claims,
    },
    hasCommercial: classes.includes("commercial"),
  };
}

/** Verifies one cited Excerpt and appends it once. Returns its index, or null when it fails. */
function verifyInto(
  entry: MarketEvidence,
  handles: HandleMap<Candidate>,
  settings: AgentSettings,
  evidence: EvidenceInput[],
  classes: EvidenceClass[],
  indexByKey: Map<string, number>,
): number | null {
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
  indexByKey.set(key, evidence.length - 1);
  return evidence.length - 1;
}
