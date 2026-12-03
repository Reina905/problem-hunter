import { describe, expect, it } from "vitest";
import { ProgressViewSchema, RESEARCH_STAGE_NAMES } from "@problem-hunter/contracts";
import { fail, transition } from "../domain/lifecycle.ts";
import { createResearchSession } from "../domain/research-session.ts";
import type { ResearchSession } from "../domain/research-session.ts";
import type { JobSummary } from "./ports/job-repository.ts";
import type { ProgressViewInput } from "./ports/progress-reporter.ts";
import { buildProgressView } from "./progress-view.ts";

const now = new Date("2025-01-01T00:00:00.000Z");
const pending = createResearchSession({
  id: "123e4567-e89b-42d3-a456-426614174000",
  owner: { kind: "user", userId: "u1" },
  configuration: { audience: "Freelance designers", region: "Chile", languages: ["es"] },
  now,
});

function advance(session: ResearchSession, times: number): ResearchSession {
  let current = session;
  for (let i = 0; i < times; i += 1) {
    const result = transition(current, now);
    if (!result.ok) throw new Error("bad transition");
    current = result.session;
  }
  return current;
}

const agentByStage = Object.fromEntries(
  RESEARCH_STAGE_NAMES.map((stage) => [stage, "pain_hunter" as const]),
);

function inputFor(session: ResearchSession, extra: Partial<ProgressViewInput> = {}) {
  return { session, jobs: [], sourcesFound: 0, sourcesReusedFromCache: 0, agentByStage, ...extra };
}

describe("buildProgressView", () => {
  it("shows a pending session with every stage pending and no current stage", () => {
    const view = buildProgressView(inputFor(pending));
    expect(view.status).toBe("pending");
    expect(view.currentStageIndex).toBeNull();
    expect(view.activeAgentType).toBeNull();
    expect(view.stages).toHaveLength(8);
    expect(view.stages.every((s) => s.state === "pending")).toBe(true);
    expect(view.failureCode).toBeUndefined();
  });

  it.each(RESEARCH_STAGE_NAMES.map((stage, index) => [stage, index] as const))(
    "shows %s as the only running stage",
    (stage, index) => {
      const view = buildProgressView(inputFor(advance(pending, index + 1)));
      expect(view.status).toBe(stage);
      expect(view.currentStageIndex).toBe(index + 1);
      expect(view.stages.map((s) => s.state)).toEqual(
        RESEARCH_STAGE_NAMES.map((_, i) =>
          i < index ? "completed" : i === index ? "running" : "pending",
        ),
      );
    },
  );

  it("reports the agent only while a job of the current stage is running", () => {
    const session = advance(pending, 2);
    const job = (stage: string, state: string) => ({ stage, state }) as unknown as JobSummary;
    const stage = RESEARCH_STAGE_NAMES[1];
    expect(buildProgressView(inputFor(session, { jobs: [job(stage, "running")] }))).toMatchObject({
      activeAgentType: "pain_hunter",
    });
    expect(buildProgressView(inputFor(session, { jobs: [job(stage, "queued")] }))).toMatchObject({
      activeAgentType: null,
    });
    expect(
      buildProgressView(inputFor(session, { jobs: [job(RESEARCH_STAGE_NAMES[0], "running")] })),
    ).toMatchObject({ activeAgentType: null });
  });

  it("marks the failing stage failed and carries the Failure_Code", () => {
    const failed = fail(advance(pending, 3), "internal_error", now);
    if (!failed.ok) throw new Error("bad fail");
    const view = buildProgressView(inputFor(failed.session));
    expect(view.status).toBe("failed");
    expect(view.currentStageIndex).toBeNull();
    expect(view.activeAgentType).toBeNull();
    expect(view.stages.map((s) => s.state)).toEqual([
      "completed",
      "completed",
      "failed",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(view.failureCode).toBe(failed.session.failure?.code);
  });

  it("marks every stage completed for a completed session", () => {
    const view = buildProgressView(inputFor(advance(pending, 9)));
    expect(view.status).toBe("completed");
    expect(view.currentStageIndex).toBeNull();
    expect(view.stages.every((s) => s.state === "completed")).toBe(true);
  });

  it("takes the source counts from the input", () => {
    const view = buildProgressView(
      inputFor(advance(pending, 1), { sourcesFound: 7, sourcesReusedFromCache: 3 }),
    );
    expect(view.sourcesFound).toBe(7);
    expect(view.sourcesReusedFromCache).toBe(3);
  });

  it("always yields a result that passes ProgressViewSchema", () => {
    const failed = fail(advance(pending, 5), "internal_error", now);
    if (!failed.ok) throw new Error("bad fail");
    const sessions = [pending, advance(pending, 4), advance(pending, 9), failed.session];
    for (const session of sessions) {
      const view = buildProgressView(inputFor(session, { sourcesFound: 2 }));
      expect(ProgressViewSchema.safeParse(view).success).toBe(true);
    }
  });
});
