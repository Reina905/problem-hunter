import { z } from "zod";

// Stage_Checkpoint (design DD2). Validated on every load (Requirement 26.3).

const nonNegInt = z.number().int().nonnegative();

const UsageSchema = z
  .object({
    queries: nonNegInt,
    extractions: nonNegInt,
    analyses: nonNegInt,
    sources: nonNegInt,
  })
  .strict();

const BaseCheckpoint = z.object({
  version: z.literal(1),
  sequence: nonNegInt,
  used: UsageSchema,
  doneKeys: z.array(z.string().max(300)).max(200),
  attemptsSeen: nonNegInt,
});

export const StageCheckpointSchema = z.discriminatedUnion("stage", [
  BaseCheckpoint.extend({ stage: z.literal("audience_research") }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("pain_discovery"),
    cursor: z.object({ batchIndex: nonNegInt }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("pain_validation"),
    cursor: z.object({ painPointIndex: nonNegInt }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("market_research"),
    cursor: z.object({ painPointIndex: nonNegInt, economicDone: z.boolean() }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("market_gap_analysis"),
    cursor: z.object({ painPointIndex: nonNegInt }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("opportunity_generation"),
    cursor: z.object({ painPointIndex: nonNegInt }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("opportunity_evaluation"),
    cursor: z.object({ batchIndex: nonNegInt }).strict(),
  }).strict(),
  BaseCheckpoint.extend({
    stage: z.literal("evidence_audit"),
    cursor: z
      .object({
        lastClaimKey: z.string().max(300).nullable(),
        phase: z.enum(["claims", "opportunities"]),
      })
      .strict(),
  }).strict(),
]);

export type StageCheckpoint = z.infer<typeof StageCheckpointSchema>;
export type CheckpointStage = StageCheckpoint["stage"];

/**
 * Errors below are internal defects (Stage_Runner outcome `internal_error`).
 * Messages are fixed text. `cause` is kept only through the native Error
 * `cause` option and is never serialized. None carries row content, SQL text,
 * or connection details (Requirements 21.6, 26.3).
 */

/** A stored checkpoint failed StageCheckpointSchema. Names the stage only. */
export class CheckpointCorruptError extends Error {
  readonly retryable = false;
  readonly stage: string;

  constructor(stage: string) {
    super(`Stored checkpoint for stage ${stage} is invalid.`);
    this.name = "CheckpointCorruptError";
    this.stage = stage;
  }
}

/** A database function returned an error. Carries a short code only. */
export class PersistenceError extends Error {
  readonly retryable = false;
  readonly code: string;

  constructor(code: string) {
    // Keep only a short, token-like code (e.g. SQLSTATE); drop anything else.
    const safeCode = /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : "unknown";
    super("A persistence operation failed.");
    this.name = "PersistenceError";
    this.code = safeCode;
  }
}

/** A database invariant (constraint code 23514) rejected a unit. Signals a defect. */
export class InvariantViolationError extends Error {
  readonly retryable = false;
  readonly code: string;

  constructor(code = "23514") {
    super("A database invariant rejected the operation.");
    this.name = "InvariantViolationError";
    this.code = /^[A-Za-z0-9_]{1,16}$/.test(code) ? code : "unknown";
  }
}
