/**
 * Scenario state of the Fake_Backend (Decision D15).
 *
 * Progress is scripted and driven by polls, never by timers, so a journey is deterministic:
 * a new session is `pending`, every `research-status` read moves it one step (eight stages,
 * then `completed`), and a scenario can end it in `failed` at a chosen stage. The state holds
 * sessions, anonymous credentials, and the export counter. Nothing here touches the network.
 */
import {
  RESEARCH_STAGE_NAMES,
  type FailureCode,
  type ProgressView,
  type ResearchConfiguration,
  type SessionStatus,
  type SessionView,
} from "@problem-hunter/contracts";

export const SCENARIO_NAMES = ["happy", "failed", "export_limit", "create_limit"] as const;
export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export interface Scenario {
  readonly name: ScenarioName;
  /** 1-based stage at which the research fails, or null when it completes. */
  readonly failAtStage: number | null;
  readonly failureCode: FailureCode;
  /** Exports (opportunity file or Kiro ZIP) allowed before `429 LIMIT_EXCEEDED`. */
  readonly exportsAllowed: number;
  /** `research-create` answers `429 LIMIT_EXCEEDED` (too many active sessions). */
  readonly createLimited: boolean;
}

const BASE_SCENARIO: Scenario = {
  name: "happy",
  failAtStage: null,
  failureCode: "provider_error",
  exportsAllowed: Number.POSITIVE_INFINITY,
  createLimited: false,
};

export const SCENARIOS: Readonly<Record<ScenarioName, Scenario>> = {
  happy: BASE_SCENARIO,
  failed: { ...BASE_SCENARIO, name: "failed", failAtStage: 3 },
  export_limit: { ...BASE_SCENARIO, name: "export_limit", exportsAllowed: 0 },
  create_limit: { ...BASE_SCENARIO, name: "create_limit", createLimited: true },
};

export type Owner =
  | { readonly kind: "anonymous"; readonly credential: string }
  | { readonly kind: "user"; readonly userId: string };

export interface SessionRecord {
  readonly id: string;
  owner: Owner;
  readonly configuration: ResearchConfiguration;
  /** 0 pending, 1 to 8 the stage in progress, 9 completed. */
  step: number;
  /** 1-based stage index at which the session failed, or null. */
  failedAtStage: number | null;
  failureCode: FailureCode | null;
  isSaved: boolean;
  readonly createdAt: string;
  updatedAt: string;
}

export interface CredentialRecord {
  readonly expiresAtMs: number;
  expired: boolean;
}

export interface FakeState {
  scenario: Scenario;
  readonly sessions: Map<string, SessionRecord>;
  readonly credentials: Map<string, CredentialRecord>;
  exportsUsed: number;
  counter: number;
}

/** Every anonymous credential starts with this text, so journeys can scan for it. */
export const ANONYMOUS_CREDENTIAL_PREFIX = "e2e-anon-credential-";
export const ANONYMOUS_CREDENTIAL_TTL_MS = 24 * 60 * 60 * 1000;
export const COMPLETED_STEP = RESEARCH_STAGE_NAMES.length + 1;
/** Sources found and reused per step, so the progress screen has numbers to show. */
const SOURCES_FOUND_PER_STEP = 6;
const SOURCES_REUSED_PER_STEP = 2;

export function createState(): FakeState {
  return {
    scenario: SCENARIOS.happy,
    sessions: new Map(),
    credentials: new Map(),
    exportsUsed: 0,
    counter: 0,
  };
}

/** Clears sessions, credentials, counters, and the scenario. */
export function resetState(state: FakeState): void {
  state.scenario = SCENARIOS.happy;
  state.sessions.clear();
  state.credentials.clear();
  state.exportsUsed = 0;
  state.counter = 0;
}

/** Deterministic identifier for the n-th session: unique, version 4, variant 8. */
function sessionId(counter: number): string {
  return `00000a00-0000-4000-8000-${counter.toString(16).padStart(12, "0")}`;
}

export function issueCredential(
  state: FakeState,
  nowMs: number,
): { credential: string; expiresAtMs: number } {
  state.counter += 1;
  const credential = `${ANONYMOUS_CREDENTIAL_PREFIX}${state.counter}-${crypto.randomUUID().replace(/-/g, "")}`;
  const expiresAtMs = nowMs + ANONYMOUS_CREDENTIAL_TTL_MS;
  state.credentials.set(credential, { expiresAtMs, expired: false });
  return { credential, expiresAtMs };
}

export type CredentialCheck = "valid" | "expired" | "unknown";

export function checkCredential(
  state: FakeState,
  credential: string,
  nowMs: number,
): CredentialCheck {
  const record = state.credentials.get(credential);
  if (record === undefined) return "unknown";
  return record.expired || record.expiresAtMs <= nowMs ? "expired" : "valid";
}

export function createSession(
  state: FakeState,
  owner: Owner,
  configuration: ResearchConfiguration,
  nowIso: string,
): SessionRecord {
  state.counter += 1;
  const record: SessionRecord = {
    id: sessionId(state.counter),
    owner,
    configuration,
    step: 0,
    failedAtStage: null,
    failureCode: null,
    isSaved: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.sessions.set(record.id, record);
  return record;
}

export function isTerminal(record: SessionRecord): boolean {
  return record.step >= COMPLETED_STEP || record.failedAtStage !== null;
}

/** Moves a session one scripted step. A terminal session never changes again. */
export function advance(state: FakeState, record: SessionRecord, nowIso: string): void {
  if (isTerminal(record)) return;
  record.step += 1;
  record.updatedAt = nowIso;
  const { failAtStage, failureCode } = state.scenario;
  if (failAtStage !== null && record.step === failAtStage) {
    record.failedAtStage = failAtStage;
    record.failureCode = failureCode;
  }
}

export function statusOf(record: SessionRecord): SessionStatus {
  if (record.failedAtStage !== null) return "failed";
  if (record.step === 0) return "pending";
  if (record.step >= COMPLETED_STEP) return "completed";
  return RESEARCH_STAGE_NAMES[record.step - 1] as SessionStatus;
}

export function isCompleted(record: SessionRecord): boolean {
  return statusOf(record) === "completed";
}

export function toSessionView(record: SessionRecord): SessionView {
  return {
    id: record.id,
    status: statusOf(record),
    configuration: record.configuration,
    scope: "standard",
    ...(record.failureCode === null ? {} : { failureCode: record.failureCode }),
    isSaved: record.isSaved,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

const AGENT_BY_STAGE_INDEX: readonly NonNullable<ProgressView["activeAgentType"]>[] = [
  "pain_hunter",
  "pain_hunter",
  "pain_hunter",
  "market_hunter",
  "market_hunter",
  "opportunity_architect",
  "opportunity_architect",
  "evidence_auditor",
];

/** All eight stages in the progress view, as the real progress builder derives them. */
export function toProgressView(record: SessionRecord): ProgressView {
  const completed = statusOf(record) === "completed";
  const failedIndex = record.failedAtStage === null ? -1 : record.failedAtStage - 1;
  const activeIndex = record.failedAtStage !== null || completed ? -1 : record.step - 1;
  const stages = RESEARCH_STAGE_NAMES.map((stage, index) => {
    let state: ProgressView["stages"][number]["state"] = "pending";
    if (completed) state = "completed";
    else if (failedIndex !== -1)
      state = index < failedIndex ? "completed" : index === failedIndex ? "failed" : "pending";
    else if (activeIndex !== -1)
      state = index < activeIndex ? "completed" : index === activeIndex ? "running" : "pending";
    return { stage, state };
  });
  const step = Math.min(record.step, RESEARCH_STAGE_NAMES.length);
  return {
    status: statusOf(record),
    currentStageIndex: activeIndex === -1 ? null : activeIndex + 1,
    activeAgentType: activeIndex === -1 ? null : (AGENT_BY_STAGE_INDEX[activeIndex] ?? null),
    stages,
    sourcesFound: step * SOURCES_FOUND_PER_STEP,
    sourcesReusedFromCache: step * SOURCES_REUSED_PER_STEP,
    ...(record.failureCode === null ? {} : { failureCode: record.failureCode }),
    updatedAt: record.updatedAt,
  };
}
