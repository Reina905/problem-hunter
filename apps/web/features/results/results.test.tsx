// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LIMITATION_CODES,
  type ProgressView,
  type ResultsOverview,
} from "@problem-hunter/contracts";
import { toClientError } from "../../lib/client-error";
import { makeHintStore } from "../../lib/hint-store";
import { clearRememberedIdentities } from "../research-session/session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

import { LIMITATION_MESSAGES } from "./limitation-messages";
import { ResultsDashboard } from "./ResultsDashboard";
import {
  INSUFFICIENT_EVIDENCE_EXPLANATION,
  NO_CANDIDATES_EXPLANATION,
  PAIN_POINTS_HEADING,
  WEAK_ONLY_EXPLANATION,
  WEAK_SIGNALS_HEADING,
  WEAK_SIGNALS_INTRO,
  confirmedPainPoints,
  countRows,
  emptyResultsExplanation,
  hasPersistedFindings,
  weakPainPoints,
} from "./results-model";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function overview(
  status: "completed" | "failed",
  overrides: Partial<ResultsOverview> = {},
): ResultsOverview {
  return {
    session: {
      id: SESSION,
      status,
      configuration: {
        audience: "Nurses",
        region: "Chile",
        industry: "Health",
        languages: ["es", "en"],
      },
      scope: "standard",
      isSaved: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    audienceProfile: null,
    painPoints: [
      {
        painPoint: {
          painPointId: uuid(1),
          title: "Shift handover errors",
          description: "Notes get lost.",
          category: "workflow",
          observedFrequency: "recurring",
          independentSourceCount: 4,
          estimatedIntensity: null,
          confidence: { level: "medium", independentSourceCount: 4, sourceTypeCount: 2 },
          validationStatus: "validated",
          sourceTypes: ["communities"],
        },
        opportunities: [
          {
            opportunityId: uuid(10),
            painPointId: uuid(1),
            painPointTitle: "Shift handover errors",
            name: "HandoverPad",
            shortDescription: "Structured handover notes.",
            auditStatus: "verified",
            sourceIndicator: { sourceCount: 3, sourceTypes: ["communities"] },
          },
          {
            opportunityId: uuid(11),
            painPointId: uuid(1),
            painPointTitle: "Shift handover errors",
            name: "RoundsBoard",
            shortDescription: "Shared rounds board.",
            auditStatus: "needs_review",
            sourceIndicator: { sourceCount: 1, sourceTypes: ["communities"] },
          },
        ],
      },
    ],
    limitations: [],
    counts: {
      painPoints: 1,
      competitors: 2,
      opportunities: 2,
      claimsByAuditStatus: {
        verified: 5,
        partially_supported: 1,
        unsupported: 0,
        contradicted: 0,
        needs_review: 2,
      },
    },
    ...overrides,
  } as ResultsOverview;
}

const emptyCounts = {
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
};

function unconfirmed(n: number, status: "weak" | "candidate", title: string) {
  const validated = overview("completed").painPoints[0]!;
  return {
    painPoint: {
      ...validated.painPoint,
      painPointId: uuid(n),
      title,
      description: `Description ${title}`,
      independentSourceCount: 1,
      validationStatus: status,
    },
    opportunities: [],
  };
}
function respond(data: ResultsOverview) {
  return {
    ok: true as const,
    value: { sessionId: SESSION, sessionStatus: data.session.status, resultsComplete: true, data },
  };
}

const failedProgress = {
  status: "failed",
  currentStageIndex: 4,
  activeAgentType: null,
  stages: [{ stage: "market_research", state: "failed" }],
  sourcesFound: 0,
  sourcesReusedFromCache: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as ProgressView;

function renderDashboard(
  getResults: ReturnType<typeof vi.fn>,
  extra: { progress?: ProgressView | null; initialResponse?: unknown } = {},
) {
  return render(
    <ResultsDashboard
      sessionId={SESSION}
      api={{ getResults } as never}
      hints={makeHintStore(null, () => 0)}
      progress={extra.progress ?? null}
      {...(extra.initialResponse === undefined
        ? {}
        : { initialResponse: extra.initialResponse as never })}
    />,
  );
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("ResultsDashboard completed", () => {
  it("shows configuration, labeled counts, pain points with all opportunities, links, and the disclaimer", async () => {
    const getResults = vi.fn().mockResolvedValue(respond(overview("completed")));
    renderDashboard(getResults);
    await screen.findByRole("heading", { name: "Shift handover errors" });
    expect(getResults).toHaveBeenCalledTimes(1);
    expect(getResults).toHaveBeenCalledWith(
      "research-results",
      { sessionId: SESSION },
      "anonymous",
      expect.anything(),
    );
    const config = screen.getByRole("region", { name: "Research configuration" });
    expect(within(config).getByText("Nurses")).toBeTruthy();
    expect(within(config).getByText("Health")).toBeTruthy();
    expect(within(config).getByText("Spanish, English")).toBeTruthy();
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(within(counts).getByText("Competitors").nextSibling?.textContent).toBe("2");
    expect(within(counts).getByText("Verified claims").nextSibling?.textContent).toBe("5");
    const sources = screen.getByRole("link", {
      name: "Confirmed by 4 independent sources: Shift handover errors",
    });
    expect(sources.getAttribute("href")).toBe(
      `/research/${SESSION}/evidence?painPointId=${uuid(1)}`,
    );
    expect(screen.getByText("Notes get lost.")).toBeTruthy();
    expect(screen.queryByText("Confidence")).toBeNull();
    expect(screen.queryByText("Validation status")).toBeNull();
    expect(within(counts).getByText("Problems found").nextSibling?.textContent).toBe("1");
    expect(screen.getByRole("article", { name: "HandoverPad" })).toBeTruthy();
    expect(screen.getByRole("article", { name: "RoundsBoard" })).toBeTruthy();
    expect(screen.queryByText(/Preliminary, not fully audited/)).toBeNull();
    for (const name of [
      "All problems",
      "Market explorer",
      "All solution ideas",
      "Evidence explorer",
    ]) {
      expect(screen.getByRole("link", { name })).toBeTruthy();
    }
    expect(screen.getByRole("link", { name: "Legend" }).getAttribute("href")).toBe("#legend");
    expect(
      screen.getByText(/A Verified status is not a guarantee that a claim is true, and human/),
    ).toBeTruthy();
    expect(screen.queryByText(/stopped early/)).toBeNull();
  });

  it("labels an audience profile as AI-synthesized and flags one built without evidence", async () => {
    const profile = {
      label: "ai_synthesized" as const,
      summary: "Hospital nurses.",
      segments: [],
      communities: [],
      vocabulary: [],
      builtWithoutEvidence: true,
    };
    renderDashboard(
      vi.fn().mockResolvedValue(respond(overview("completed", { audienceProfile: profile }))),
    );
    await screen.findByText("Hospital nurses.");
    expect(screen.getByText("AI-synthesized")).toBeTruthy();
    expect(screen.getByText(/built without supporting evidence/)).toBeTruthy();
  });

  it("shows the insufficient-evidence empty state with no findings for an empty completed session", async () => {
    renderDashboard(
      vi
        .fn()
        .mockResolvedValue(respond(overview("completed", { painPoints: [], counts: emptyCounts }))),
    );
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(screen.getByRole("link", { name: "Start a new research" }).getAttribute("href")).toBe(
      "/discover",
    );
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("explains an empty result before the counts, and says nothing usable was read when no problem was found", async () => {
    renderDashboard(
      vi
        .fn()
        .mockResolvedValue(respond(overview("completed", { painPoints: [], counts: emptyCounts }))),
    );
    const explanation = await screen.findByText(NO_CANDIDATES_EXPLANATION);
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(
      explanation.compareDocumentPosition(counts) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(INSUFFICIENT_EVIDENCE_EXPLANATION)).toBeNull();
  });

  it("names the evidence bar when problems were found but none was confirmed", async () => {
    renderDashboard(
      vi
        .fn()
        .mockResolvedValue(
          respond(
            overview("completed", { painPoints: [], counts: { ...emptyCounts, painPoints: 2 } }),
          ),
        ),
    );
    await screen.findByText(INSUFFICIENT_EVIDENCE_EXPLANATION);
    expect(screen.queryByText(NO_CANDIDATES_EXPLANATION)).toBeNull();
  });

  it("labels each pain point as a problem and its cards as numbered solution ideas", async () => {
    renderDashboard(vi.fn().mockResolvedValue(respond(overview("completed"))));
    const problem = await screen.findByRole("article", { name: "Shift handover errors" });
    expect(within(problem).getByText("Problem")).toBeTruthy();
    expect(within(problem).getByText("2 ideas to solve this problem")).toBeTruthy();
    const ideas = within(problem).getByRole("list", {
      name: "Ideas to solve: Shift handover errors",
    });
    expect(within(ideas).getByText("Solution idea 1")).toBeTruthy();
    expect(within(ideas).getByText("Solution idea 2")).toBeTruthy();
    // Under its own problem a card does not repeat the problem title.
    expect(within(ideas).queryByText(/^Solves:/)).toBeNull();
  });
  it("shows weak signals in their own section and keeps candidates hidden", async () => {
    const validated = overview("completed").painPoints[0]!;
    renderDashboard(
      vi.fn().mockResolvedValue(
        respond(
          overview("completed", {
            painPoints: [
              validated,
              unconfirmed(2, "weak", "Lock-in"),
              unconfirmed(3, "candidate", "Fees"),
            ],
          }),
        ),
      ),
    );
    await screen.findByRole("heading", { name: "Shift handover errors" });
    expect(screen.queryByRole("heading", { name: "Fees" })).toBeNull();
    const confirmedSection = screen.getByRole("region", { name: PAIN_POINTS_HEADING });
    expect(within(confirmedSection).queryByText("Lock-in")).toBeNull();
    const weakSection = screen.getByRole("region", { name: WEAK_SIGNALS_HEADING });
    expect(within(weakSection).getByRole("heading", { level: 2 }).textContent).toBe(
      WEAK_SIGNALS_HEADING,
    );
    expect(within(weakSection).getByText(WEAK_SIGNALS_INTRO)).toBeTruthy();
    const item = within(weakSection).getByRole("article", { name: "Lock-in" });
    expect(within(item).getByRole("heading", { level: 3 }).textContent).toBe("Lock-in");
    expect(within(item).getByText("Weak signal")).toBeTruthy();
    expect(within(item).getByText("Description Lock-in")).toBeTruthy();
    expect(within(item).getByRole("link", { name: "Lock-in" }).getAttribute("href")).toBe(
      `/research/${SESSION}/pain-points/${uuid(2)}`,
    );
    expect(
      within(item)
        .getByRole("link", { name: "Found in 1 independent source, not confirmed: Lock-in" })
        .getAttribute("href"),
    ).toBe(`/research/${SESSION}/evidence?painPointId=${uuid(2)}`);
    // Weak signals carry no solution ideas.
    expect(within(weakSection).queryByText(/to solve this problem|Solution idea/)).toBeNull();
    expect(screen.queryByText(WEAK_ONLY_EXPLANATION)).toBeNull();
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(within(counts).getByText("Problems found").nextSibling?.textContent).toBe("1");
    expect(within(counts).getByText("Weak signals").nextSibling?.textContent).toBe("1");
  });
  it("renders weak signal text as escaped text", async () => {
    const weak = unconfirmed(2, "weak", "<img src=x onerror=alert(1)>");
    renderDashboard(
      vi.fn().mockResolvedValue(respond(overview("completed", { painPoints: [weak] as never }))),
    );
    const section = await screen.findByRole("region", { name: WEAK_SIGNALS_HEADING });
    expect(section.querySelector("img")).toBeNull();
    expect(within(section).getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
  });
  it("shows no weak section and a zero weak count when there are no weak signals", async () => {
    renderDashboard(vi.fn().mockResolvedValue(respond(overview("completed"))));
    await screen.findByRole("heading", { name: "Shift handover errors" });
    expect(screen.queryByRole("region", { name: WEAK_SIGNALS_HEADING })).toBeNull();
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(within(counts).getByText("Weak signals").nextSibling?.textContent).toBe("0");
  });
  it("shows the empty state first and then the weak signals when none is confirmed", async () => {
    const weak = unconfirmed(2, "weak", "Lock-in");
    renderDashboard(
      vi.fn().mockResolvedValue(respond(overview("completed", { painPoints: [weak] as never }))),
    );
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(screen.getByText(WEAK_ONLY_EXPLANATION)).toBeTruthy();
    expect(screen.queryByRole("region", { name: PAIN_POINTS_HEADING })).toBeNull();
    const empty = screen.getByRole("region", {
      name: "We couldn't confirm any problem with enough independent sources.",
    });
    const weakSection = screen.getByRole("region", { name: WEAK_SIGNALS_HEADING });
    expect(
      empty.compareDocumentPosition(weakSection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(weakSection).getByRole("article", { name: "Lock-in" })).toBeTruthy();
    const counts = screen.getByRole("region", { name: "Counts" });
    expect(within(counts).getByText("Problems found").nextSibling?.textContent).toBe("0");
    expect(within(counts).getByText("Weak signals").nextSibling?.textContent).toBe("1");
  });
  it("shows the honest empty state without a weak section when only candidates exist", async () => {
    const candidate = unconfirmed(3, "candidate", "Fees");
    renderDashboard(
      vi
        .fn()
        .mockResolvedValue(respond(overview("completed", { painPoints: [candidate] as never }))),
    );
    await screen.findByText("We couldn't confirm any problem with enough independent sources.");
    expect(screen.getByText(INSUFFICIENT_EVIDENCE_EXPLANATION)).toBeTruthy();
    expect(screen.queryByRole("region", { name: WEAK_SIGNALS_HEADING })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Fees" })).toBeNull();
  });
  it("uses the handed-over response without a new request, and one request per retry after an error", async () => {
    const getResults = vi.fn().mockResolvedValue(respond(overview("completed")));
    const { rerender } = renderDashboard(getResults, {
      initialResponse: respond(overview("completed")),
    });
    await screen.findByRole("heading", { name: "Shift handover errors" });
    expect(getResults).not.toHaveBeenCalled();
    rerender(<div />);

    const failing = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: toClientError(500, null, null, "research-results"),
      })
      .mockResolvedValue(respond(overview("completed")));
    cleanup();
    renderDashboard(failing);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("heading", { name: "Shift handover errors" });
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

describe("ResultsDashboard failed", () => {
  it("shows partial findings with the stage banner, a new-research action, and preliminary cards", async () => {
    renderDashboard(vi.fn().mockResolvedValue(respond(overview("failed"))), {
      progress: failedProgress,
    });
    const banner = await screen.findByRole("status", { name: "Partial results" });
    expect(banner.textContent).toContain("stopped early during Market Research");
    expect(banner.textContent).toContain("partial and not fully audited");
    expect(within(banner).getByRole("link", { name: "Start a new research" })).toBeTruthy();
    expect(screen.getAllByText(/Preliminary, not fully audited/).length).toBe(2);
    expect(screen.queryByRole("button", { name: /export|kiro/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /export|create with kiro/i })).toBeNull();
  });

  it("shows the failure state with the same banner and action when nothing was persisted", async () => {
    renderDashboard(
      vi
        .fn()
        .mockResolvedValue(respond(overview("failed", { painPoints: [], counts: emptyCounts }))),
      { progress: failedProgress },
    );
    await screen.findByText("The research stopped early");
    expect(screen.getByText(/stopped early during Market Research/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start a new research" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Counts" })).toBeNull();
  });
});

describe("limitation sentences", () => {
  it.each(LIMITATION_CODES)(
    "shows the fixed sentence for %s with its stage and count",
    async (code) => {
      renderDashboard(
        vi.fn().mockResolvedValue(
          respond(
            overview("completed", {
              limitations: [{ stage: "pain_discovery", code, count: 3 }],
            }),
          ),
        ),
      );
      const section = await screen.findByRole("region", { name: "Research limitations" });
      const item = within(section).getByRole("listitem");
      expect(item.textContent).toContain(LIMITATION_MESSAGES[code]);
      expect(item.textContent).toContain("Stage: Pain Discovery.");
      expect(item.textContent).toContain("Count: 3.");
    },
  );
});

describe("ResultsDashboard states", () => {
  it("shows loading with aria-busy before the response", () => {
    renderDashboard(vi.fn().mockReturnValue(new Promise(() => undefined)));
    expect(screen.getByRole("status", { name: "Loading results" }).getAttribute("aria-busy")).toBe(
      "true",
    );
  });

  it("shows the error state with a fixed message", async () => {
    renderDashboard(
      vi.fn().mockResolvedValue({
        ok: false,
        error: toClientError(500, null, null, "research-results"),
      }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Something went wrong on our side");
  });

  it.each([404, 401])("shows one unavailable state for status %i", async (status) => {
    renderDashboard(
      vi.fn().mockResolvedValue({
        ok: false,
        error: toClientError(status, null, null, "research-results"),
      }),
    );
    await screen.findByText("Research not found");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("link", { name: "Discover a problem" })).toBeTruthy();
  });
});

describe("results model weak signals", () => {
  const base = overview("completed").painPoints[0]!;
  const entry = (n: number, status: "validated" | "weak" | "candidate", sources: number) => ({
    painPoint: {
      ...base.painPoint,
      painPointId: uuid(n),
      validationStatus: status,
      independentSourceCount: sources,
    },
    opportunities: [],
  });
  it("returns only weak entries, best supported first and stable, without mutating", () => {
    const entries = [
      entry(1, "weak", 1),
      entry(2, "validated", 4),
      entry(3, "candidate", 1),
      entry(4, "weak", 2),
      entry(5, "weak", 1),
    ] as ResultsOverview["painPoints"];
    expect(weakPainPoints(entries).map((e) => e.painPoint.painPointId)).toEqual([
      uuid(4),
      uuid(1),
      uuid(5),
    ]);
    expect(confirmedPainPoints(entries).map((e) => e.painPoint.painPointId)).toEqual([uuid(2)]);
    expect(entries.map((e) => e.painPoint.painPointId)).toEqual([
      uuid(1),
      uuid(2),
      uuid(3),
      uuid(4),
      uuid(5),
    ]);
    expect(weakPainPoints([])).toEqual([]);
  });
  it("adds a weak signals row after the confirmed count", () => {
    const rows = countRows(overview("completed").counts, 2, 3);
    expect(rows.slice(0, 2)).toEqual([
      { label: "Problems found", value: 2 },
      { label: "Weak signals", value: 3 },
    ]);
    expect(countRows(emptyCounts, 0)[1]).toEqual({ label: "Weak signals", value: 0 });
  });
  it("chooses the empty explanation from the counts and the weak signals", () => {
    expect(emptyResultsExplanation(emptyCounts)).toBe(NO_CANDIDATES_EXPLANATION);
    expect(emptyResultsExplanation({ ...emptyCounts, painPoints: 2 })).toBe(
      INSUFFICIENT_EVIDENCE_EXPLANATION,
    );
    expect(emptyResultsExplanation({ ...emptyCounts, painPoints: 2 }, 0)).toBe(
      INSUFFICIENT_EVIDENCE_EXPLANATION,
    );
    expect(emptyResultsExplanation({ ...emptyCounts, painPoints: 2 }, 1)).toBe(
      WEAK_ONLY_EXPLANATION,
    );
  });
  it("still counts a session with only weak signals as having persisted findings", () => {
    expect(
      hasPersistedFindings(
        overview("failed", {
          painPoints: [entry(1, "weak", 1)] as never,
          counts: emptyCounts,
        }),
      ),
    ).toBe(true);
    expect(hasPersistedFindings(overview("failed", { painPoints: [], counts: emptyCounts }))).toBe(
      false,
    );
  });
});
