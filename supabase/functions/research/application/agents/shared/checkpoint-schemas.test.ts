import { describe, expect, it } from "vitest";
import { loadCheckpoint } from "./agent-runtime.ts";
import {
  CheckpointCorruptError,
  InvariantViolationError,
  PersistenceError,
  StageCheckpointSchema,
} from "./checkpoint-schemas.ts";

const base = {
  version: 1,
  sequence: 0,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [] as string[],
  attemptsSeen: 1,
};

describe("StageCheckpointSchema", () => {
  it("accepts a valid variant per stage", () => {
    expect(StageCheckpointSchema.safeParse({ ...base, stage: "audience_research" }).success).toBe(
      true,
    );
    expect(
      StageCheckpointSchema.safeParse({
        ...base,
        stage: "market_research",
        cursor: { painPointIndex: 1, economicDone: false },
      }).success,
    ).toBe(true);
    expect(
      StageCheckpointSchema.safeParse({
        ...base,
        stage: "evidence_audit",
        cursor: { lastClaimKey: null, phase: "claims" },
      }).success,
    ).toBe(true);
  });

  it("rejects unknown keys, bad cursors, wrong version, and oversized doneKeys", () => {
    const ok = { ...base, stage: "pain_discovery", cursor: { batchIndex: 0 } };
    expect(StageCheckpointSchema.safeParse(ok).success).toBe(true);
    expect(StageCheckpointSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...ok, cursor: { batchIndex: -1 } }).success).toBe(
      false,
    );
    expect(StageCheckpointSchema.safeParse({ ...ok, cursor: {} }).success).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...ok, version: 2 }).success).toBe(false);
    expect(
      StageCheckpointSchema.safeParse({ ...ok, doneKeys: Array(201).fill("q0") }).success,
    ).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...ok, stage: "nope" }).success).toBe(false);
  });
});

describe("StageCheckpointSchema boundaries", () => {
  const variants = [
    ["audience_research", undefined],
    ["pain_discovery", { batchIndex: 0 }],
    ["pain_validation", { painPointIndex: 0 }],
    ["market_research", { painPointIndex: 0, economicDone: true }],
    ["market_gap_analysis", { painPointIndex: 2 }],
    ["opportunity_generation", { painPointIndex: 1 }],
    ["opportunity_evaluation", { batchIndex: 3 }],
    ["evidence_audit", { lastClaimKey: "k", phase: "opportunities" }],
  ] as const;

  it.each(variants)("accepts the %s variant", (stage, cursor) => {
    const value = cursor === undefined ? { ...base, stage } : { ...base, stage, cursor };
    expect(StageCheckpointSchema.safeParse(value).success).toBe(true);
  });

  it("rejects a cursor on audience_research and a missing cursor elsewhere", () => {
    expect(
      StageCheckpointSchema.safeParse({ ...base, stage: "audience_research", cursor: {} }).success,
    ).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...base, stage: "pain_validation" }).success).toBe(
      false,
    );
  });

  it("rejects negative or fractional counters", () => {
    const ok = { ...base, stage: "audience_research" };
    for (const key of ["queries", "extractions", "analyses", "sources"] as const) {
      expect(
        StageCheckpointSchema.safeParse({ ...ok, used: { ...base.used, [key]: -1 } }).success,
      ).toBe(false);
    }
    expect(StageCheckpointSchema.safeParse({ ...ok, sequence: -1 }).success).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...ok, attemptsSeen: -1 }).success).toBe(false);
    expect(StageCheckpointSchema.safeParse({ ...ok, sequence: 1.5 }).success).toBe(false);
  });

  it("accepts exactly 200 doneKeys and rejects 201", () => {
    const ok = { ...base, stage: "audience_research" };
    expect(StageCheckpointSchema.safeParse({ ...ok, doneKeys: Array(200).fill("k") }).success).toBe(
      true,
    );
    expect(StageCheckpointSchema.safeParse({ ...ok, doneKeys: Array(201).fill("k") }).success).toBe(
      false,
    );
  });
});

describe("corrupt stored checkpoints", () => {
  it("surface as CheckpointCorruptError with no state content", async () => {
    const secret = "SECRET-STATE-CONTENT";
    const store = {
      load: () => Promise.resolve({ stage: "pain_discovery", doneKeys: [secret] } as never),
      save: () => Promise.resolve(),
      markComplete: () => Promise.resolve(),
    };
    const error = await loadCheckpoint(store, "session-1", "pain_discovery").catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(CheckpointCorruptError);
    const text = `${(error as Error).message} ${JSON.stringify(error)} ${(error as Error).stack}`;
    expect(text).not.toContain(secret);
    expect((error as CheckpointCorruptError).retryable).toBe(false);
  });
});

describe("checkpoint and persistence errors", () => {
  it("are not retryable and expose no content, SQL, or connection details", () => {
    const errors = [
      new CheckpointCorruptError("pain_discovery"),
      new PersistenceError("postgres://u:pw@host/db select * from t"),
      new InvariantViolationError(),
    ];
    for (const error of errors) {
      expect(error.retryable).toBe(false);
      expect(`${error.message} ${JSON.stringify(error)}`).not.toMatch(/postgres|select|pw@/i);
    }
    expect(new PersistenceError("PGRST301").code).toBe("PGRST301");
    expect(new PersistenceError("postgres://u:pw@host").code).toBe("unknown");
    expect(errors[0]?.message).toContain("pain_discovery");
  });
});
