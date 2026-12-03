import { SessionViewSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import type { ResearchConfiguration } from "../domain/configuration.ts";
import type { Owner } from "../domain/owner.ts";
import { createResearchSession, restoreResearchSession } from "../domain/research-session.ts";
import type { ResearchSession } from "../domain/research-session.ts";
import { toSessionView } from "./session-view.ts";

const configuration: ResearchConfiguration = {
  audience: "Freelance designers",
  region: "Chile",
  languages: ["es", "en"],
};
const now = new Date("2025-01-01T00:00:00.000Z");
const later = new Date("2025-01-02T03:04:05.678Z");
const id = "123e4567-e89b-42d3-a456-426614174000";

function pending(owner: Owner): ResearchSession {
  return createResearchSession({ id, owner, configuration, now });
}

describe("toSessionView", () => {
  it("maps a pending session without failureCode", () => {
    const view = toSessionView(pending({ kind: "user", userId: "u1" }));
    expect(view).toEqual({
      id,
      status: "pending",
      configuration,
      scope: "standard",
      isSaved: false,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    expect(view).not.toHaveProperty("failureCode");
    expect(SessionViewSchema.safeParse(view).success).toBe(true);
  });

  it("maps a failed session with failureCode only", () => {
    const session = restoreResearchSession({
      ...pending({ kind: "user", userId: "u1" }),
      status: "failed",
      failure: { code: "timeout", failedAtStatus: "pain_discovery" },
      updatedAt: later,
    });
    const view = toSessionView(session);
    expect(view.status).toBe("failed");
    expect(view.failureCode).toBe("timeout");
    expect(view.updatedAt).toBe("2025-01-02T03:04:05.678Z");
    expect(JSON.stringify(view)).not.toContain("failedAtStatus");
    expect(JSON.stringify(view)).not.toContain("pain_discovery");
    expect(SessionViewSchema.safeParse(view).success).toBe(true);
  });

  it("maps a saved session", () => {
    const view = toSessionView({ ...pending({ kind: "user", userId: "u1" }), isSaved: true });
    expect(view.isSaved).toBe(true);
    expect(SessionViewSchema.safeParse(view).success).toBe(true);
  });

  it.each<Owner>([
    { kind: "user", userId: "SECRET-USER-ID" },
    { kind: "anonymous", anonymousSessionId: "SECRET-ANON-ID" },
  ])("never leaks owner data for %o", (owner) => {
    const view = toSessionView(pending(owner));
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain("SECRET");
    expect(view).not.toHaveProperty("owner");
    expect(Object.keys(view).sort()).toEqual([
      "configuration",
      "createdAt",
      "id",
      "isSaved",
      "scope",
      "status",
      "updatedAt",
    ]);
  });

  it("does not share the languages array with the session", () => {
    const session = pending({ kind: "user", userId: "u1" });
    const view = toSessionView(session);
    expect(view.configuration.languages).not.toBe(session.configuration.languages);
  });
});
