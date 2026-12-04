// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompetitorView, MarketAnalysisView } from "@problem-hunter/contracts";
import { makeHintStore } from "../../lib/hint-store";
import { clearRememberedIdentities } from "../research-session/session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

import { CompetitorCard } from "./CompetitorCard";
import { MarketExplorer } from "./MarketExplorer";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const source = {
  sourceId: uuid(90),
  sourceType: "reviews" as const,
  url: "https://pricing.example.com/plans",
  title: "Plans page",
  publishedAt: null,
  collectedAt: "2025-03-04T10:00:00.000Z",
  accessibility: "accessible" as const,
};

function competitor(overrides: Partial<CompetitorView> = {}): CompetitorView {
  return {
    competitorId: uuid(1),
    name: "Acme Tool",
    competitorType: "direct",
    websiteUrl: "https://acme.example.com",
    features: ["Invoices"],
    businessModel: "Subscription",
    limitations: ["No offline mode"],
    coverage: "partial",
    limitationNote: "Covers billing only.",
    pricingStatus: "unavailable",
    pricing: null,
    claims: [],
    sources: [source],
    sourceTypeCount: 1,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("CompetitorCard pricing", () => {
  it("shows 'Price not available' for unavailable pricing, even if a price string arrives", () => {
    render(<CompetitorCard competitor={competitor({ pricing: "$0" })} />);
    expect(screen.getByText("Price not available")).toBeTruthy();
    expect(screen.queryByText("$0")).toBeNull();
  });

  it("shows the documented price text with its Source_Link", () => {
    render(
      <CompetitorCard
        competitor={competitor({ pricingStatus: "documented", pricing: "$12 per month" })}
      />,
    );
    expect(screen.queryByText("Price not available")).toBeNull();
    const pricing = screen.getByText("$12 per month").closest("dd") as HTMLElement;
    expect(within(pricing).getByRole("link", { name: "Plans page" })).toBeTruthy();
  });

  it("shows name, type, coverage with its note, and the website link", () => {
    render(<CompetitorCard competitor={competitor()} />);
    expect(screen.getByText("Direct competitor")).toBeTruthy();
    expect(screen.getByText(/Partial coverage/)).toBeTruthy();
    expect(screen.getByText(/Covers billing only/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "acme.example.com" })).toBeTruthy();
  });
});

function analysisView(marketContext: MarketAnalysisView["marketContext"]): MarketAnalysisView {
  return {
    analyses: [
      {
        painPointId: uuid(5),
        summary: "Few tools cover this.",
        competitors: [competitor()],
        marketGaps: [
          {
            marketGapId: uuid(6),
            painPointId: uuid(5),
            title: "No offline billing",
            description: "Nobody works offline.",
            claims: [],
            sources: [source],
          },
        ],
      },
    ],
    marketContext,
  };
}

function renderExplorer(getResults: ReturnType<typeof vi.fn>) {
  const getStatus = vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: SESSION, status: "completed", isSaved: true } },
  });
  return render(
    <MarketExplorer
      sessionId={SESSION}
      api={{ getStatus, getResults } as never}
      hints={makeHintStore(null, () => 0)}
    />,
  );
}

const envelope = (data: MarketAnalysisView) =>
  Promise.resolve({
    ok: true as const,
    value: { sessionId: SESSION, sessionStatus: "completed", resultsComplete: true, data },
  });

describe("MarketExplorer", () => {
  it("shows gaps as interpretations and null indicator values as 'Unavailable'", async () => {
    const getResults = vi.fn().mockReturnValue(
      envelope(
        analysisView({
          indicators: [
            { indicatorCode: "NY.GDP.PCAP.CD", countryCode: "CL", year: 2023, value: null, source },
            { indicatorCode: "SP.POP.TOTL", countryCode: "CL", year: 2023, value: 19.5, source },
          ],
          claims: [],
        }),
      ),
    );
    renderExplorer(getResults);
    await screen.findByText("No offline billing");
    expect(screen.getByText("Interpretation")).toBeTruthy();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("19.5")).toBeTruthy();
    expect(screen.getByText("NY.GDP.PCAP.CD")).toBeTruthy();
    expect(getResults).toHaveBeenCalledWith(
      "market-analysis",
      { sessionId: SESSION },
      "anonymous",
      expect.anything(),
    );
  });

  it("states that no economic context was collected for a null Market_Context", async () => {
    renderExplorer(vi.fn().mockReturnValue(envelope(analysisView(null))));
    await screen.findByText(/No economic context was collected/);
  });

  it("shows the empty state with no analyses and no context", async () => {
    renderExplorer(vi.fn().mockReturnValue(envelope({ analyses: [], marketContext: null })));
    await screen.findByRole("heading", { name: "No market intelligence yet" });
  });

  it("shows the loading state, then the error state", async () => {
    const getResults = vi.fn().mockResolvedValue({
      ok: false,
      error: { kind: "server", message: "Something went wrong on our side. Try again later." },
    });
    renderExplorer(getResults);
    expect(screen.getByRole("status", { busy: true })).toBeTruthy();
    await screen.findByRole("alert");
  });

  it("shows not-found for an invalid session id without any request", () => {
    const getResults = vi.fn();
    const getStatus = vi.fn();
    render(
      <MarketExplorer
        sessionId="nope"
        api={{ getStatus, getResults } as never}
        hints={makeHintStore(null, () => 0)}
      />,
    );
    expect(screen.getByRole("heading", { name: "Research not found" })).toBeTruthy();
    expect(getStatus).not.toHaveBeenCalled();
    expect(getResults).not.toHaveBeenCalled();
  });
});
