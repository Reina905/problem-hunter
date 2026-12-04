import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { AudienceUnit, FindingsStore } from "../../ports/findings-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type { SearchResult } from "../../ports/search-provider.ts";
import type { StageContext, StageHandler, StageOutcome } from "../../ports/stage-handler.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { canonicalizeUrl } from "../../../domain/url-canonicalizer.ts";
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
import { degradeAnalysis } from "../shared/degrade.ts";
import { executePlan, type ResolvedPlanEntry } from "../shared/search-plan.ts";
import { buildHandleMap } from "../shared/source-handles.ts";
import {
  AUDIENCE_SYSTEM_INSTRUCTION,
  PAIN_HUNTER_AGENT_TYPE,
  PAIN_HUNTER_OUTPUT_SCHEMA_VERSION,
  PAIN_HUNTER_PROMPT_VERSIONS,
} from "./prompts.ts";
import { AudienceOutputSchema, type AudienceOutput } from "./schemas.ts";

const STAGE = "audience_research" as const;
const DONE_KEY = "audience";
const QUERY_MAX_CHARS = 400;
const QUERY_PLAN_MAX = 40;
const CONFIG_PART_MAX_CHARS = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;

/** Ports the handler uses. Deliberately no provider, credential, or database client. */
export interface AudienceResearchPorts {
  readonly checkpoints: CheckpointStore;
  readonly findings: FindingsStore;
  readonly runs: AgentRunRecorder;
  readonly clock: Clock;
}

/** One line per part: retrieved text never carries a line break that could forge a label. */
function flatten(text: string, maxChars: number): string {
  return text.replace(/\s+/g, " ").trim().slice(0, maxChars);
}

/**
 * Untrusted_Content parts (design: `[CONFIG region] ...`, `[S01 title] ...`). The
 * System_Instruction is a constant and never receives any of this text.
 */
function buildParts(
  context: StageContext,
  results: readonly SearchResult[],
  maxChars: number,
): string[] {
  const { audience, region, languages } = context.configuration;
  const industry = (context.configuration as { readonly industry?: string }).industry;
  const parts = [
    `[CONFIG audience] ${flatten(audience, CONFIG_PART_MAX_CHARS)}`,
    `[CONFIG region] ${flatten(region, CONFIG_PART_MAX_CHARS)}`,
    `[CONFIG languages] ${languages.join(", ")}`,
  ];
  if (typeof industry === "string" && industry.trim() !== "") {
    parts.push(`[CONFIG industry] ${flatten(industry, CONFIG_PART_MAX_CHARS)}`);
  }
  const items: { canonicalUrl: string; result: SearchResult }[] = [];
  for (const result of results) {
    const canonical = canonicalizeUrl(result.url);
    if (canonical.ok) items.push({ canonicalUrl: canonical.url, result });
  }
  const handles = buildHandleMap(items);
  let total = parts.reduce((sum, part) => sum + part.length, 0);
  for (const handle of handles.handles) {
    const result = handles.sources.get(handle)?.result;
    if (result === undefined) continue;
    const pair = [
      `[${handle} title] ${flatten(result.title, 300)}`,
      `[${handle} snippet] ${flatten(result.snippet, 2000)}`,
    ];
    const size = pair.reduce((sum, part) => sum + part.length, 0);
    if (total + size > maxChars) break;
    parts.push(...pair);
    total += size;
  }
  return parts;
}

/**
 * Requirement 11.4: keeps a query only when it has 1 to 400 characters after trimming,
 * one research language, and no control character. The source type is already limited to the
 * searchable set by the Output_Schema. Dropped queries are counted by the caller.
 */
function validateQueryPlan(
  plan: AudienceOutput["queryPlan"],
  languages: readonly string[],
): { readonly kept: AudienceUnit["queryPlan"]; readonly dropped: number } {
  const byLowercase = new Map(languages.map((language) => [language.toLowerCase(), language]));
  const seen = new Set<string>();
  const kept: AudienceUnit["queryPlan"][number][] = [];
  let dropped = 0;
  for (const entry of plan) {
    const text = entry.text.trim();
    const language = byLowercase.get(entry.language.trim().toLowerCase());
    const key = `${entry.stage}|${language}|${entry.sourceType}|${text.toLowerCase()}`;
    const valid =
      text.length >= 1 &&
      text.length <= QUERY_MAX_CHARS &&
      !CONTROL_CHARACTER.test(text) &&
      language !== undefined &&
      !seen.has(key);
    if (!valid || kept.length >= QUERY_PLAN_MAX) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    kept.push({ stage: entry.stage, language, text, sourceType: entry.sourceType });
  }
  return { kept, dropped };
}

/** The profile built from the Research_Configuration alone (Requirement 11.7). */
function profileFromConfiguration(context: StageContext): AudienceUnit {
  const { audience, region, languages } = context.configuration;
  return {
    summary: flatten(
      `Audience: ${audience}. Region: ${region}. Research languages: ${languages.join(", ")}. ` +
        "Built from the research configuration only, without evidence.",
      2000,
    ),
    segments: [flatten(audience, 300)],
    communities: [],
    vocabulary: [],
    queryPlan: [],
    marketPhrases: [],
    builtWithoutEvidence: true,
  };
}

function profileFromAnalysis(
  output: AudienceOutput,
  context: StageContext,
  runtime: AgentRuntime,
): AudienceUnit {
  const { languages } = context.configuration;
  const { kept, dropped } = validateQueryPlan(output.queryPlan, languages);
  const allowed = new Set(languages.map((language) => language.toLowerCase()));
  const marketPhrases = output.marketPhrases.filter((entry) =>
    allowed.has(entry.language.trim().toLowerCase()),
  );
  runtime.discard(dropped + (output.marketPhrases.length - marketPhrases.length));
  if (output.insufficientEvidence) runtime.limitations.add("insufficient_evidence");
  return {
    summary: output.summary,
    segments: [...output.segments],
    communities: [...output.communities],
    vocabulary: [...output.vocabulary],
    queryPlan: kept,
    marketPhrases: marketPhrases.map((entry) => ({ ...entry })),
    builtWithoutEvidence: output.insufficientEvidence,
  };
}

/** Research languages go into the query text with the audience (Requirement 11.1); the region is appended by the plan runner. */
/**
 * Search angle words per research language, so a query is written in that language instead of
 * carrying the language code as a word. Unlisted languages fall back to English.
 */
const ANGLE_WORDS: Readonly<Record<string, { readonly community: string; readonly web: string }>> =
  {
    en: { community: "problems frustrations", web: "challenges" },
    es: { community: "problemas frustraciones", web: "desafíos" },
    pt: { community: "problemas frustrações", web: "desafios" },
    fr: { community: "problèmes frustrations", web: "défis" },
    de: { community: "Probleme Frustrationen", web: "Herausforderungen" },
    it: { community: "problemi frustrazioni", web: "sfide" },
  };

function topicFor(context: StageContext, entry: ResolvedPlanEntry): string {
  const audience = flatten(context.configuration.audience, 200);
  const words = ANGLE_WORDS[entry.language.toLowerCase().slice(0, 2)] ?? ANGLE_WORDS.en;
  const angle = entry.sourceType === "community" ? words?.community : words?.web;
  return `${audience} ${angle ?? ""}`.trim();
}

/** Pain Hunter, stage `audience_research` (Requirements 11.1 to 11.7). */
export function makeAudienceResearchHandler(
  ports: AudienceResearchPorts,
  settings: AgentSettings,
): StageHandler {
  return {
    stage: STAGE,
    agentType: PAIN_HUNTER_AGENT_TYPE,
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId, attempt } = context;
      const stored = await loadCheckpoint(ports.checkpoints, sessionId, STAGE);
      if (isDone(stored, DONE_KEY)) {
        // The profile is persisted: a repeated execution adds no row and calls no provider.
        await ports.checkpoints.markComplete(sessionId, STAGE);
        return "completed";
      }
      const base = stored ?? initialCheckpoint(STAGE);
      const runtime = createAgentRuntime({
        settings,
        clock: ports.clock,
        abortSignal: context.abortSignal,
        attempt,
        allotment: computeAllotments(context.scopeLimits)[STAGE],
        checkpoint: stored,
      });

      const executed = await executePlan(context.services, runtime, {
        stage: STAGE,
        region: context.configuration.region,
        languages: context.configuration.languages,
        topicFor: (entry) => topicFor(context, entry),
      });
      if (executed.stoppedBy !== null) {
        const remaining = runtime.onWorkRemaining();
        if (remaining.outcome === "continue") return "continue";
      }

      let unit: AudienceUnit;
      if (executed.results.length === 0) {
        runtime.limitations.add("no_sources_found");
        unit = profileFromConfiguration(context);
      } else {
        const decision = runtime.begin("analysis", "analyses");
        if (!decision.ok && decision.reason === "deadline") {
          const remaining = runtime.onWorkRemaining();
          if (remaining.outcome === "continue") return "continue";
        }
        if (!decision.ok) {
          unit = profileFromConfiguration(context);
        } else {
          let response;
          try {
            response = await context.services.analyze(
              {
                systemInstruction: AUDIENCE_SYSTEM_INSTRUCTION,
                untrustedContent: buildParts(context, executed.results, settings.llmMaxInputChars),
                outputSchema: AudienceOutputSchema,
              },
              {
                agentType: PAIN_HUNTER_AGENT_TYPE,
                promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.audience,
                outputSchemaVersion: String(PAIN_HUNTER_OUTPUT_SCHEMA_VERSION),
              },
            );
          } catch (error) {
            // The profile only guides the searches that follow. When the model's answer cannot
            // be used (malformed, budget refused, or unavailable on the last attempt), the
            // research goes on with a profile built from the configuration alone.
            if (degradeAnalysis(error, runtime) === null) throw error;
            response = undefined;
          }
          if (response === undefined) {
            unit = profileFromConfiguration(context);
          } else {
            await ports.runs.recordRun(sessionId, STAGE, {
              model: response.model,
              promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.audience,
            });
            unit = profileFromAnalysis(response.value, context, runtime);
          }
        }
      }

      logDiscards(STAGE, runtime);

      const limitations = runtime.limitationRecords();
      if (limitations.length > 0) {
        await ports.findings.recordLimitations(sessionId, STAGE, limitations);
      }
      const checkpoint = advanceCheckpoint(base, attempt, {
        used: runtime.used(),
        doneKeys: [DONE_KEY],
      });
      await ports.findings.persistAudienceProfile(sessionId, unit, checkpoint);
      await ports.checkpoints.markComplete(sessionId, STAGE);
      return "completed";
    },
  };
}
