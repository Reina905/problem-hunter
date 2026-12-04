import type { SourceType } from "@problem-hunter/contracts";
import { locateExcerpt, verifyFactNumbers } from "../../../domain/evidence/excerpt-verifier.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { normalizeKey, normalizeWhitespace } from "../../../domain/evidence/text-normalize.ts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ClaimInput, EvidenceInput } from "../../ports/evidence-store.ts";
import type { AudienceUnit, FindingsStore, PainPointUnit } from "../../ports/findings-store.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { SearchResult } from "../../ports/search-provider.ts";
import type { StageContext, StageHandler, StageOutcome } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import {
  logDiscards,
  advanceCheckpoint,
  createAgentRuntime,
  initialCheckpoint,
  isDone,
  loadCheckpoint,
  type AgentRuntime,
} from "../shared/agent-runtime.ts";
import { degradeAnalysis, isTransientProviderFailure } from "../shared/degrade.ts";
import { extractPages } from "../shared/extract-pages.ts";
import { executePlan, type ResolvedPlanEntry } from "../shared/search-plan.ts";
import { buildHandleMap, resolveHandle, type HandleMap } from "../shared/source-handles.ts";
import {
  DISCOVERY_SYSTEM_INSTRUCTION,
  PAIN_HUNTER_AGENT_TYPE,
  PAIN_HUNTER_OUTPUT_SCHEMA_VERSION,
  PAIN_HUNTER_PROMPT_VERSIONS,
} from "./prompts.ts";
import { DiscoveryOutputSchema, type DiscoveryOutput } from "./schemas.ts";

const STAGE = "pain_discovery" as const;
/** `LLMRequestFieldsSchema` allows at most 50 Untrusted_Content parts per request. */
const MAX_PARTS_PER_REQUEST = 50;
/**
 * Sources per analysis. One call over every source tends to return the one or two loudest
 * problems; small batches make the model read each source closely, so quieter recurring
 * problems surface too. Each batch costs one analysis from the stage allotment.
 */
const SOURCES_PER_BATCH = 5;
/**
 * Sources per analysis when only search snippets are available. A snippet is capped at 2000
 * characters, so twice as many still keep the request small, and the stage allotment
 * (normally 3 analyses) covers every snippet-only source instead of dropping the last ones.
 */
const SNIPPET_SOURCES_PER_BATCH = 10;
/**
 * Read order by Source_Type. People describe their own problems in communities, while general
 * web results about an audience are often written for someone else (agencies, employers,
 * vendors). Extraction and analysis reach the first-hand sources first.
 */
const SOURCE_TYPE_PRIORITY: Readonly<Record<SourceType, number>> = {
  community: 0,
  tech_community: 1,
  developer_issues: 1,
  reviews: 2,
  web: 3,
  official_statistics: 4,
};
const typePriority = (source: PoolSource): number => SOURCE_TYPE_PRIORITY[source.sourceType];
/**
 * Snippet length from which a search result is treated as carrying the page text. Tavily's
 * own summary is a few hundred characters; page text pushes the snippet towards its cap.
 */
const SNIPPET_HAS_PAGE_TEXT_CHARS = 600;
const snippetLength = (snippets: ReadonlyMap<string, readonly string[]>, source: PoolSource) =>
  (snippets.get(source.canonicalUrl) ?? []).reduce((sum, text) => sum + text.length, 0);
/** Bounds of one persisted unit (`EvidenceList` and `ClaimList` of the Findings_Store). */
const UNIT_LIST_MAX = 60;
const LIST_MAX = 20;
const TOPIC_MAX_CHARS = 300;

/** Everything the handler needs. Reads no environment variable and no credential. */
export interface PainDiscoveryDeps {
  readonly settings: AgentSettings;
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

type DiscoveryCheckpoint = Extract<StageCheckpoint, { stage: "pain_discovery" }>;

interface Draft {
  readonly title: string;
  readonly description: string;
  readonly affectedAudience: string;
  readonly category: string;
  readonly consequences: string[];
  readonly currentSolutions: string[];
  readonly evidence: EvidenceInput[];
  readonly evidenceIndex: Map<string, number>;
  readonly claims: ClaimInput[];
  readonly claimKeys: Set<string>;
}

interface Batch {
  readonly handles: ReadonlySet<string>;
  readonly parts: readonly string[];
}

/**
 * Pain Hunter, stage `pain_discovery` (Requirements 5.1, 10, 12).
 *
 * Phases: search (skipped on resume), extraction (skipped on resume), batched analysis.
 * A resumed attempt (checkpoint sequence above zero) reuses the Pool_Sources persisted by
 * the earlier attempt, because those searches and extractions are already paid for and
 * the batch cursor is only meaningful over the same sources.
 */
export function makePainDiscoveryHandler(deps: PainDiscoveryDeps): StageHandler {
  const { settings } = deps;
  return {
    stage: STAGE,
    agentType: PAIN_HUNTER_AGENT_TYPE,
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, services } = context;
      const previous = await loadCheckpoint(deps.checkpoints, sessionId, STAGE);
      let checkpoint = (previous ?? initialCheckpoint(STAGE)) as DiscoveryCheckpoint;
      const resumed = previous !== null && previous.sequence > 0;
      const runtime = createAgentRuntime({
        settings,
        clock: deps.clock,
        abortSignal: context.abortSignal,
        attempt: context.attempt,
        allotment: computeAllotments(context.scopeLimits)[STAGE],
        checkpoint: previous,
      });

      const findings = await deps.findings.loadFindings(sessionId);
      const knownKeys = new Set(findings.painPoints.map((row) => normalizeKey(row.title)));
      const snippets = new Map<string, string[]>();
      const relevance = new Map<string, number>();
      const fromThisRun = new Set<string>();

      // --- 1. Search ---
      if (!resumed) {
        const plan = await executePlan(services, runtime, {
          stage: STAGE,
          region: context.configuration.region,
          languages: context.configuration.languages,
          topicFor: makeTopicFor(findings.audienceProfile, context),
        });
        indexResults(plan.results, snippets, relevance, fromThisRun);
        if (plan.stoppedBy === "deadline" && runtime.onWorkRemaining().outcome === "continue") {
          return "continue";
        }
      }

      // The Research_Pool keeps the stage that FIRST found a source, so a source found by
      // audience_research and found again here still reports audience_research. On a first
      // run `fromThisRun` identifies it. On resume the search is skipped and `fromThisRun`
      // is empty, and the pool does not record which sources discovery re-found, so every
      // audience_research source is kept. This can include a few sources the first attempt
      // did not use. That is accepted: dropping a re-found source loses evidence, and an
      // extra source only adds a candidate for analysis.
      const stageSources = async (): Promise<PoolSource[]> =>
        (await services.researchPool.listSources(sessionId)).filter(
          (source) =>
            fromThisRun.has(source.canonicalUrl) ||
            source.discoveredByStage === STAGE ||
            (resumed && source.discoveredByStage === "audience_research"),
        );

      // --- 2. Extraction ---
      if (!resumed) {
        const pending = (await stageSources())
          .filter((source) => source.extractedContent === null)
          // A search result that already carries the page text can be quoted as it is.
          // `extractPages` drops sites that are never extractable (Reddit, Stack Overflow),
          // so the small extraction allotment reaches pages that can be read.
          // Search text is capped, so full pages are still read up to the extraction allotment.
          // Sources with little search text go first; the rest fill the remaining allotment.
          .sort(
            (a, b) =>
              Number(snippetLength(snippets, a) >= SNIPPET_HAS_PAGE_TEXT_CHARS) -
                Number(snippetLength(snippets, b) >= SNIPPET_HAS_PAGE_TEXT_CHARS) ||
              typePriority(a) - typePriority(b) ||
              (relevance.get(b.canonicalUrl) ?? -1) - (relevance.get(a.canonicalUrl) ?? -1) ||
              compareText(a.canonicalUrl, b.canonicalUrl),
          );
        const read = await extractPages({
          services,
          runtime,
          urls: pending.map((source) => source.originalUrl),
          width: context.scopeLimits.maxConcurrency,
        });
        if (read.stoppedByDeadline && runtime.onWorkRemaining().outcome === "continue") {
          return "continue";
        }
      }

      // --- 3. Analysis ---
      const sources = await stageSources();
      const handleMap = buildHandleMap(sources);
      const batches = buildBatches(sources, handleMap, snippets, context, settings);
      const startAt = checkpoint.cursor.batchIndex;

      for (let batchIndex = startAt; batchIndex < batches.length; batchIndex += 1) {
        const batch = batches[batchIndex] as Batch;
        const decision = runtime.begin("analysis", "analyses");
        if (!decision.ok) {
          if (decision.reason === "deadline" && runtime.onWorkRemaining().outcome === "continue") {
            return "continue";
          }
          break;
        }
        let response;
        try {
          response = await services.analyze(
            {
              systemInstruction: DISCOVERY_SYSTEM_INSTRUCTION,
              untrustedContent: [...batch.parts],
              outputSchema: DiscoveryOutputSchema,
            },
            {
              agentType: PAIN_HUNTER_AGENT_TYPE,
              promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.discovery,
              outputSchemaVersion: String(PAIN_HUNTER_OUTPUT_SCHEMA_VERSION),
            },
          );
        } catch (error) {
          // One batch that cannot be analyzed is lost; later batches run unless the cause
          // (an exhausted budget, an unavailable provider) would stop them too.
          const next = degradeAnalysis(error, runtime);
          if (next === null) throw error;
          // The provider was down for every attempt and nothing was found. Finishing here
          // would report a successful research with no findings, so the stage fails instead
          // and the session ends as failed with a provider error the user can retry.
          if (next === "stop" && knownKeys.size === 0 && isTransientProviderFailure(error)) {
            throw error;
          }
          if (next === "stop") break;
          checkpoint = advanceCheckpoint(checkpoint, context.attempt, {
            used: runtime.used(),
            cursor: { batchIndex: batchIndex + 1 },
          });
          await deps.checkpoints.save(sessionId, checkpoint);
          continue;
        }
        await deps.runs.recordRun(sessionId, STAGE, {
          model: response.model,
          promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.discovery,
        });

        const drafts = reviewOutput(response.value, {
          runtime,
          handleMap,
          allowedHandles: batch.handles,
          snippetsFor: (canonicalUrl) => snippets.get(canonicalUrl) ?? [],
          maxExcerptChars: settings.evidenceExcerptMaxChars,
        });

        // Enforce PAIN_POINTS_MAX. A merge into a known Pain_Point never adds a new one.
        const accepted: { readonly key: string; readonly draft: Draft }[] = [];
        const admitted = new Set(knownKeys);
        for (const draft of drafts) {
          const key = normalizeKey(draft.title);
          if (key === "") {
            runtime.discard();
          } else if (!admitted.has(key) && admitted.size >= settings.painPointsMax) {
            runtime.discard();
          } else {
            admitted.add(key);
            accepted.push({ key, draft });
          }
        }

        for (const [position, { key, draft }] of accepted.entries()) {
          knownKeys.add(key);
          const doneKey = `${batchIndex}:${key}`.slice(0, 300);
          if (isDone(checkpoint, doneKey)) continue;
          const lastOfBatch = position === accepted.length - 1;
          const next = advanceCheckpoint(checkpoint, context.attempt, {
            used: runtime.used(),
            doneKeys: [doneKey],
            cursor: { batchIndex: lastOfBatch ? batchIndex + 1 : batchIndex },
          });
          await deps.findings.persistPainPointUnit(sessionId, toUnit(draft), next);
          checkpoint = next;
        }
      }

      // --- 4. Limitations and completion ---
      const distinctTypes = new Set<SourceType>(sources.map((source) => source.sourceType));
      if (distinctTypes.size < 2) runtime.limitations.add("single_source_type");
      if (knownKeys.size === 0) runtime.limitations.add("insufficient_evidence");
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

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Picks the query text from the Audience_Profile plan, else falls back to the configuration. */
function makeTopicFor(
  profile: AudienceUnit | null,
  context: StageContext,
): (entry: ResolvedPlanEntry) => string {
  const planned = (profile?.queryPlan ?? []).filter((entry) => entry.stage === STAGE);
  const used = new Set<number>();
  const { audience, industry } = context.configuration;
  const fallback = [audience, industry].filter((part) => part !== undefined && part !== "");
  return (entry) => {
    const pick = (matches: (candidate: (typeof planned)[number]) => boolean): number =>
      planned.findIndex((candidate, index) => !used.has(index) && matches(candidate));
    let index = pick(
      (candidate) =>
        candidate.sourceType === entry.sourceType && candidate.language === entry.language,
    );
    if (index < 0) index = pick((candidate) => candidate.sourceType === entry.sourceType);
    const chosen = index >= 0 ? planned[index] : undefined;
    if (chosen !== undefined) {
      used.add(index);
      return chosen.text.slice(0, TOPIC_MAX_CHARS);
    }
    return fallback.join(" ").slice(0, TOPIC_MAX_CHARS);
  };
}

function indexResults(
  results: readonly SearchResult[],
  snippets: Map<string, string[]>,
  relevance: Map<string, number>,
  fromThisRun: Set<string>,
): void {
  for (const result of results) {
    const canonical = canonicalizeUrl(result.url);
    if (!canonical.ok) continue;
    fromThisRun.add(canonical.url);
    const list = snippets.get(canonical.url) ?? [];
    if (result.snippet !== "") list.push(result.snippet);
    snippets.set(canonical.url, list);
    const score = result.relevanceScore;
    if (score !== undefined) {
      relevance.set(canonical.url, Math.max(relevance.get(canonical.url) ?? score, score));
    }
  }
}

// ---------------------------------------------------------------------------
// Batching (Requirement 12.3)

/**
 * Groups sources into requests that each stay within `LLM_MAX_INPUT_CHARS`, counting the
 * System_Instruction and the configuration parts. Sources with extracted content come
 * first, then snippet-only sources, and the two groups never share a request, so a later
 * attempt (which no longer holds the snippets) keeps the earlier batch indexes valid.
 * Source titles are left out for the same reason: they are not persisted.
 */
function buildBatches(
  sources: readonly PoolSource[],
  handleMap: HandleMap<PoolSource>,
  snippets: ReadonlyMap<string, readonly string[]>,
  context: StageContext,
  settings: AgentSettings,
): Batch[] {
  const { audience, region, languages, industry } = context.configuration;
  const header = [
    `[CONFIG audience] ${audience}`,
    `[CONFIG region] ${region}`,
    `[CONFIG languages] ${languages.join(", ")}`,
    ...(industry === undefined ? [] : [`[CONFIG industry] ${industry}`]),
  ];
  const budget =
    settings.llmMaxInputChars -
    DISCOVERY_SYSTEM_INSTRUCTION.length -
    header.reduce((sum, part) => sum + part.length, 0);
  if (budget <= 0) return [];

  const entries = handleMap.handles
    .flatMap((handle, index) => {
      const source = handleMap.sources.get(handle);
      if (source === undefined) return [];
      const extracted = source.extractedContent !== null && source.extractedContent !== "";
      // One line per part: retrieved text must never open a line of its own after its label.
      // Excerpts are verified on whitespace-normalized text, so this loses nothing.
      const text = (
        extracted
          ? (source.extractedContent as string)
          : (snippets.get(source.canonicalUrl) ?? []).join(" ")
      )
        .replace(/\s+/g, " ")
        .trim();
      return text.trim() === ""
        ? []
        : [{ handle, text, extracted, priority: typePriority(source), index }];
    })
    // First-hand sources first, so a short analysis allotment is spent on them.
    .sort((a, b) => a.priority - b.priority || a.index - b.index);

  const batches: Batch[] = [];
  for (const [group, perBatch] of [
    [entries.filter((e) => e.extracted), SOURCES_PER_BATCH],
    [entries.filter((e) => !e.extracted), SNIPPET_SOURCES_PER_BATCH],
  ] as const) {
    const maxSources = Math.min(perBatch, MAX_PARTS_PER_REQUEST - header.length);
    let handles = new Set<string>();
    let parts: string[] = [];
    let chars = 0;
    const close = () => {
      if (parts.length > 0) batches.push({ handles, parts: [...header, ...parts] });
      handles = new Set<string>();
      parts = [];
      chars = 0;
    };
    for (const entry of group) {
      const label = `[${entry.handle} text] `;
      const room = budget - label.length;
      if (room <= 0) continue;
      const part = label + entry.text.slice(0, room);
      if (parts.length >= maxSources || chars + part.length > budget) close();
      handles.add(entry.handle);
      parts.push(part);
      chars += part.length;
    }
    close();
  }
  return batches;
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

/** Verifies every item, discards what fails, and merges Pain_Points by `dedupe_key`. */
function reviewOutput(output: DiscoveryOutput, ctx: ReviewContext): Draft[] {
  const merged = new Map<string, Draft>();
  for (const item of output.painPoints) {
    const draft = reviewPainPoint(item, ctx);
    if (draft === null) continue;
    const key = normalizeKey(draft.title);
    if (key === "") {
      ctx.runtime.discard(1, "empty_title");
      continue;
    }
    const existing = merged.get(key);
    if (existing === undefined) merged.set(key, draft);
    else mergeDraft(existing, draft);
  }
  return [...merged.values()];
}

function reviewPainPoint(
  item: DiscoveryOutput["painPoints"][number],
  ctx: ReviewContext,
): Draft | null {
  const draft: Draft = {
    title: item.title,
    description: item.description,
    affectedAudience: item.affectedAudience,
    category: item.category,
    consequences: [],
    currentSolutions: [],
    evidence: [],
    evidenceIndex: new Map(),
    claims: [],
    claimKeys: new Set(),
  };

  // Evidence: unknown handle or unverifiable Excerpt discards the item (10.1, 10.3 to 10.5).
  const kept = new Map<number, number>();
  item.evidence.forEach((evidence, originalIndex) => {
    const source = ctx.allowedHandles.has(evidence.handle)
      ? resolveHandle(ctx.handleMap, evidence.handle)
      : undefined;
    if (source === undefined) {
      ctx.runtime.discard(1, "unknown_handle");
      return;
    }
    const verdict = locateExcerpt({
      excerpt: evidence.excerpt,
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
    const index = addEvidence(draft, {
      sourceId: source.id,
      excerpt: verdict.span,
      excerptOrigin: verdict.origin,
      evidenceClass: evidence.class,
    });
    if (index < 0) ctx.runtime.discard(1, "duplicate_or_full");
    else kept.set(originalIndex, index);
  });
  // 12.6: a Pain_Point without a verified Evidence_Record is discarded.
  if (draft.evidence.length === 0) {
    ctx.runtime.discard(1, "no_verified_evidence");
    return null;
  }

  // Claims (10.6, 12.7, 12.8).
  for (const claim of item.claims) {
    const refs = [
      ...new Set(
        claim.evidenceRefs.flatMap((ref) => {
          const index = kept.get(ref);
          return index === undefined ? [] : [index];
        }),
      ),
    ];
    const cited = refs.map((ref) => (draft.evidence[ref] as EvidenceInput).excerpt);
    const key = normalizeKey(claim.statement);
    const claimKind = claim.type === "fact" || claim.type === "interpretation" ? claim.type : null;
    const supported =
      claimKind !== null &&
      refs.length > 0 &&
      key !== "" &&
      !draft.claimKeys.has(key) &&
      (claim.type !== "fact" || verifyFactNumbers(claim.statement, cited));
    if (!supported || claimKind === null || draft.claims.length >= UNIT_LIST_MAX) {
      ctx.runtime.discard(1, "claim_unsupported");
      continue;
    }
    // A pattern is never a direct statement, so a `fact` that asserts one becomes an interpretation.
    const claimType = claim.assertsPattern ? "interpretation" : claimKind;
    draft.claimKeys.add(key);
    draft.claims.push({
      statement: claim.statement,
      claimType,
      minIndependentSources: claim.assertsPattern ? 2 : 1,
      evidence: refs,
    });
  }

  // 12.9: keep only consequences and workarounds the verified Excerpts support.
  const stems = excerptStems(draft.evidence.map((evidence) => evidence.excerpt));
  for (const [target, values] of [
    [draft.consequences, item.consequences],
    [draft.currentSolutions, item.currentSolutions],
  ] as const) {
    for (const value of values) {
      if (supportedByExcerpts(value, stems)) target.push(value);
      else ctx.runtime.discard(1, "unsupported_detail");
    }
  }
  return draft;
}

/** Index of the evidence in the draft, adding it when new. -1 when the unit list is full. */
function addEvidence(draft: Draft, evidence: EvidenceInput): number {
  const key = `${evidence.sourceId}|${normalizeWhitespace(evidence.excerpt)}`;
  const existing = draft.evidenceIndex.get(key);
  if (existing !== undefined) return existing;
  if (draft.evidence.length >= UNIT_LIST_MAX) return -1;
  draft.evidence.push(evidence);
  draft.evidenceIndex.set(key, draft.evidence.length - 1);
  return draft.evidence.length - 1;
}

function mergeDraft(into: Draft, from: Draft): void {
  const remap = from.evidence.map((evidence) => addEvidence(into, evidence));
  for (const claim of from.claims) {
    const key = normalizeKey(claim.statement);
    const refs = [...new Set(claim.evidence.map((ref) => remap[ref] ?? -1).filter((r) => r >= 0))];
    if (refs.length === 0 || into.claimKeys.has(key) || into.claims.length >= UNIT_LIST_MAX)
      continue;
    into.claimKeys.add(key);
    into.claims.push({ ...claim, evidence: refs });
  }
  for (const [target, values] of [
    [into.consequences, from.consequences],
    [into.currentSolutions, from.currentSolutions],
  ] as const) {
    const present = new Set(target.map(normalizeKey));
    for (const value of values) {
      if (target.length < LIST_MAX && !present.has(normalizeKey(value))) target.push(value);
    }
  }
}

function toUnit(draft: Draft): PainPointUnit {
  return {
    title: draft.title,
    description: draft.description,
    affectedAudience: draft.affectedAudience,
    category: draft.category,
    consequences: draft.consequences,
    currentSolutions: draft.currentSolutions,
    evidence: draft.evidence,
    claims: draft.claims,
  };
}

// Lexical support check: at least half of the content words (4 or more letters) of the
// statement must appear, by 5-character stem, in the verified Excerpts of the Pain_Point.
// It is deliberately conservative; an unsupported consequence is dropped, never invented.
const WORD = /[\p{L}\p{N}]{4,}/gu;
const stemOf = (word: string): string => word.slice(0, 5);

function words(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().match(WORD) ?? [];
}

function excerptStems(excerpts: readonly string[]): ReadonlySet<string> {
  return new Set(excerpts.flatMap((excerpt) => words(excerpt).map(stemOf)));
}

function supportedByExcerpts(text: string, stems: ReadonlySet<string>): boolean {
  const tokens = words(text);
  if (tokens.length === 0) return false;
  const hits = tokens.filter((token) => stems.has(stemOf(token))).length;
  return hits * 2 >= tokens.length;
}
