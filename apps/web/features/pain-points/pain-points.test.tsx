// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PainPointDetail, PainPointSummary } from "@problem-hunter/contracts";
import { makeHintStore } from "../../lib/hint-store";
import { clearRememberedIdentities } from "../research-session/session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

import { PainPointDetailView } from "./PainPointDetailView";
import { PainPointExplorer } from "./PainPointExplorer";
import { confirmedOnly, sortBySources } from "./pain-point-model";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source = {
  sourceId: uuid(90),
  sourceType: "community" as const,
  url: "https://forum.example.com/t/1",
  title: "Forum thread",
  publishedAt: null,
  collectedAt: "2025-03-04T10:00:00.000Z",
  accessibility: "accessible" as const,
};

function summary(n: number, overrides: Partial<PainPointSummary> = {}): PainPointSummary {
  return {
    painPointId: uuid(n),
    title: `Pain ${n}`,
    description: `Description ${n}`,
    category: "billing",
    observedFrequency: "recurring",
    independentSourceCount: 3,
    estimatedIntensity: { level: "high", label: "ai_estimate" },
    confidence: { level: "medium", independentSourceCount: 3, sourceTypeCount: 2 },
    validationStatus: "validated",
    sourceTypes: ["community"],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

const getStatus = () =>
  vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: SESSION, status: "completed", isSaved: true } },
  });
const envelope = <T,>(data: T) =>
  Promise.resolve({
    ok: true as const,
    value: { sessionId: SESSION, sessionStatus: "completed", resultsComplete: true, data },
  });

function renderList(getResults: ReturnType<typeof vi.fn>) {
  return render(
    <PainPointExplorer
      sessionId={SESSION}
      api={{ getStatus: getStatus(), getResults } as never}
      hints={makeHintStore(null, () => 0)}
    />,
  );
}

const EMPTY_TITLE = "We couldn't find a problem backed by a real source.";

describe("pain-point model", () => {
  const items = [
    summary(1, { independentSourceCount: 1, validationStatus: "weak" }),
    summary(2, { independentSourceCount: 5 }),
    summary(3, { independentSourceCount: 2 }),
  ];
  it("keeps only validated pain points and sorts by source count without mutating", () => {
    expect(confirmedOnly(items).map((i) => i.title)).toEqual(["Pain 1", "Pain 2", "Pain 3"]);
    expect(
      confirmedOnly([summary(9, { validationStatus: "candidate" })]).map((i) => i.title),
    ).toEqual([]);
    expect(sortBySources(items, "most").map((i) => i.title)).toEqual([
      "Pain 2",
      "Pain 3",
      "Pain 1",
    ]);
    expect(sortBySources(items, "least").map((i) => i.title)).toEqual([
      "Pain 1",
      "Pain 3",
      "Pain 2",
    ]);
    expect(items.map((i) => i.title)).toEqual(["Pain 1", "Pain 2", "Pain 3"]);
  });
});

describe("PainPointExplorer", () => {
  it("shows a validated pain point with its description and one link to its sources", async () => {
    const getResults = vi.fn().mockReturnValue(envelope({ painPoints: [summary(1)] }));
    renderList(getResults);
    await screen.findByRole("heading", { name: "Pain 1" });
    expect(screen.getByRole("link", { name: "Pain 1" }).getAttribute("href")).toBe(
      `/research/${SESSION}/pain-points/${uuid(1)}`,
    );
    expect(screen.getByText("Description 1")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Confirmed by 3 independent sources: Pain 1" })
        .getAttribute("href"),
    ).toBe(`/research/${SESSION}/evidence?painPointId=${uuid(1)}`);
    for (const removed of ["Confidence", "Validation status", "Observed frequency"]) {
      expect(screen.queryByText(removed)).toBeNull();
    }
  });
  it("shows weak pain points, hides candidates, and sorts in the browser with one request", async () => {
    const getResults = vi.fn().mockReturnValue(
      envelope({
        painPoints: [
          summary(1, { independentSourceCount: 1, validationStatus: "weak" }),
          summary(2, { independentSourceCount: 2 }),
          summary(3, { independentSourceCount: 1, validationStatus: "candidate" }),
          summary(4, { independentSourceCount: 6 }),
        ],
      }),
    );
    renderList(getResults);
    await screen.findByText("3 problems found");
    expect(screen.getByRole("heading", { name: "Pain 1" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Pain 3" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/Sort by independent sources/), {
      target: { value: "most" },
    });
    const titles = () => screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles().filter((t) => t?.startsWith("Pain"))).toEqual(["Pain 4", "Pain 2", "Pain 1"]);
    expect(getResults).toHaveBeenCalledTimes(1);
  });
  it("shows the honest empty state when nothing was returned", async () => {
    renderList(vi.fn().mockReturnValue(envelope({ painPoints: [] })));
    await screen.findByText(EMPTY_TITLE);
  });
  it("shows the honest empty state when no pain point finished validation", async () => {
    renderList(
      vi.fn().mockReturnValue(
        envelope({
          painPoints: [summary(1, { independentSourceCount: 1, validationStatus: "candidate" })],
        }),
      ),
    );
    await screen.findByText(EMPTY_TITLE);
    expect(screen.queryByRole("heading", { name: "Pain 1" })).toBeNull();
    const empty = screen.getByRole("region", { name: EMPTY_TITLE });
    expect(
      within(empty).getByRole("link", { name: "Back to the research" }).getAttribute("href"),
    ).toBe(`/research/${SESSION}`);
  });
});

function detail(): PainPointDetail {
  return {
    summary: summary(1),
    claims: [
      {
        claimId: uuid(20),
        statement: "Users lose invoices",
        claimType: "fact",
        auditStatus: "verified",
        minIndependentSources: 2,
      },
    ],
    evidence: [
      {
        evidenceId: uuid(30),
        excerpt: "I lost another invoice",
        excerptOrigin: "extracted_content",
        evidenceClass: "direct",
        stance: "supports",
        source,
      },
    ],
    competitors: [],
    marketGaps: [],
    opportunities: [],
  };
}

function renderDetail(
  painPointId: string,
  getResults: ReturnType<typeof vi.fn>,
  getStatusMock = getStatus(),
) {
  return render(
    <PainPointDetailView
      sessionId={SESSION}
      painPointId={painPointId}
      api={{ getStatus: getStatusMock, getResults } as never}
      hints={makeHintStore(null, () => 0)}
    />,
  );
}

describe("PainPointDetailView", () => {
  it("shows claims with kind and status, a claim evidence link, and evidence with its source link", async () => {
    renderDetail(uuid(1), vi.fn().mockReturnValue(envelope(detail())));
    await screen.findByText("Users lose invoices");
    expect(
      screen
        .getByRole("link", { name: /Evidence for claim: Users lose invoices/ })
        .getAttribute("href"),
    ).toBe(`/research/${SESSION}/evidence?claimId=${uuid(20)}`);
    expect(screen.getByText("Verified")).toBeTruthy();
    expect(screen.getByText("Fact")).toBeTruthy();
    const evidence = screen.getByRole("region", { name: "Evidence" });
    expect(within(evidence).getByText("I lost another invoice")).toBeTruthy();
    expect(within(evidence).getByRole("link", { name: "Forum thread" })).toBeTruthy();
    expect(screen.getByText("No competitors were documented for this pain point.")).toBeTruthy();
  });

  it("shows not-found for an invalid id without sending any request", () => {
    const getResults = vi.fn();
    const status = getStatus();
    renderDetail("not-a-uuid", getResults, status);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(getResults).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it("shows the not-found state when the response is 404", async () => {
    const getResults = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { kind: "not_found", message: "Not found" } });
    renderDetail(uuid(1), getResults);
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.getAttribute("data-error-kind")).toBe("not_found"));
    expect(alert.textContent).toContain("We could not find that");
  });
});
