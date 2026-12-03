import { SessionStatusSchema } from "@problem-hunter/contracts";
import type { SessionStatus } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import {
  ACTIVE_STATUS_COUNT,
  RESEARCH_STAGES,
  canFail,
  fail,
  isActiveStatus,
  isTerminalStatus,
  nextAdvanceStatus,
  transition,
} from "./lifecycle.ts";
import { createResearchSession } from "./research-session.ts";
import type { ResearchSession } from "./research-session.ts";

const statuses: readonly SessionStatus[] = SessionStatusSchema.options;
const now = new Date("2025-01-02T00:00:00.000Z");

function sessionAt(status: SessionStatus): ResearchSession {
  const base = createResearchSession({
    id: "s1",
    owner: { kind: "user", userId: "u1" },
    configuration: { audience: "Freelance designers", region: "Chile", languages: ["es"] },
    now: new Date("2025-01-01T00:00:00.000Z"),
  });
  return {
    ...base,
    status,
    failure: status === "failed" ? { code: "timeout", failedAtStatus: "pain_discovery" } : null,
  };
}

function permitted(from: SessionStatus, to: SessionStatus): boolean {
  const fi = statuses.indexOf(from);
  const ti = statuses.indexOf(to);
  if (from === "completed" || from === "failed") return false;
  return to === "failed" || ti === fi + 1;
}

describe("lifecycle constants", () => {
  it("has 8 ordered stages and 9 active statuses", () => {
    expect(RESEARCH_STAGES).toHaveLength(8);
    expect(RESEARCH_STAGES[0]).toBe("audience_research");
    expect(RESEARCH_STAGES[7]).toBe("evidence_audit");
    expect(ACTIVE_STATUS_COUNT).toBe(9);
  });

  it("classifies active and terminal statuses", () => {
    for (const s of statuses) {
      expect(isActiveStatus(s)).toBe(s !== "completed" && s !== "failed");
      expect(isTerminalStatus(s)).toBe(!isActiveStatus(s));
      expect(canFail(s)).toBe(isActiveStatus(s));
    }
  });
});

describe("all 121 status pairs", () => {
  const pairs = statuses.flatMap((from) => statuses.map((to) => [from, to] as const));

  it("covers 121 pairs", () => {
    expect(pairs).toHaveLength(121);
  });

  // Feature: research-core, Property 3: The lifecycle permits exactly the defined transitions
  // Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.8, 16.2
  it.each(pairs)("%s -> %s matches the permitted set", (from, to) => {
    const session = sessionAt(from);
    const outcome = to === "failed" ? fail(session, "timeout", now) : transition(session, now);
    const viaAdvance = nextAdvanceStatus(from);
    const accepted = outcome.ok && outcome.session.status === to;
    expect(accepted).toBe(permitted(from, to));
    if (to !== "failed") {
      expect(viaAdvance.ok && viaAdvance.next === to).toBe(permitted(from, to));
    }
    if (!outcome.ok) {
      expect(outcome).toEqual({ ok: false, reason: "INVALID_TRANSITION" });
    }
    if (isTerminalStatus(from)) {
      expect(transition(session, now)).toEqual({ ok: false, reason: "INVALID_TRANSITION" });
      expect(fail(session, "timeout", now)).toEqual({ ok: false, reason: "INVALID_TRANSITION" });
      expect(nextAdvanceStatus(from)).toEqual({ ok: false, reason: "INVALID_TRANSITION" });
    }
  });

  it("permits exactly 8 + 1 advances and 9 failures (18 pairs)", () => {
    const allowed = pairs.filter(([from, to]) => permitted(from, to));
    expect(allowed).toHaveLength(ACTIVE_STATUS_COUNT * 2);
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function copyOf(session: ResearchSession): ResearchSession {
  return JSON.parse(JSON.stringify(session)) as ResearchSession;
}

describe("transition and fail", () => {
  it("rejects invalid moves with INVALID_TRANSITION", () => {
    expect(transition(sessionAt("completed"), now)).toEqual({
      ok: false,
      reason: "INVALID_TRANSITION",
    });
    expect(fail(sessionAt("failed"), "timeout", now)).toEqual({
      ok: false,
      reason: "INVALID_TRANSITION",
    });
  });

  it("returns a new session and leaves the original unchanged", () => {
    const original = deepFreeze(sessionAt("pending"));
    const snapshot = copyOf(original);
    const outcome = transition(original, now);
    expect(outcome.ok && outcome.session).not.toBe(original);
    expect(copyOf(original)).toEqual(snapshot);
    expect(original.status).toBe("pending");
    expect(outcome.ok && outcome.session.status).toBe("audience_research");
    expect(outcome.ok && outcome.session.updatedAt).toBe(now);
  });

  it("records failedAtStatus as the status before failing", () => {
    const original = deepFreeze(sessionAt("market_research"));
    const snapshot = copyOf(original);
    const outcome = fail(original, "provider_error", now);
    expect(outcome.ok && outcome.session).not.toBe(original);
    expect(copyOf(original)).toEqual(snapshot);
    expect(original.status).toBe("market_research");
    expect(outcome.ok && outcome.session.status).toBe("failed");
    expect(outcome.ok && outcome.session.failure).toEqual({
      code: "provider_error",
      failedAtStatus: "market_research",
    });
  });
});
