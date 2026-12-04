import { SCORE_DIMENSIONS } from "@problem-hunter/contracts";
import type { Coverage, ObservedFrequency, ScoreDimension } from "@problem-hunter/contracts";
import type { AgentRunRecorder } from "../../ports/agent-run-recorder.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { Clock } from "../../ports/clock.ts";
import type {
  FindingsSnapshot,
  FindingsStore,
  ScoresUnit,
  SnapshotOpportunity,
} from "../../ports/findings-store.ts";
import { ScoresUnitSchema } from "../../ports/findings-store.ts";
import type { StageContext, StageHandler, StageOutcome } from "../../ports/stage-handler.ts";
import { computeAllotments } from "../../../domain/evidence/stage-allotment.ts";
import {
  commercialScoresAllowed,
  competitionScore,
  frequencyScore,
} from "../../../domain/evidence/scores.ts";
import { isMalformedModelOutput, ProviderError } from "../../provider-error.ts";
import type { AgentSettings } from "../agent-settings.ts";
import {
  advanceCheckpoint,
  createAgentRuntime,
  initialCheckpoint,
  isDone,
  loadCheckpoint,
  type AgentRuntime,
} from "../shared/agent-runtime.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import {
  OPPORTUNITY_EVALUATION_DESCRIPTOR,
  OPPORTUNITY_EVALUATION_PROMPT_VERSION,
  OPPORTUNITY_EVALUATION_SYSTEM_INSTRUCTION,
} from "./prompts.ts";
import {
  MAX_EVALUATED_OPPORTUNITIES_PER_OUTPUT,
  MAX_RELIES_ON_PER_KIND,
  OpportunityEvaluationOutputSchema,
  type OpportunityEvaluationItem,
} from "./schemas.ts";

const STAGE = "opportunity_evaluation" as const;
/** `LLMRequestFieldsSchema` allows 50 parts; each Opportunity is one part. */
const MAX_PARTS = 50;
const BATCH_MAX = Math.min(MAX_PARTS - 1, MAX_EVALUATED_OPPORTUNITIES_PER_OUTPUT);

type EvaluationCheckpoint = Extract<StageCheckpoint, { stage: typeof STAGE }>;

/** Ports the handler reads and writes. It touches no search, extraction, or economic data Port. */
export interface OpportunityEvaluationPorts {
  readonly findings: Pick<
    FindingsStore,
    "loadFindings" | "persistScoresUnit" | "recordLimitations"
  >;
  readonly checkpoints: CheckpointStore;
  readonly recorder: AgentRunRecorder;
  readonly clock: Clock;
}

/**
 * Smallest Independent_Source_Count that yields each Observed_Frequency (Requirement 13.2).
 * The snapshot carries the stored Observed_Frequency but not the count, so the count is the
 * one that defines the frequency. The score is still computed by `frequencyScore`, never by the model.
 */
const COUNT_FOR_FREQUENCY: Readonly<Record<ObservedFrequency, number>> = {
  isolated: 1,
  recurring: 2,
  widespread: 4,
};

interface Batch {
  readonly opportunities: readonly SnapshotOpportunity[];
}

/** One part per Opportunity, with handle-labeled Claims (only that Opportunity's own Claims). */
function buildRequest(
  batch: Batch,
  snapshot: FindingsSnapshot,
  maxChars: number,
): {
  readonly parts: readonly string[];
  readonly opportunityByHandle: ReadonlyMap<string, SnapshotOpportunity>;
  readonly claimHandlesByOpportunity: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const parts: string[] = [];
  const opportunityByHandle = new Map<string, SnapshotOpportunity>();
  const claimHandlesByOpportunity = new Map<string, ReadonlySet<string>>();
  const claimHandleById = new Map<string, string>();
  let chars = 0;
  for (const [index, opportunity] of batch.opportunities.entries()) {
    const handle = `O${String(index + 1).padStart(2, "0")}`;
    const lines = [`[${handle} opportunity] ${opportunity.name}`];
    const own = new Set<string>();
    for (const claim of opportunity.claims.slice(0, MAX_RELIES_ON_PER_KIND)) {
      let claimHandle = claimHandleById.get(claim.claimId);
      if (claimHandle === undefined) {
        claimHandle = `L${String(claimHandleById.size + 1).padStart(2, "0")}`;
        claimHandleById.set(claim.claimId, claimHandle);
      }
      own.add(claimHandle);
      lines.push(
        `[${claimHandle} claim ${claim.claimType} ${claim.auditStatus}] ${claim.statement}`,
      );
    }
    const coverages = coveragesOf(opportunity, snapshot);
    lines.push(`[competition coverage] ${coverages.join(", ") || "no linked competitor"}`);
    const part = lines.join("\n").slice(0, Math.max(0, maxChars - chars));
    chars += part.length;
    parts.push(part);
    opportunityByHandle.set(handle, opportunity);
    claimHandlesByOpportunity.set(opportunity.opportunityId, own);
  }
  return { parts, opportunityByHandle, claimHandlesByOpportunity };
}

/** Coverage of each Competitor linked to the Opportunity, for the Opportunity's own Pain_Point. */
function coveragesOf(opportunity: SnapshotOpportunity, snapshot: FindingsSnapshot): Coverage[] {
  const linked = new Set(opportunity.competitorIds);
  return snapshot.competitors
    .filter((competitor) => linked.has(competitor.competitorId))
    .flatMap((competitor) =>
      competitor.painPointLinks
        .filter((link) => link.painPointId === opportunity.painPointId)
        .map((link) => link.coverage),
    );
}

/** Splits the Opportunities into batches bounded by part count and by input size. */
function toBatches(
  opportunities: readonly SnapshotOpportunity[],
  snapshot: FindingsSnapshot,
  maxChars: number,
): Batch[] {
  const batches: SnapshotOpportunity[][] = [];
  let current: SnapshotOpportunity[] = [];
  let chars = 0;
  for (const opportunity of opportunities) {
    const size =
      opportunity.name.length +
      opportunity.claims
        .slice(0, MAX_RELIES_ON_PER_KIND)
        .reduce((sum, c) => sum + c.statement.length + 40, 0) +
      coveragesOf(opportunity, snapshot).length * 8 +
      60;
    if (current.length > 0 && (current.length >= BATCH_MAX || chars + size > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(opportunity);
    chars += size;
  }
  if (current.length > 0) batches.push(current);
  return batches.map((items) => ({ opportunities: items }));
}

/** Builds the scores of one Opportunity. Domain rules own `frequency`, `competition`, and the commercial nulls. */
function scoresFor(
  opportunity: SnapshotOpportunity,
  snapshot: FindingsSnapshot,
  evaluation: OpportunityEvaluationItem | undefined,
  allowedClaimHandles: ReadonlySet<string>,
): ScoresUnit["opportunities"][number]["scores"] {
  const painPoint = snapshot.painPoints.find((p) => p.painPointId === opportunity.painPointId);
  const frequency = painPoint?.observedFrequency ?? null;
  const commercial = commercialScoresAllowed(opportunity.hasCommercialSupport);
  const result: { dimension: ScoreDimension; value: number | null; rationale: string | null }[] =
    [];

  for (const dimension of SCORE_DIMENSIONS) {
    if (dimension === "frequency") {
      result.push({
        dimension,
        value:
          frequency === null ? null : frequencyScore(frequency, COUNT_FOR_FREQUENCY[frequency]),
        rationale: null,
      });
      continue;
    }
    if (dimension === "competition") {
      result.push({
        dimension,
        value: competitionScore(coveragesOf(opportunity, snapshot)),
        rationale: null,
      });
      continue;
    }
    const given = evaluation?.scores.find((score) => score.dimension === dimension);
    if (given === undefined) continue;
    if ((dimension === "existing_spending" || dimension === "willingness_to_pay") && !commercial) {
      result.push({ dimension, value: null, rationale: null });
      continue;
    }
    // A rationale that cites a Claim outside this Opportunity (or an unknown handle) is dropped.
    const citesForeign = given.claims.some((handle) => !allowedClaimHandles.has(handle));
    result.push({
      dimension,
      value: given.value,
      rationale: citesForeign ? null : given.rationale,
    });
  }
  return result;
}

/** A malformed model answer never improves on retry. A transient failure is retried until the last attempt. */
function isDegradableEvaluationFailure(error: unknown, isLastAttempt: boolean): boolean {
  if (isMalformedModelOutput(error)) return true;
  if (!(error instanceof ProviderError)) return false;
  return (
    isLastAttempt &&
    (error.code === "UNAVAILABLE" ||
      error.code === "RATE_LIMITED" ||
      error.code === "TIMEOUT" ||
      error.code === "NETWORK_ERROR")
  );
}
export function makeOpportunityEvaluationHandler(
  ports: OpportunityEvaluationPorts,
  settings: AgentSettings,
): StageHandler {
  async function finish(
    context: StageContext,
    runtime: AgentRuntime,
    outcome: StageOutcome,
  ): Promise<StageOutcome> {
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
      let checkpoint = (stored ?? initialCheckpoint(STAGE)) as EvaluationCheckpoint;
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
      const ordered = [...snapshot.opportunities].sort((a, b) =>
        a.opportunityId < b.opportunityId ? -1 : a.opportunityId > b.opportunityId ? 1 : 0,
      );
      const batches = toBatches(ordered, snapshot, settings.llmMaxInputChars);

      for (const [index, batch] of batches.entries()) {
        const doneKey = `batch:${index}`;
        if (isDone(checkpoint, doneKey)) continue;

        const decision = runtime.begin("analysis", "analyses");
        if (!decision.ok) {
          if (decision.reason === "allotment_exhausted") {
            runtime.limitations.add("stage_truncated");
            return finish(context, runtime, "completed");
          }
          const { outcome } = runtime.onWorkRemaining();
          return finish(context, runtime, outcome);
        }

        const request = buildRequest(batch, snapshot, settings.llmMaxInputChars);
        const evaluations = new Map<string, OpportunityEvaluationItem>();
        try {
          const response = await context.services.analyze(
            {
              systemInstruction: OPPORTUNITY_EVALUATION_SYSTEM_INSTRUCTION,
              untrustedContent: [...request.parts],
              outputSchema: OpportunityEvaluationOutputSchema,
            },
            {
              ...OPPORTUNITY_EVALUATION_DESCRIPTOR,
              outputSchemaVersion: String(OPPORTUNITY_EVALUATION_DESCRIPTOR.outputSchemaVersion),
            },
          );
          await ports.recorder.recordRun(sessionId, STAGE, {
            model: response.model,
            promptVersion: OPPORTUNITY_EVALUATION_PROMPT_VERSION,
          });
          if (response.value.insufficientEvidence) {
            runtime.limitations.add("insufficient_evidence");
          }
          for (const item of response.value.evaluations) {
            const target = request.opportunityByHandle.get(item.opportunity);
            if (target === undefined) {
              runtime.discard();
              continue;
            }
            evaluations.set(target.opportunityId, item);
          }
        } catch (error) {
          // The model's estimates are optional. A malformed answer, or an unavailable model on the
          // last attempt, must not fail the research: the batch keeps only the scores the system
          // computes itself (frequency and competition) and the stage records that it was cut short.
          if (!isDegradableEvaluationFailure(error, runtime.isLastAttempt)) throw error;
          runtime.limitations.add("stage_truncated");
        }
        const unit = ScoresUnitSchema.parse({
          opportunities: batch.opportunities.map((opportunity) => ({
            opportunityId: opportunity.opportunityId,
            scores: scoresFor(
              opportunity,
              snapshot,
              evaluations.get(opportunity.opportunityId),
              request.claimHandlesByOpportunity.get(opportunity.opportunityId) ?? new Set(),
            ),
          })),
        });

        checkpoint = advanceCheckpoint(checkpoint, context.attempt, {
          used: runtime.used(),
          doneKeys: [doneKey],
          cursor: { batchIndex: index + 1 },
        });
        await ports.findings.persistScoresUnit(sessionId, unit, checkpoint);
      }
      return finish(context, runtime, "completed");
    },
  };
}
