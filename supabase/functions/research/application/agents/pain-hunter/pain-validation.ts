import type { Level, SourceType } from "@problem-hunter/contracts";
import { locateExcerpt, verifyFactNumbers } from "../../../domain/evidence/excerpt-verifier.ts";
import { observedFrequency, validationStatus } from "../../../domain/evidence/frequency.ts";
import { countryCodeForRegion } from "../../../domain/evidence/region-country.ts";
import {
  independentSourceCount,
  type SourceEvidenceInput,
} from "../../../domain/evidence/source-independence.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { normalizeKey, normalizeWhitespace } from "../../../domain/evidence/text-normalize.ts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ClaimInput, EvidenceInput } from "../../ports/evidence-store.ts";
import type { FindingsStore, SnapshotPainPoint } from "../../ports/findings-store.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { StageContext, StageHandler, StageOutcome } from "../../ports/stage-handler.ts";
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
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import { degradeAnalysis, onSearchFailure } from "../shared/degrade.ts";
import { extractPages } from "../shared/extract-pages.ts";
import {
  resolvePlan,
  SEARCH_PLANS,
  type ResolvedPlanEntry,
  withRegion,
  type SearchableSourceType,
} from "../shared/search-plan.ts";
import { buildHandleMap, resolveHandle, type HandleMap } from "../shared/source-handles.ts";
import {
  PAIN_HUNTER_AGENT_TYPE,
  PAIN_HUNTER_OUTPUT_SCHEMA_VERSION,
  PAIN_HUNTER_PROMPT_VERSIONS,
  VALIDATION_SYSTEM_INSTRUCTION,
} from "./prompts.ts";
import { ValidationOutputSchema, type ValidationOutput } from "./schemas.ts";

const STAGE = "pain_validation" as const;
/** `LLMRequestFieldsSchema` allows at most 50 Untrusted_Content parts per request. */
const MAX_PARTS_PER_REQUEST = 50;
/** Bounds of one persisted unit (`EvidenceList` and `ClaimList` of the Findings_Store). */
const UNIT_LIST_MAX = 60;
const PLANNED_RESULTS = 5;
const QUERY_TOPIC_MAX_CHARS = 300;
const AUDIENCE_QUERY_MAX_CHARS = 100;
const TEXT_PART_MAX_CHARS = 2000;
/** Content of an already stored source that is compared for copying (see `independentCount`). */
const EXISTING_CONTENT_COMPARE_CHARS = 20_000;
/** Source_Types in which people describe their own problems, in query priority order. */
const FIRST_PERSON_TYPES: readonly SearchableSourceType[] = ["community", "tech_community"];

/** Everything the handler needs. Reads no environment variable and no credential. */
export interface PainValidationDeps {
  readonly settings: AgentSettings;
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

type ValidationCheckpoint = Extract<StageCheckpoint, { stage: "pain_validation" }>;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const flatten = (text: string, max: number): string =>
  text.replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Pain Hunter, stage `pain_validation` (Requirement 13).
 *
 * For each `candidate` Pain_Point in stable order: search first-person Source_Types first and
 * then the ones that differ from those already supporting it, extract, analyze once, and persist one validation unit with the
 * checkpoint. Every candidate leaves the stage as `validated` or `weak`, even when its
 * allotment is spent: the status then rests on the evidence it already has. Nothing is deleted.
 * Frequency, status, and the independent source count come from the Domain_Layer. Only the
 * intensity comes from the model.
 */
export function makePainValidationHandler(deps: PainValidationDeps): StageHandler {
  const { settings } = deps;
  return {
    stage: STAGE,
    agentType: PAIN_HUNTER_AGENT_TYPE,
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, services } = context;
      const previous = await loadCheckpoint(deps.checkpoints, sessionId, STAGE);
      let checkpoint = (previous ?? initialCheckpoint(STAGE)) as ValidationCheckpoint;
      const allotment = computeAllotments(context.scopeLimits)[STAGE];
      const runtime = createAgentRuntime({
        settings,
        clock: deps.clock,
        abortSignal: context.abortSignal,
        attempt: context.attempt,
        allotment,
        checkpoint: previous,
      });

      const snapshot = await deps.findings.loadFindings(sessionId);
      const candidates = snapshot.painPoints
        .filter((row) => row.validationStatus === "candidate")
        .sort(
          (a, b) =>
            compareText(normalizeKey(a.title), normalizeKey(b.title)) ||
            compareText(a.painPointId, b.painPointId),
        );
      const queryAllotment = allotment.queries;
      let truncated = false;

      for (const [position, painPoint] of candidates.entries()) {
        if (isDone(checkpoint, painPoint.painPointId)) continue;
        const poolBefore = await services.researchPool.listSources(sessionId);
        const existingIds = new Set(painPoint.supportingSources.map((s) => s.sourceId));
        const existingTypes = new Set<SourceType>(
          painPoint.supportingSources.map((source) => source.sourceType),
        );

        const snippets = new Map<string, string[]>();
        const relevance = new Map<string, number>();
        const found = new Set<string>();

        // --- 1. Search source types that corroborate from a different angle (13.1) ---
        if (!truncated) {
          // Every candidate gets its share of the stage's searches and sources, so the first
          // one cannot spend the whole allotment and leave the others unchecked.
          const candidatesLeft = candidates.length - position;
          const queryShare = Math.max(1, Math.floor(runtime.remaining("queries") / candidatesLeft));
          const sourceShare = Math.max(
            1,
            Math.floor(runtime.remaining("sources") / candidatesLeft),
          );
          const entries = pickEntries(
            existingTypes,
            context.configuration.languages,
            queryAllotment,
          ).slice(0, queryShare);
          let sourcesLeftForCandidate = sourceShare;
          const countryCode = countryCodeForRegion(context.configuration.region);
          for (const entry of entries) {
            const maxResults = Math.min(
              PLANNED_RESULTS,
              sourcesLeftForCandidate,
              runtime.remaining("sources"),
              20,
            );
            if (maxResults <= 0) {
              if (runtime.limitations.count("allotment_exhausted") === 0) {
                runtime.limitations.add("allotment_exhausted");
              }
              break;
            }
            const decision = runtime.begin("search", "queries");
            if (!decision.ok) {
              if (decision.reason === "deadline") {
                if (runtime.onWorkRemaining().outcome === "continue") return "continue";
                truncated = true;
              }
              break;
            }
            let results: Awaited<ReturnType<typeof services.search.search>>;
            try {
              results = await services.search.search({
                // The audience keeps the query on the researched people: a pain title alone
                // finds unrelated pages (insurance apps, travel guides) that share its words.
                query: withRegion(
                  `${painPoint.title.slice(0, QUERY_TOPIC_MAX_CHARS)} ${flatten(context.configuration.audience, AUDIENCE_QUERY_MAX_CHARS)}`,
                  context.configuration.region,
                ),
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
            sourcesLeftForCandidate -= accepted.length;
            for (const result of accepted) {
              const canonical = canonicalizeUrl(result.url);
              if (!canonical.ok) continue;
              found.add(canonical.url);
              const list = snippets.get(canonical.url) ?? [];
              if (result.snippet !== "") list.push(result.snippet);
              snippets.set(canonical.url, list);
              const score = result.relevanceScore;
              if (score !== undefined) {
                relevance.set(
                  canonical.url,
                  Math.max(relevance.get(canonical.url) ?? score, score),
                );
              }
            }
          }
        }

        const newSources = async (): Promise<PoolSource[]> =>
          (await services.researchPool.listSources(sessionId)).filter(
            (source) => found.has(source.canonicalUrl) && !existingIds.has(source.id),
          );

        // --- 2. Extraction within the allotment ---
        if (!truncated) {
          const pending = (await newSources())
            .filter((source) => source.extractedContent === null)
            .sort(
              (a, b) =>
                (relevance.get(b.canonicalUrl) ?? -1) - (relevance.get(a.canonicalUrl) ?? -1) ||
                compareText(a.canonicalUrl, b.canonicalUrl),
            );
          const read = await extractPages({
            services,
            runtime,
            urls: pending.map((source) => source.originalUrl),
            width: context.scopeLimits.maxConcurrency,
          });
          if (read.stoppedByDeadline) {
            if (runtime.onWorkRemaining().outcome === "continue") return "continue";
            truncated = true;
          }
        }

        // --- 3. One analysis of the corroborating sources ---
        let estimatedIntensity: Level | null = null;
        const evidence: EvidenceInput[] = [];
        const claims: ClaimInput[] = [];
        const sources = truncated ? [] : await newSources();
        const handleMap = buildHandleMap(sources);
        const parts = buildParts(painPoint, handleMap, snippets, context, settings);
        if (parts !== null) {
          const decision = runtime.begin("analysis", "analyses");
          if (!decision.ok) {
            if (decision.reason === "deadline") {
              if (runtime.onWorkRemaining().outcome === "continue") return "continue";
              truncated = true;
            }
          } else {
            let response;
            try {
              response = await services.analyze(
                {
                  systemInstruction: VALIDATION_SYSTEM_INSTRUCTION,
                  untrustedContent: [...parts.parts],
                  outputSchema: ValidationOutputSchema,
                },
                {
                  agentType: PAIN_HUNTER_AGENT_TYPE,
                  promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.validation,
                  outputSchemaVersion: String(PAIN_HUNTER_OUTPUT_SCHEMA_VERSION),
                },
              );
            } catch (error) {
              // Earlier attempts retry the whole stage. On the last one, an unavailable model
              // must not discard the stage: the candidate is classified from the evidence it
              // already has and the research records that the stage was cut short.
              // A malformed answer is not retried: this candidate is classified from the
              // evidence it already has, and the other candidates still run. A refused
              // budget stops the remaining analyses, which would be refused as well.
              const next = degradeAnalysis(error, runtime);
              if (next === null) throw error;
              if (next === "stop") truncated = true;
            }
            if (response !== undefined) {
              await deps.runs.recordRun(sessionId, STAGE, {
                model: response.model,
                promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.validation,
              });
              const reviewed = reviewOutput(response.value, {
                runtime,
                handleMap,
                allowedHandles: parts.handles,
                snippetsFor: (canonicalUrl) => snippets.get(canonicalUrl) ?? [],
                maxExcerptChars: settings.evidenceExcerptMaxChars,
              });
              evidence.push(...reviewed.evidence);
              claims.push(...reviewed.claims);
              // 13.5: the only value taken from the model. Withheld when it reports no evidence.
              estimatedIntensity = response.value.insufficientEvidence
                ? null
                : response.value.intensity;
            }
          }
        }

        // --- 4. Domain-derived classification (13.2 to 13.4) ---
        const count = independentCount(painPoint, evidence, poolBefore, sources);
        const unit = {
          painPointId: painPoint.painPointId,
          estimatedIntensity,
          observedFrequency: observedFrequency(Math.max(1, count)),
          validationStatus: validationStatus(count) as "validated" | "weak",
          independentSourceCount: count,
          evidence,
          claims,
        };
        const next = advanceCheckpoint(checkpoint, context.attempt, {
          used: runtime.used(),
          doneKeys: [painPoint.painPointId],
          cursor: { painPointIndex: position + 1 },
        });
        await deps.findings.persistValidationUnit(sessionId, unit, next);
        checkpoint = next;
      }

      // --- 5. Limitations and completion (13.9) ---
      const after = await deps.findings.loadFindings(sessionId);
      if (!after.painPoints.some((row) => row.validationStatus === "validated")) {
        runtime.limitations.add("no_validated_pain_points");
      }
      logDiscards(STAGE, runtime);
      const records = runtime.limitationRecords();
      if (records.length > 0) await deps.findings.recordLimitations(sessionId, STAGE, records);
      await deps.checkpoints.markComplete(sessionId, STAGE);
      return "completed";
    },
  };
}

// ---------------------------------------------------------------------------
// Search helpers

/**
 * The validation queries of one Pain_Point, in execution order. The plan is never filtered by
 * the evidence the Pain_Point already has. Instead:
 *  1. The first query is always first-person (`community`, else `tech_community`), even when
 *     the Pain_Point already rests on that type, because a query phrased with the pain title
 *     finds other threads than the one that produced it. Whether a new thread counts is
 *     decided by the independence rule, not here.
 *  2. The rest prefer Source_Types the Pain_Point does not have yet, then the others, each
 *     group in plan order. The plan lists a Source_Type once, so no type repeats.
 * Languages rotate over the plan positions as in every stage (Requirement 4.10). The result is
 * cut to the query allotment after the ordering, so a small allotment keeps the best queries.
 */
function pickEntries(
  existingTypes: ReadonlySet<SourceType>,
  languages: readonly string[],
  queryAllotment: number,
): ResolvedPlanEntry[] {
  const planned = resolvePlan(STAGE, languages, SEARCH_PLANS[STAGE].length);
  const first =
    FIRST_PERSON_TYPES.map((type) => planned.find((entry) => entry.sourceType === type)).find(
      (entry) => entry !== undefined,
    ) ?? null;
  const rest = planned.filter((entry) => entry !== first);
  const ordered = [
    ...(first === null ? [] : [first]),
    ...rest.filter((entry) => !existingTypes.has(entry.sourceType)),
    ...rest.filter((entry) => existingTypes.has(entry.sourceType)),
  ];
  return ordered.slice(0, Math.max(0, queryAllotment));
}

// ---------------------------------------------------------------------------
// Request parts

interface RequestParts {
  readonly parts: readonly string[];
  readonly handles: ReadonlySet<string>;
}

/**
 * Untrusted_Content parts: the configuration, the Pain_Point as stored, and one text part per
 * new source. Returns null when no source has text, so no analysis is spent on nothing.
 */
function buildParts(
  painPoint: SnapshotPainPoint,
  handleMap: HandleMap<PoolSource>,
  snippets: ReadonlyMap<string, readonly string[]>,
  context: StageContext,
  settings: AgentSettings,
): RequestParts | null {
  const { audience, region, languages, industry } = context.configuration;
  const header = [
    `[CONFIG audience] ${flatten(audience, 1000)}`,
    `[CONFIG region] ${flatten(region, 1000)}`,
    `[CONFIG languages] ${languages.join(", ")}`,
    ...(industry === undefined ? [] : [`[CONFIG industry] ${flatten(industry, 1000)}`]),
    `[PAIN title] ${flatten(painPoint.title, 300)}`,
    `[PAIN description] ${flatten(painPoint.description, TEXT_PART_MAX_CHARS)}`,
  ];
  const entries = handleMap.handles.flatMap((handle) => {
    const source = handleMap.sources.get(handle);
    if (source === undefined) return [];
    const text =
      source.extractedContent !== null && source.extractedContent !== ""
        ? source.extractedContent
        : (snippets.get(source.canonicalUrl) ?? []).join("\n");
    return text.trim() === "" ? [] : [{ handle, text }];
  });
  const room = MAX_PARTS_PER_REQUEST - header.length;
  const chosen = entries.slice(0, Math.max(0, room));
  if (chosen.length === 0) return null;

  const budget =
    settings.llmMaxInputChars -
    VALIDATION_SYSTEM_INSTRUCTION.length -
    header.reduce((sum, part) => sum + part.length, 0);
  const share = Math.floor(budget / chosen.length);
  const parts: string[] = [];
  const handles = new Set<string>();
  for (const entry of chosen) {
    const label = `[${entry.handle} text] `;
    const available = share - label.length;
    if (available <= 0) continue;
    parts.push(label + entry.text.slice(0, available));
    handles.add(entry.handle);
  }
  return parts.length === 0 ? null : { parts: [...header, ...parts], handles };
}

// ---------------------------------------------------------------------------
// Reference integrity (Requirement 10)

interface ReviewContext {
  readonly runtime: AgentRuntime;
  readonly handleMap: HandleMap<PoolSource>;
  readonly allowedHandles: ReadonlySet<string>;
  readonly snippetsFor: (canonicalUrl: string) => readonly string[];
  readonly maxExcerptChars: number;
}

/** Verifies every item and discards what fails. Claims index into the returned evidence. */
function reviewOutput(
  output: ValidationOutput,
  ctx: ReviewContext,
): { readonly evidence: EvidenceInput[]; readonly claims: ClaimInput[] } {
  const evidence: EvidenceInput[] = [];
  const evidenceIndex = new Map<string, number>();
  const kept = new Map<number, number>();

  output.evidence.forEach((item, originalIndex) => {
    const source = ctx.allowedHandles.has(item.handle)
      ? resolveHandle(ctx.handleMap, item.handle)
      : undefined;
    if (source === undefined) {
      ctx.runtime.discard(1, "unknown_handle");
      return;
    }
    const verdict = locateExcerpt({
      excerpt: item.excerpt,
      extractedContent: source.extractedContent,
      snippets: ctx.snippetsFor(source.canonicalUrl),
      maxChars: ctx.maxExcerptChars,
    });
    if (!verdict.ok) {
      ctx.runtime.discard(
        1,
        verdict.reason === "NOT_IN_SOURCE" || verdict.reason === "NOT_IN_SNIPPET"
          ? "excerpt_not_in_source"
          : "excerpt_empty_or_too_long",
      );
      return;
    }
    const key = `${source.id}|${normalizeWhitespace(verdict.span)}`;
    const existing = evidenceIndex.get(key);
    if (existing !== undefined) {
      kept.set(originalIndex, existing);
      return;
    }
    if (evidence.length >= UNIT_LIST_MAX) {
      ctx.runtime.discard(1, "duplicate_or_full");
      return;
    }
    evidence.push({
      sourceId: source.id,
      excerpt: verdict.span,
      excerptOrigin: verdict.origin,
      // 13.10: a complaint is never commercial evidence.
      evidenceClass: item.class === "commercial" ? "direct" : item.class,
    });
    evidenceIndex.set(key, evidence.length - 1);
    kept.set(originalIndex, evidence.length - 1);
  });

  const claims: ClaimInput[] = [];
  const claimKeys = new Set<string>();
  for (const claim of output.claims) {
    const refs = [
      ...new Set(
        claim.evidenceRefs.flatMap((ref) => {
          const index = kept.get(ref);
          return index === undefined ? [] : [index];
        }),
      ),
    ];
    const cited = refs.map((ref) => (evidence[ref] as EvidenceInput).excerpt);
    const key = normalizeKey(claim.statement);
    const kind = claim.type === "fact" || claim.type === "interpretation" ? claim.type : null;
    const supported =
      kind !== null &&
      refs.length > 0 &&
      key !== "" &&
      !claimKeys.has(key) &&
      (claim.type !== "fact" || verifyFactNumbers(claim.statement, cited));
    if (!supported || kind === null || claims.length >= UNIT_LIST_MAX) {
      ctx.runtime.discard(1, "claim_unsupported");
      continue;
    }
    claimKeys.add(key);
    claims.push({
      statement: claim.statement,
      // A pattern is never a direct statement.
      claimType: claim.assertsPattern ? "interpretation" : kind,
      minIndependentSources: claim.assertsPattern ? 2 : 1,
      evidence: refs,
    });
  }
  return { evidence, claims };
}

// ---------------------------------------------------------------------------
// Independent_Source_Count (Requirement 13.2)

/**
 * Counts the independent origins over the old and new sources of the Pain_Point. The Port
 * returns the old Excerpts only as Pool_Sources, so an old source is compared through its
 * extracted content: a new Excerpt that sits inside it, or a copy of it, merges the two. A new
 * source is compared through its accepted Excerpts. Equal content hashes and a source that
 * mentions another's URL merge as always.
 */
function independentCount(
  painPoint: SnapshotPainPoint,
  newEvidence: readonly EvidenceInput[],
  pool: readonly PoolSource[],
  newSources: readonly PoolSource[],
): number {
  const byId = new Map<string, PoolSource>(
    [...pool, ...newSources].map((source) => [source.id, source]),
  );
  const inputs = new Map<string, SourceEvidenceInput & { excerpts: string[] }>();
  const ensure = (sourceId: string) => {
    let input = inputs.get(sourceId);
    if (input === undefined) {
      const source = byId.get(sourceId);
      input = {
        sourceId,
        contentHash: source?.contentHash ?? "",
        canonicalUrl: source?.canonicalUrl ?? "",
        content: source?.extractedContent ?? null,
        excerpts: [],
      };
      inputs.set(sourceId, input);
    }
    return input;
  };
  for (const { sourceId } of painPoint.supportingSources) {
    const input = ensure(sourceId);
    if (input.content) input.excerpts.push(input.content.slice(0, EXISTING_CONTENT_COMPARE_CHARS));
  }
  for (const item of newEvidence) ensure(item.sourceId).excerpts.push(item.excerpt);
  return independentSourceCount([...inputs.values()]);
}
