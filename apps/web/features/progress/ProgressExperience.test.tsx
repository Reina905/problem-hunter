// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ResearchCreateClientResponse } from "@problem-hunter/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toClientError } from "../../lib/client-error.ts";
import { makeHintStore } from "../../lib/hint-store.ts";
import { clearRememberedIdentities } from "../research-session/session-identity.ts";
import type { PollState } from "./poll-controller.ts";
import { ProgressExperience } from "./ProgressExperience.tsx";
import type { ResearchProgress } from "./use-research-progress.ts";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const NOW = Date.parse("2026-01-01T00:00:00.000Z");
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
const NAMES = [
  "Audience Research",
  "Pain Discovery",
  "Pain Validation",
  "Market Research",
  "Market Gap Analysis",
  "Opportunity Generation",
  "Opportunity Evaluation",
  "Evidence Audit",
];

function makeView(
  status: string,
  stageIndex: number | null,
  extra: { failureCode?: string; agent?: string | null } = {},
): ResearchCreateClientResponse {
  return {
    session: {
      id: SESSION,
      status,
      configuration: { region: "Chile", audience: "Nurses", languages: ["en"] },
      scope: "standard",
      isSaved: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    progress: {
      status,
      currentStageIndex: stageIndex,
      activeAgentType: extra.agent ?? null,
      stages: STAGES.map((stage, index) => ({
        stage,
        state:
          status === "failed" && stageIndex === index + 1
            ? "failed"
            : stageIndex === null
              ? "pending"
              : index + 1 < stageIndex
                ? "completed"
                : index + 1 === stageIndex
                  ? "running"
                  : "pending",
      })),
      sourcesFound: 12,
      sourcesReusedFromCache: 4,
      ...(extra.failureCode === undefined ? {} : { failureCode: extra.failureCode }),
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  } as ResearchCreateClientResponse;
}

function poll(partial: Partial<PollState> = {}): PollState {
  return {
    phase: "running",
    consecutiveFailures: 0,
    connectionNotice: false,
    lastError: null,
    ...partial,
  };
}

function progressOf(
  view: ResearchCreateClientResponse | null,
  pollState: PollState | null = null,
  announcement = "",
  retry: () => void = () => undefined,
): ResearchProgress {
  return { view, pollState, announcement, retry, switchIdentityAfterSave: () => undefined };
}

function results(titles: readonly string[]) {
  return {
    ok: true as const,
    value: {
      sessionId: SESSION,
      sessionStatus: "pain_discovery",
      resultsComplete: false,
      data: {
        painPoints: titles.map((title) => ({ painPoint: { title }, opportunities: [] })),
      },
    },
  };
}

function setup(overrides: {
  view: ResearchCreateClientResponse | null;
  pollState?: PollState | null;
  announcement?: string;
  retry?: () => void;
  getResults?: ReturnType<typeof vi.fn>;
  cancelResearch?: ReturnType<typeof vi.fn>;
  createResearch?: ReturnType<typeof vi.fn>;
  onResults?: (response: unknown) => void;
}) {
  const getResults = overrides.getResults ?? vi.fn().mockResolvedValue(results([]));
  const hints = makeHintStore(null, () => NOW);
  const build = (view: ResearchCreateClientResponse | null) => (
    <ProgressExperience
      sessionId={SESSION}
      progress={progressOf(
        view,
        overrides.pollState ?? null,
        overrides.announcement,
        overrides.retry,
      )}
      api={
        {
          getResults,
          ...(overrides.cancelResearch === undefined
            ? {}
            : { cancelResearch: overrides.cancelResearch }),
          ...(overrides.createResearch === undefined
            ? {}
            : { createResearch: overrides.createResearch }),
        } as never
      }
      hints={hints}
      signedIn={false}
      {...(overrides.onResults === undefined ? {} : { onResults: overrides.onResults as never })}
    />
  );
  const utils = render(build(overrides.view));
  return {
    ...utils,
    getResults,
    rerenderView: (view: ResearchCreateClientResponse) => utils.rerender(build(view)),
  };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("ProgressExperience", () => {
  it("shows all eight stages in order with text states, icons, and aria-current on the running one", () => {
    setup({ view: makeView("pain_validation", 3, { agent: "pain_hunter" }) });
    const items = within(screen.getByRole("list", { name: "Research stages" })).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(8);
    items.forEach((item, index) => expect(item.textContent).toContain(NAMES[index]));
    expect(items[0]?.textContent).toContain("Completed");
    expect(items[0]?.querySelector('[data-icon="check-filled"]')).not.toBeNull();
    expect(items[2]?.textContent).toContain("Running");
    expect(items[2]?.querySelector('[data-icon="ring-partial"]')).not.toBeNull();
    expect(items[2]?.getAttribute("aria-current")).toBe("step");
    expect(items[3]?.textContent).toContain("Pending");
    expect(items[3]?.querySelector('[data-icon="ring"]')).not.toBeNull();
    expect(items.filter((item) => item.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("shows the position, the agent, and the source counts as labeled text", () => {
    setup({ view: makeView("pain_validation", 3, { agent: "pain_hunter" }) });
    expect(screen.getByText("Stage 3 of 8")).toBeTruthy();
    expect(screen.getByText(/Pain Hunter/)).toBeTruthy();
    expect(screen.getByText("Sources found").nextElementSibling?.textContent).toBe("12");
    expect(screen.getByText("Sources reused from cache").nextElementSibling?.textContent).toBe("4");
  });

  it("shows every stage as pending and a waiting message while pending", () => {
    setup({ view: makeView("pending", null) });
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(8);
    items.forEach((item) => expect(item.textContent).toContain("Pending"));
    expect(screen.getByText(/waiting to start/i)).toBeTruthy();
    expect(screen.queryByText(/Stage \d of 8/)).toBeNull();
  });

  it("announces only the text it is given and announces nothing when it is empty", () => {
    const first = setup({ view: makeView("pending", null), announcement: "" });
    expect(screen.getByRole("status").textContent).toBe("");
    first.unmount();
    setup({ view: makeView("pain_discovery", 2), announcement: "Stage 2 of 8: Pain discovery" });
    expect(screen.getByRole("status").textContent).toBe("Stage 2 of 8: Pain discovery");
  });

  it.each([
    ["provider_error", /service we depend on/],
    ["invalid_output", /could not use/],
    ["timeout", /took too long/],
    ["limit_exceeded", /usage limit/],
    ["internal_error", /our side/],
  ])("shows the fixed message for failure code %s", (code, pattern) => {
    setup({ view: makeView("failed", 4, { failureCode: code }) });
    const failure = screen.getByRole("region", { name: "Research stopped" });
    expect(failure.textContent).toMatch(pattern);
    expect(failure.textContent).toContain("Findings gathered before the failure remain available");
    expect(within(failure).getByRole("link").getAttribute("href")).toBe(`/research/${SESSION}`);
    const failed = screen.getAllByRole("listitem")[3];
    expect(failed?.textContent).toContain("Failed");
    expect(failed?.querySelector('[data-icon="cross-square"]')).not.toBeNull();
  });

  it("shows the connection notice with a retry control after five failures", () => {
    const retry = vi.fn();
    setup({
      view: makeView("pain_discovery", 2),
      pollState: poll({ consecutiveFailures: 5, connectionNotice: true }),
      retry,
    });
    const notice = screen.getByText(/trouble reaching the service/);
    expect(notice).toBeTruthy();
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows no connection notice below five failures", () => {
    setup({ view: makeView("pain_discovery", 2), pollState: poll({ consecutiveFailures: 4 }) });
    expect(screen.queryByText(/trouble reaching the service/)).toBeNull();
  });

  describe("before the first response", () => {
    it("shows the loading state", () => {
      setup({ view: null, pollState: poll() });
      expect(screen.getByRole("status", { busy: true })).toBeTruthy();
    });

    it("keeps loading on retried failures and adds the connection notice after five", () => {
      setup({
        view: null,
        pollState: poll({
          consecutiveFailures: 5,
          connectionNotice: true,
          lastError: toClientError(500, null, null, "research-status"),
        }),
      });
      expect(screen.getByRole("status", { busy: true })).toBeTruthy();
      expect(screen.getByText(/trouble reaching the service/)).toBeTruthy();
    });

    it("replaces loading with the error state at once for a kind that is not retried", () => {
      setup({
        view: null,
        pollState: poll({
          phase: "error",
          lastError: toClientError(400, null, null, "research-status"),
        }),
      });
      expect(screen.queryByRole("status", { busy: true })).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("not valid");
    });

    it("shows the expired unavailable state without revealing existence", () => {
      setup({
        view: null,
        pollState: poll({
          phase: "unavailable",
          lastError: toClientError(401, "ANONYMOUS_ACCESS_EXPIRED", null, "research-status"),
        }),
      });
      expect(screen.getByText(/expired, or it is not available in this browser/)).toBeTruthy();
    });

    it("shows a different unavailable sentence for other failures", () => {
      setup({
        view: null,
        pollState: poll({
          phase: "unavailable",
          lastError: toClientError(404, null, null, "research-status"),
        }),
      });
      expect(screen.queryByText(/expired, or it is not available/)).toBeNull();
      expect(screen.getByText(/This research is not available\./)).toBeTruthy();
    });
  });

  describe("preliminary findings", () => {
    it("lists titles only, with no actions, from stage 3", async () => {
      const getResults = vi.fn().mockResolvedValue(results(["Slow billing", "Lost shifts"]));
      setup({ view: makeView("pain_validation", 3), getResults });
      const panel = await screen.findByRole("region", {
        name: "Preliminary findings, research in progress",
      });
      await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(2));
      expect(panel.textContent).toContain("Slow billing");
      expect(within(panel).queryByRole("link")).toBeNull();
      expect(within(panel).queryByRole("button")).toBeNull();
      expect(getResults).toHaveBeenCalledTimes(1);
    });

    it("is absent before stage 3 and sends no request", () => {
      const { getResults } = setup({ view: makeView("pain_discovery", 2) });
      expect(screen.queryByText("Preliminary findings, research in progress")).toBeNull();
      expect(getResults).not.toHaveBeenCalled();
    });

    it("requests once per change of stage and not on a re-render of the same stage", async () => {
      const getResults = vi.fn().mockResolvedValue(results(["A"]));
      const { rerenderView } = setup({ view: makeView("pain_validation", 3), getResults });
      await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
      rerenderView(makeView("pain_validation", 3));
      expect(getResults).toHaveBeenCalledTimes(1);
      rerenderView(makeView("market_research", 4));
      await waitFor(() => expect(getResults).toHaveBeenCalledTimes(2));
    });
  });

  describe("terminal hand-over", () => {
    it("requests research-results once on the change to completed and passes the response on", async () => {
      const onResults = vi.fn();
      const getResults = vi.fn().mockResolvedValue(results(["A"]));
      const { rerenderView } = setup({
        view: makeView("evidence_audit", 8),
        getResults,
        onResults,
      });
      getResults.mockClear();
      rerenderView(makeView("completed", null));
      await waitFor(() => expect(onResults).toHaveBeenCalledTimes(1));
      expect(getResults).toHaveBeenCalledTimes(1);
      rerenderView(makeView("completed", null));
      expect(getResults).toHaveBeenCalledTimes(1);
    });

    it("sends no request when the first view it sees is already terminal", () => {
      const { getResults } = setup({ view: makeView("completed", null) });
      expect(getResults).not.toHaveBeenCalled();
    });
  });
});

describe("stopping the research", () => {
  it("asks once, sends one cancel request, and refreshes the status", async () => {
    const cancelResearch = vi.fn().mockResolvedValue({ ok: true, value: {} });
    const retry = vi.fn();
    setup({ view: makeView("pain_discovery", 2), cancelResearch, retry });
    fireEvent.click(screen.getByRole("button", { name: "Stop research" }));
    expect(cancelResearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, stop it" }));
    await waitFor(() => expect(cancelResearch).toHaveBeenCalledTimes(1));
    expect(cancelResearch).toHaveBeenCalledWith(SESSION, "anonymous");
    await waitFor(() => expect(retry).toHaveBeenCalled());
  });

  it("stays on the findings after the stop and offers the way back to the form", () => {
    setup({ view: makeView("failed", 4, { failureCode: "cancelled" }), cancelResearch: vi.fn() });
    expect(
      screen.getByRole("link", { name: "View the findings gathered so far" }).getAttribute("href"),
    ).toBe(`/research/${SESSION}`);
    expect(
      screen.getByRole("link", { name: "Back to Discover a problem" }).getAttribute("href"),
    ).toBe(`/discover?from=${SESSION}`);
  });
  it("runs again with the same settings in a new research and opens it", async () => {
    const NEW_ID = "4a3b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6c";
    const createResearch = vi.fn().mockResolvedValue({
      ok: true,
      value: { session: { id: NEW_ID }, progress: {}, anonymousExpiresAt: "2999-01-01T00:00:00Z" },
    });
    const view = makeView("failed", 4, { failureCode: "cancelled" });
    setup({ view, createResearch });
    fireEvent.click(screen.getByRole("button", { name: "Run again with the same settings" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/research/${NEW_ID}`));
    expect(createResearch).toHaveBeenCalledExactlyOnceWith(view.session.configuration, "anonymous");
  });
  it("keeps the stopped research on screen and explains a failed run again", async () => {
    push.mockClear();
    const createResearch = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { kind: "server", message: "x" } });
    setup({ view: makeView("failed", 4, { failureCode: "cancelled" }), createResearch });
    fireEvent.click(screen.getByRole("button", { name: "Run again with the same settings" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Back to Discover a problem" })).toBeTruthy();
  });
  it("offers no way back to the form after a failure the owner did not cause", () => {
    setup({ view: makeView("failed", 4, { failureCode: "provider_error" }) });
    expect(screen.queryByRole("link", { name: "Back to Discover a problem" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run again with the same settings" })).toBeNull();
  });
  it("keeps researching when the visitor changes their mind", () => {
    const cancelResearch = vi.fn();
    setup({ view: makeView("pain_discovery", 2), cancelResearch });
    fireEvent.click(screen.getByRole("button", { name: "Stop research" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep researching" }));
    expect(cancelResearch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Stop research" })).toBeTruthy();
  });

  it("shows no stop button once the research has ended, and names a stop by the owner", () => {
    setup({
      view: makeView("failed", 4, { failureCode: "cancelled" }),
      cancelResearch: vi.fn(),
    });
    expect(screen.queryByRole("button", { name: "Stop research" })).toBeNull();
    expect(screen.getByText("You stopped this research.")).toBeTruthy();
  });
});
