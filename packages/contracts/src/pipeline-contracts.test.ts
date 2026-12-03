import { describe, expect, it } from "vitest";

import { ProgressViewSchema, RESEARCH_STAGE_NAMES } from "./progress-view.ts";
import { STAGE_MESSAGE_SCHEMA_VERSION, StageMessageSchema } from "./stage-message.ts";

const validProgressView = () => ({
  status: "pain_discovery",
  currentStageIndex: 2,
  activeAgentType: "pain_hunter",
  stages: RESEARCH_STAGE_NAMES.map((stage, i) => ({
    stage,
    state: i === 0 ? "completed" : i === 1 ? "running" : "pending",
  })),
  sourcesFound: 4,
  sourcesReusedFromCache: 1,
  updatedAt: "2025-01-15T10:00:00.000Z",
});

describe("ProgressViewSchema", () => {
  it("accepts a valid value", () => {
    expect(ProgressViewSchema.safeParse(validProgressView()).success).toBe(true);
  });

  it.each(["userId", "jobId", "errorMessage", "credential"])("rejects extra field %s", (key) => {
    expect(ProgressViewSchema.safeParse({ ...validProgressView(), [key]: "x" }).success).toBe(
      false,
    );
  });

  it("rejects seven stage entries", () => {
    const view = validProgressView();
    view.stages = view.stages.slice(0, 7);
    expect(ProgressViewSchema.safeParse(view).success).toBe(false);
  });

  it("rejects nine stage entries", () => {
    const view = validProgressView();
    view.stages = [...view.stages, { stage: "evidence_audit", state: "pending" }];
    expect(ProgressViewSchema.safeParse(view).success).toBe(false);
  });

  it.each([0, 9])("rejects currentStageIndex %i", (index) => {
    expect(
      ProgressViewSchema.safeParse({ ...validProgressView(), currentStageIndex: index }).success,
    ).toBe(false);
  });

  it("rejects an unknown stage state", () => {
    const view = validProgressView();
    view.stages[0] = { stage: "audience_research", state: "skipped" };
    expect(ProgressViewSchema.safeParse(view).success).toBe(false);
  });

  it("rejects a non-ISO timestamp", () => {
    expect(
      ProgressViewSchema.safeParse({ ...validProgressView(), updatedAt: "15/01/2025 10:00" })
        .success,
    ).toBe(false);
  });
});

const validStageMessage = () => ({
  sessionId: "123e4567-e89b-42d3-a456-426614174000",
  stage: "pain_discovery",
  schemaVersion: STAGE_MESSAGE_SCHEMA_VERSION,
});

describe("StageMessageSchema", () => {
  it("accepts a valid value", () => {
    expect(StageMessageSchema.safeParse(validStageMessage()).success).toBe(true);
  });

  it("rejects a non-UUID sessionId", () => {
    expect(
      StageMessageSchema.safeParse({ ...validStageMessage(), sessionId: "not-a-uuid" }).success,
    ).toBe(false);
  });

  it("rejects an unknown stage", () => {
    expect(
      StageMessageSchema.safeParse({ ...validStageMessage(), stage: "completed" }).success,
    ).toBe(false);
  });

  it("rejects a missing schemaVersion", () => {
    const { schemaVersion: _omitted, ...rest } = validStageMessage();
    expect(StageMessageSchema.safeParse(rest).success).toBe(false);
  });

  it("rejects a non-integer schemaVersion", () => {
    expect(
      StageMessageSchema.safeParse({ ...validStageMessage(), schemaVersion: 1.5 }).success,
    ).toBe(false);
  });

  it.each(["configuration", "ownerId"])("rejects extra field %s", (key) => {
    expect(StageMessageSchema.safeParse({ ...validStageMessage(), [key]: "x" }).success).toBe(
      false,
    );
  });

  it.each([null, undefined, "text", 42, []])("rejects non-object input %j", (input) => {
    expect(StageMessageSchema.safeParse(input).success).toBe(false);
  });
});
