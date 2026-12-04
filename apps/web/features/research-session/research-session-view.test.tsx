// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHintStore } from "../../lib/hint-store";
import type { ResearchProgress } from "../progress/use-research-progress";
import { clearRememberedIdentities } from "./session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
  onAuthEvent: () => () => undefined,
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

const progressState = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../progress/use-research-progress", () => ({
  useResearchProgress: () => progressState.current,
}));

import { ResearchSessionView } from "./ResearchSessionView";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const STAGES = [
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
  "evidence_audit",
] as const;

function progress(
  status: string,
  options: { isSaved?: boolean; pollState?: unknown } = {},
): ResearchProgress {
  const terminal = status === "completed" || status === "failed";
  return {
    view: {
      session: {
        id: SESSION,
        status,
        configuration: { audience: "Nurses", region: "Chile", languages: ["en"] },
        scope: "standard",
        isSaved: options.isSaved ?? false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      progress: {
        status,
        currentStageIndex: terminal ? null : 1,
        activeAgentType: null,
        stages: STAGES.map((stage) => ({ stage, state: terminal ? "completed" : "pending" })),
        sourcesFound: 0,
        sourcesReusedFromCache: 0,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    pollState: options.pollState ?? null,
    announcement: "",
    retry: () => undefined,
    switchIdentityAfterSave: () => undefined,
  } as unknown as ResearchProgress;
}

const overview = {
  session: {
    id: SESSION,
    status: "completed",
    configuration: { audience: "Nurses", region: "Chile", languages: ["en"] },
    scope: "standard",
    isSaved: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  audienceProfile: null,
  painPoints: [],
  limitations: [],
  counts: {
    painPoints: 0,
    competitors: 0,
    opportunities: 0,
    claimsByAuditStatus: {
      verified: 0,
      partially_supported: 0,
      unsupported: 0,
      contradicted: 0,
      needs_review: 0,
    },
  },
};
const resultsResponse = {
  ok: true,
  value: { sessionId: SESSION, sessionStatus: "completed", resultsComplete: true, data: overview },
};

function anonymousHints() {
  const hints = makeHintStore(null, () => 0);
  hints.record({
    sessionId: SESSION,
    kind: "anonymous",
    anonymousExpiresAt: "2999-01-01T00:00:00.000Z",
    recordedAt: 0,
  });
  return hints;
}

function setup(getResults: ReturnType<typeof vi.fn>, hints = anonymousHints()) {
  const ui = () => (
    <ResearchSessionView
      sessionId={SESSION}
      api={{ getResults, getStatus: vi.fn() } as never}
      hints={hints}
      realtime={null}
    />
  );
  const utils = render(ui());
  return { ...utils, update: () => utils.rerender(ui()) };
}

function beforeUnloadPrevented(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("ResearchSessionView", () => {
  it("shows progress while active, requests results once on the terminal change, then replaces progress with the dashboard", async () => {
    const getResults = vi.fn().mockResolvedValue(resultsResponse);
    progressState.current = progress("pain_discovery");
    const { update } = setup(getResults);
    expect(screen.getByRole("list", { name: "Research stages" })).toBeTruthy();
    expect(getResults).not.toHaveBeenCalled();

    progressState.current = progress("completed");
    act(() => update());
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(screen.queryByRole("list", { name: "Research stages" })).toBeNull();
    expect(getResults).toHaveBeenCalledTimes(1);
  });

  it("loads the results once itself when the first response is already terminal", async () => {
    const getResults = vi.fn().mockResolvedValue(resultsResponse);
    progressState.current = progress("completed");
    setup(getResults);
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(getResults).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("list", { name: "Research stages" })).toBeNull();
  });

  it("asks for the leave confirmation only when completed, anonymous, and unsaved", async () => {
    const getResults = vi.fn().mockResolvedValue(resultsResponse);
    progressState.current = progress("completed");
    const { unmount } = setup(getResults);
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(beforeUnloadPrevented()).toBe(true);
    expect(screen.getByRole("complementary", { name: "Research retention" })).toBeTruthy();
    unmount();

    progressState.current = progress("completed", { isSaved: true });
    setup(getResults);
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it("does not ask for confirmation while the research is running or without an anonymous hint", async () => {
    progressState.current = progress("pain_discovery");
    setup(vi.fn(), anonymousHints());
    expect(beforeUnloadPrevented()).toBe(false);
    cleanup();

    progressState.current = progress("completed");
    setup(
      vi.fn().mockResolvedValue(resultsResponse),
      makeHintStore(null, () => 0),
    );
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it("shows the unavailable state for an invalid session id without a request", () => {
    progressState.current = progress("completed");
    const getResults = vi.fn();
    render(
      <ResearchSessionView
        sessionId="not-a-uuid"
        api={{ getResults } as never}
        hints={makeHintStore(null, () => 0)}
        realtime={null}
      />,
    );
    expect(screen.getByText("Research not found")).toBeTruthy();
    expect(getResults).not.toHaveBeenCalled();
  });

  it("keeps the unavailable state of the progress experience and no dashboard", async () => {
    progressState.current = progress("completed", {
      pollState: {
        phase: "unavailable",
        consecutiveFailures: 0,
        connectionNotice: false,
        lastError: null,
      },
    });
    const getResults = vi.fn();
    setup(getResults);
    await waitFor(() => expect(screen.getByText("This research is not available")).toBeTruthy());
    expect(getResults).not.toHaveBeenCalled();
  });
});
