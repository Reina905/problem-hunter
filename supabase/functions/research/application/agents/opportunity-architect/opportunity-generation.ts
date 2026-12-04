import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type {
  FindingsSnapshot,
  FindingsStore,
  OpportunityUnit,
  SnapshotClaim,
  SnapshotPainPoint,
} from "../../ports/findings-store.ts";
import type { StageContext, StageHandler, StageOutcome } from "../../ports/stage-handler.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import { validatePersona } from "../../../domain/evidence/persona.ts";
import { normalizeKey } from "../../../domain/evidence/text-normalize.ts";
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
import {
  OPPORTUNITY_GENERATION_DESCRIPTOR,
  OPPORTUNITY_GENERATION_PROMPT_VERSION,
  OPPORTUNITY_GENERATION_SYSTEM_INSTRUCTION,
} from "./prompts.ts";
import { OpportunityGenerationOutputSchema, type OpportunityItem } from "./schemas.ts";
import { OpportunityUnitSchema } from "../../ports/findings-store.ts";
import { degradeAnalysis } from "../shared/degrade.ts";

const STAGE = "opportunity_generation" as const;
const PAIN_POINT_HANDLE = "P01";
/** `LLMRequestFieldsSchema` allows 50 parts. */
const MAX_PARTS = 50;
const SHORT_DESCRIPTION_MAX = 300;
const LIST_ITEM_MAX = 300;
/**
 * Added by the handler, not the model, so the reader always sees that an idea with no market gap
 * and no competitor behind it is a hypothesis built from the problem alone.
 */
export const LOW_EVIDENCE_NOTE =
  "Low evidence: no market gap or competitor was found for this problem. Treat this idea as a hypothesis to test.";

type GenerationCheckpoint = Extract<StageCheckpoint, { stage: typeof STAGE }>;

/** Ports the handler reads and writes. It touches no search, extraction, or economic data Port. */
export interface OpportunityGenerationPorts {
  readonly findings: Pick<
    FindingsStore,
    "loadFindings" | "persistOpportunityUnit" | "recordLimitations"
  >;
  readonly checkpoints: CheckpointStore;
  readonly recorder: AgentRunRecorder;
  readonly clock: Clock;
}

interface HandleTables {
  readonly claims: ReadonlyMap<string, string>;
  readonly competitors: ReadonlyMap<string, string>;
  readonly gaps: ReadonlyMap<string, string>;
}

const handleOf = (prefix: string, index: number): string =>
  `${prefix}${String(index + 1).padStart(2, "0")}`;

/**
 * Builds the handle-labeled Untrusted_Content parts for one Pain_Point and the tables that map
 * each handle back to a persisted row. Handles are per request. Rows that do not fit the part
 * or character budget get no handle, so the model cannot cite them.
 */
function buildRequestParts(
  snapshot: FindingsSnapshot,
  painPoint: SnapshotPainPoint,
  opportunitiesMax: number,
  maxChars: number,
): { readonly parts: readonly string[]; readonly tables: HandleTables } {
  const parts: string[] = [];
  let chars = 0;
  const add = (part: string): boolean => {
    if (parts.length >= MAX_PARTS || chars + part.length > maxChars) return false;
    parts.push(part);
    chars += part.length;
    return true;
  };

  add(`[CONFIG opportunitiesMax] ${opportunitiesMax}`);
  add(`[${PAIN_POINT_HANDLE} pain_point] ${painPoint.title}\n${painPoint.description}`);

  const gaps = snapshot.marketGaps.filter((gap) => gap.painPointId === painPoint.painPointId);
  const competitors = snapshot.competitors.filter((competitor) =>
    competitor.painPointLinks.some((link) => link.painPointId === painPoint.painPointId),
  );

  const gapIds = new Map<string, string>();
  gaps.forEach((gap, index) => {
    const handle = handleOf("G", index);
    if (add(`[${handle} market_gap] ${gap.title}\n${gap.description}`)) {
      gapIds.set(handle, gap.marketGapId);
    }
  });
  const competitorIds = new Map<string, string>();
  competitors.forEach((competitor, index) => {
    const handle = handleOf("C", index);
    const coverage =
      competitor.painPointLinks.find((link) => link.painPointId === painPoint.painPointId)
        ?.coverage ?? "none";
    const limitations = competitor.limitations.join("; ") || "none documented";
    const pricing = competitor.pricingStatus;
    if (
      add(
        `[${handle} competitor] ${competitor.name}\ncoverage: ${coverage}\npricing: ${pricing}\nlimitations: ${limitations}`,
      )
    ) {
      competitorIds.set(handle, competitor.competitorId);
    }
  });

  const claims = new Map<string, SnapshotClaim>();
  for (const claim of [
    ...painPoint.claims,
    ...gaps.flatMap((gap) => gap.claims),
    ...competitors.flatMap((competitor) => competitor.claims),
  ]) {
    if (!claims.has(claim.claimId)) claims.set(claim.claimId, claim);
  }
  const claimIds = new Map<string, string>();
  [...claims.values()].forEach((claim, index) => {
    const handle = handleOf("L", index);
    if (add(`[${handle} claim ${claim.claimType} ${claim.auditStatus}] ${claim.statement}`)) {
      claimIds.set(handle, claim.claimId);
    }
  });

  return { parts, tables: { claims: claimIds, competitors: competitorIds, gaps: gapIds } };
}

/**
 * Resolves the `reliesOn` handles to persisted row ids. A handle that was not supplied in the
 * request is dropped and counted, so only real rows are ever linked. The opportunity itself is
 * kept: its pain point is validated, and losing the idea over a stray citation leaves the
 * problem with no solution.
 */
function resolveReliesOn(item: OpportunityItem, tables: HandleTables) {
  let unknown = 0;
  const resolve = (handles: readonly string[], table: ReadonlyMap<string, string>) => {
    const ids: string[] = [];
    for (const handle of handles) {
      const id = table.get(handle);
      if (id === undefined) {
        unknown += 1;
        continue;
      }
      ids.push(id);
    }
    return [...new Set(ids)];
  };
  const claimIds = resolve(item.reliesOn.claims, tables.claims);
  const competitorIds = resolve(item.reliesOn.competitors, tables.competitors);
  const marketGapIds = resolve(item.reliesOn.gaps, tables.gaps);
  return { claimIds, competitorIds, marketGapIds, unknown };
}
const clip = (text: string, max: number): string => text.slice(0, max);

export function makeOpportunityGenerationHandler(
  ports: OpportunityGenerationPorts,
  settings: AgentSettings,
): StageHandler {
  async function finish(
    context: StageContext,
    runtime: AgentRuntime,
    outcome: StageOutcome,
  ): Promise<StageOutcome> {
    logDiscards(STAGE, runtime);
    const records = runtime.limitationRecords();
    if (records.length > 0) {
      await ports.findings.recordLimitations(context.sessionId, STAGE, records);
    }
    if (outcome === "completed") await ports.checkpoints.markComplete(context.sessionId, STAGE);
    return outcome;
  }

  return {
    stage: STAGE,
    agentType: "opportunity_architect",
    async execute(context: StageContext): Promise<StageOutcome> {
      const { sessionId } = context;
      const stored = await loadCheckpoint(ports.checkpoints, sessionId, STAGE);
      let checkpoint = (stored ?? initialCheckpoint(STAGE)) as GenerationCheckpoint;
      const runtime = createAgentRuntime({
        settings,
        clock: ports.clock,
        abortSignal: context.abortSignal,
        attempt: context.attempt,
        allotment: computeAllotments(context.scopeLimits)[STAGE],
        checkpoint: stored,
      });

      // Reads only persisted findings. No search and no extraction in this stage.
      const snapshot = await ports.findings.loadFindings(sessionId);
      const validated = snapshot.painPoints
        // Only a problem with at least two independent sources is a finding.
        .filter((painPoint) => painPoint.validationStatus === "validated")
        .sort((a, b) =>
          a.painPointId < b.painPointId ? -1 : a.painPointId > b.painPointId ? 1 : 0,
        );

      if (validated.length === 0) {
        runtime.limitations.add("no_validated_pain_points");
        return finish(context, runtime, "completed");
      }

      for (const [index, painPoint] of validated.entries()) {
        const doneKey = `pp:${painPoint.painPointId}`;
        if (isDone(checkpoint, doneKey)) continue;

        const decision = runtime.begin("analysis", "analyses");
        if (!decision.ok) {
          if (decision.reason === "allotment_exhausted") {
            // Nothing more can run in this stage, so waiting for another attempt would not help.
            runtime.limitations.add("stage_truncated");
            return finish(context, runtime, "completed");
          }
          const { outcome } = runtime.onWorkRemaining();
          return finish(context, runtime, outcome);
        }

        const { parts, tables } = buildRequestParts(
          snapshot,
          painPoint,
          settings.opportunitiesPerPainPointMax,
          settings.llmMaxInputChars,
        );
        let response;
        try {
          response = await context.services.analyze(
            {
              systemInstruction: OPPORTUNITY_GENERATION_SYSTEM_INSTRUCTION,
              untrustedContent: [...parts],
              outputSchema: OpportunityGenerationOutputSchema,
            },
            {
              ...OPPORTUNITY_GENERATION_DESCRIPTOR,
              outputSchemaVersion: String(OPPORTUNITY_GENERATION_DESCRIPTOR.outputSchemaVersion),
            },
          );
        } catch (error) {
          // This Pain_Point loses its opportunities, not the whole research. The remaining
          // Pain_Points still run unless the cause (a refused budget, an unavailable
          // provider) would stop them too.
          const next = degradeAnalysis(error, runtime);
          if (next === null) throw error;
          if (next === "stop") return finish(context, runtime, "completed");
          checkpoint = advanceCheckpoint(checkpoint, context.attempt, {
            used: runtime.used(),
            doneKeys: [doneKey],
            cursor: { painPointIndex: index + 1 },
          });
          await ports.checkpoints.save(sessionId, checkpoint);
          continue;
        }
        await ports.recorder.recordRun(sessionId, STAGE, {
          model: response.model,
          promptVersion: OPPORTUNITY_GENERATION_PROMPT_VERSION,
        });

        const units = toUnits(response.value.opportunities, painPoint, tables, runtime, settings);
        if (response.value.insufficientEvidence) {
          runtime.limitations.add("insufficient_evidence");
        }

        if (units.length === 0) {
          // Every item was discarded: no unit carries the checkpoint, so save it directly.
          checkpoint = advanceCheckpoint(checkpoint, context.attempt, {
            used: runtime.used(),
            doneKeys: [doneKey],
            cursor: { painPointIndex: index + 1 },
          });
          await ports.checkpoints.save(sessionId, checkpoint);
        }
        for (const [position, unit] of units.entries()) {
          const last = position === units.length - 1;
          checkpoint = advanceCheckpoint(checkpoint, context.attempt, {
            used: runtime.used(),
            ...(last ? { doneKeys: [doneKey], cursor: { painPointIndex: index + 1 } } : {}),
          });
          await ports.findings.persistOpportunityUnit(sessionId, unit, checkpoint);
        }
      }
      return finish(context, runtime, "completed");
    },
  };
}

/** Applies the reference checks to the model items. Items that fail them are discarded and counted. */
function toUnits(
  items: readonly OpportunityItem[],
  painPoint: SnapshotPainPoint,
  tables: HandleTables,
  runtime: AgentRuntime,
  settings: AgentSettings,
): OpportunityUnit[] {
  const units: OpportunityUnit[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = normalizeKey(item.name);
    if (item.painPoint !== PAIN_POINT_HANDLE) {
      runtime.discard(1, "unknown_handle");
      continue;
    }
    if (seen.has(key)) {
      runtime.discard(1, "duplicate_or_full");
      continue;
    }
    const relied = resolveReliesOn(item, tables);
    if (relied.unknown > 0) runtime.discard(relied.unknown, "unknown_handle");
    if (units.length >= settings.opportunitiesPerPainPointMax) {
      runtime.discard();
      continue;
    }

    const persona = validatePersona(item.persona);
    if (!persona.ok) runtime.limitations.add("persona_rejected");

    const parsed = OpportunityUnitSchema.safeParse({
      painPointId: painPoint.painPointId,
      name: item.name,
      shortDescription: clip(item.description, SHORT_DESCRIPTION_MAX),
      description: item.description,
      targetCustomers: item.targetCustomers,
      proposedSolution: item.proposedSolution,
      valueProposition: item.valueProposition,
      mainFeatures: item.mainFeatures.map((text) => clip(text, LIST_ITEM_MAX)),
      differentiation: item.differentiation,
      businessModel: item.businessModel,
      monetizationStrategy: item.monetizationStrategy,
      pricingHypotheses: item.pricingHypotheses,
      goToMarketStrategy: item.goToMarketStrategy,
      initialReleaseScope: item.initialReleaseScope,
      preliminaryFeasibility: item.preliminaryFeasibility,
      risksAndAssumptions: [
        ...(relied.marketGapIds.length === 0 && relied.competitorIds.length === 0
          ? [LOW_EVIDENCE_NOTE]
          : []),
        ...item.risksAndAssumptions.map((text) => clip(text, LIST_ITEM_MAX)),
      ],
      successMetrics: item.successMetrics.map((text) => clip(text, LIST_ITEM_MAX)),
      persona: persona.ok ? persona.persona : null,
      marketGapIds: relied.marketGapIds,
      competitorIds: relied.competitorIds,
      claimIds: relied.claimIds,
      // Hypotheses and estimates only; the type comes from the model's own label, never `fact`.
      hypotheses: item.hypotheses.map((hypothesis) => ({
        statement: hypothesis.statement,
        claimType: hypothesis.type,
      })),
    });
    if (!parsed.success) {
      runtime.discard();
      continue;
    }
    seen.add(key);
    units.push(parsed.data);
  }
  return units;
}
