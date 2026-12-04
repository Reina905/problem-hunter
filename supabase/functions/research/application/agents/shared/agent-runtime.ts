import type { Clock } from "../../ports/clock.ts";
import type { CheckpointStore } from "../../ports/checkpoint-store.ts";
import type { StageAbortSignal, StageOutcome } from "../../ports/stage-handler.ts";
import type { AgentSettings } from "../agent-settings.ts";
import {
  CheckpointCorruptError,
  StageCheckpointSchema,
  type CheckpointStage,
  type StageCheckpoint,
} from "./checkpoint-schemas.ts";
import {
  makeLimitationTally,
  type LimitationCount,
  type LimitationTally,
} from "./research-limitations.ts";

export type Usage = StageCheckpoint["used"];
export type UsageKey = keyof Usage;

/** Provider operation kinds, each with its own Provider_Configuration timeout. */
export type OperationKind = "search" | "extraction" | "analysis" | "economicData";

const TIMEOUT_KEY = {
  search: "search",
  extraction: "extraction",
  analysis: "llm",
  economicData: "economicData",
} as const satisfies Record<OperationKind, keyof AgentSettings["providerTimeoutsMs"]>;

/** The `AgentSettings` fields the runtime reads. */
export type RuntimeSettings = Pick<
  AgentSettings,
  "agentTimeMarginMs" | "workerBudgetMs" | "providerTimeoutsMs" | "stageMaxAttempts"
>;

export type OperationDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "deadline" | "allotment_exhausted" };

export interface AgentRuntimeInit {
  readonly settings: RuntimeSettings;
  readonly clock: Clock;
  readonly abortSignal: StageAbortSignal;
  /** Attempt number of the Stage_Context. */
  readonly attempt: number;
  /** Stage allotment (queries, extractions, analyses, sources) from `computeAllotments`. */
  readonly allotment: Usage;
  /** The loaded checkpoint, or null on the first attempt. Its `used` seeds the tracker. */
  readonly checkpoint: StageCheckpoint | null;
}

export interface AgentRuntime {
  readonly limitations: LimitationTally;
  readonly isLastAttempt: boolean;
  elapsedMs(): number;
  /** Throws the abort reason when the signal has fired. Call before every operation. */
  throwIfAborted(): void;
  /** Requirement 3.6: refuse when elapsed + timeout(kind) + margin exceeds the worker budget. */
  deadlineAllows(kind: OperationKind): boolean;
  remaining(key: UsageKey): number;
  used(): Usage;
  /**
   * Gate for one provider operation: abort check (throws), deadline guard, then
   * allotment. Consumes `amount` units of `usageKey` only on success. An exhausted
   * allotment records `allotment_exhausted` once and makes no provider call.
   */
  begin(kind: OperationKind, usageKey: UsageKey | null, amount?: number): OperationDecision;
  /** Consumes source units reported by a completed search or extraction. */
  consumeSources(count: number): void;
  /** Requirement 3.7: what to do when the guard refuses and work remains. */
  onWorkRemaining(): { readonly outcome: StageOutcome; readonly truncated: boolean };
  /**
   * Counts items discarded for reference-integrity reasons (Requirement 10.8). `reason` is a
   * fixed code (never model text) used only for the diagnostic log of discards.
   */
  discard(count?: number, reason?: DiscardReason): void;
  /** Discard counts by reason since the runtime was created. */
  discardReasons(): Readonly<Partial<Record<DiscardReason, number>>>;
  limitationRecords(): readonly LimitationCount[];
}

function abortError(signal: StageAbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** Fixed reasons an item is discarded. Diagnostic only; never shown to users. */
export type DiscardReason =
  | "unknown_handle"
  | "excerpt_not_in_source"
  | "excerpt_empty_or_too_long"
  | "duplicate_or_full"
  | "no_verified_evidence"
  | "claim_unsupported"
  | "unsupported_detail"
  | "empty_title"
  | "other";

export interface DiscardLogEntry {
  readonly event: "items_discarded";
  readonly stage: string;
  readonly reasons: Readonly<Partial<Record<DiscardReason, number>>>;
}

let discardLogSink: ((entry: DiscardLogEntry) => void) | null = null;

/**
 * Installed once by the worker composition root. Receives fixed codes and counts only, never
 * model output, source text, or identifiers of a person.
 */
export function setDiscardLogSink(sink: ((entry: DiscardLogEntry) => void) | null): void {
  discardLogSink = sink;
}

/** Writes one line with the discard counts of a finished stage attempt, when any. */
export function logDiscards(stage: string, runtime: Pick<AgentRuntime, "discardReasons">): void {
  const reasons = runtime.discardReasons();
  if (discardLogSink === null || Object.keys(reasons).length === 0) return;
  try {
    discardLogSink({ event: "items_discarded", stage, reasons });
  } catch {
    // Logging never changes the outcome of a stage.
  }
}

export function createAgentRuntime(init: AgentRuntimeInit): AgentRuntime {
  const { settings, clock, abortSignal, attempt, allotment } = init;
  const startedAtMs = clock.now().getTime();
  const used: { -readonly [K in UsageKey]: number } = {
    ...(init.checkpoint?.used ?? emptyUsage()),
  };
  const limitations = makeLimitationTally();
  const discards: Partial<Record<DiscardReason, number>> = {};
  let exhaustedRecorded = false;

  const elapsedMs = () => clock.now().getTime() - startedAtMs;
  const throwIfAborted = () => {
    if (abortSignal.aborted) throw abortError(abortSignal);
  };
  const remaining = (key: UsageKey) => Math.max(0, allotment[key] - used[key]);
  const deadlineAllows = (kind: OperationKind) =>
    elapsedMs() + settings.providerTimeoutsMs[TIMEOUT_KEY[kind]] + settings.agentTimeMarginMs <=
    settings.workerBudgetMs;

  return {
    limitations,
    isLastAttempt: attempt >= settings.stageMaxAttempts,
    elapsedMs,
    throwIfAborted,
    deadlineAllows,
    remaining,
    used: () => ({ ...used }),
    begin(kind, usageKey, amount = 1) {
      throwIfAborted();
      if (!deadlineAllows(kind)) return { ok: false, reason: "deadline" };
      if (usageKey !== null) {
        if (remaining(usageKey) < amount) {
          if (!exhaustedRecorded) {
            exhaustedRecorded = true;
            limitations.add("allotment_exhausted");
          }
          return { ok: false, reason: "allotment_exhausted" };
        }
        used[usageKey] += amount;
      }
      return { ok: true };
    },
    consumeSources(count) {
      used.sources += Math.max(0, Math.floor(count));
    },
    onWorkRemaining() {
      if (attempt >= settings.stageMaxAttempts) {
        limitations.add("stage_truncated");
        return { outcome: "completed", truncated: true };
      }
      return { outcome: "continue", truncated: false };
    },
    discard(count = 1, reason: DiscardReason = "other") {
      limitations.add("items_discarded", count);
      discards[reason] = (discards[reason] ?? 0) + count;
    },
    discardReasons: () => ({ ...discards }),
    limitationRecords: () => limitations.toRecords(),
  };
}

export function emptyUsage(): Usage {
  return { queries: 0, extractions: 0, analyses: 0, sources: 0 };
}

/**
 * Loads and re-validates the stored checkpoint. A value that fails the schema or
 * names another stage is a typed error, never a silent reset (Requirement 26.3).
 */
export async function loadCheckpoint(
  store: CheckpointStore,
  sessionId: string,
  stage: CheckpointStage,
): Promise<StageCheckpoint | null> {
  const stored = await store.load(sessionId, stage);
  if (stored === null) return null;
  const parsed = StageCheckpointSchema.safeParse(stored);
  if (!parsed.success || parsed.data.stage !== stage) throw new CheckpointCorruptError(stage);
  return parsed.data;
}

/** The first checkpoint of a stage: sequence 0, nothing used, cursor at the start. */
export function initialCheckpoint<S extends CheckpointStage>(
  stage: S,
): Extract<StageCheckpoint, { stage: S }> {
  const base = { version: 1, sequence: 0, used: emptyUsage(), doneKeys: [], attemptsSeen: 0 };
  const cursors: Record<CheckpointStage, Record<string, unknown> | undefined> = {
    audience_research: undefined,
    pain_discovery: { batchIndex: 0 },
    pain_validation: { painPointIndex: 0 },
    market_research: { painPointIndex: 0, economicDone: false },
    market_gap_analysis: { painPointIndex: 0 },
    opportunity_generation: { painPointIndex: 0 },
    opportunity_evaluation: { batchIndex: 0 },
    evidence_audit: { lastClaimKey: null, phase: "claims" },
  };
  const cursor = cursors[stage];
  return { ...base, stage, ...(cursor ? { cursor } : {}) } as unknown as Extract<
    StageCheckpoint,
    { stage: S }
  >;
}

const DONE_KEYS_MAX = 200;

export interface CheckpointAdvance<C extends StageCheckpoint> {
  readonly used: Usage;
  /** Keys of work items completed in this step, appended to `doneKeys`. */
  readonly doneKeys?: readonly string[];
  readonly cursor?: C extends { readonly cursor: infer K } ? K : never;
}

/**
 * Builds the checkpoint to persist with the next atomic unit: sequence + 1,
 * `attemptsSeen` raised to the current attempt, `doneKeys` de-duplicated and
 * capped at the schema maximum (oldest dropped). The store write is part of the
 * unit's database function call, not a separate step.
 */
export function advanceCheckpoint<C extends StageCheckpoint>(
  previous: C,
  attempt: number,
  changes: CheckpointAdvance<C>,
): C {
  const merged = [...new Set([...previous.doneKeys, ...(changes.doneKeys ?? [])])];
  const next = {
    ...previous,
    ...(changes.cursor === undefined ? {} : { cursor: changes.cursor }),
    sequence: previous.sequence + 1,
    used: { ...changes.used },
    doneKeys: merged.slice(-DONE_KEYS_MAX),
    attemptsSeen: Math.max(previous.attemptsSeen, attempt),
  };
  return next as C;
}

/** True when the checkpoint records the work item as complete (Requirement 3.8). */
export function isDone(checkpoint: StageCheckpoint | null, key: string): boolean {
  return checkpoint?.doneKeys.includes(key) ?? false;
}
