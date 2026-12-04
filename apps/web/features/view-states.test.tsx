// @vitest-environment jsdom
// Table-driven view-state tests (Requirement 31 criteria 1 to 4 and 6): every data
// view in its loading, empty, error, and success states with a fake Api_Client.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SPECIFICATION_SECTION_KEYS } from "@problem-hunter/contracts";
import {
  CLIENT_ERROR_KINDS,
  CLIENT_ERROR_MESSAGES,
  type ClientError,
  type ClientErrorKind,
} from "../lib/client-error";
import { makeHintStore } from "../lib/hint-store";
import { clearRememberedIdentities } from "./research-session/session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("./auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../lib/download", () => ({ saveDownload: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));

import { EvidenceExplorer } from "./evidence/EvidenceExplorer";
import { LibraryPage } from "./library/LibraryPage";
import { MarketExplorer } from "./market/MarketExplorer";
import { AuditSection } from "./opportunities/AuditSection";
import { OpportunityExplorer } from "./opportunities/OpportunityExplorer";
import { OpportunityPage } from "./opportunities/OpportunityPage";
import { PainPointDetailView } from "./pain-points/PainPointDetailView";
import { PainPointExplorer } from "./pain-points/PainPointExplorer";
import { ProgressExperience } from "./progress/ProgressExperience";
import { ResultsDashboard } from "./results/ResultsDashboard";
import { SpecificationPage } from "./specification/SpecificationPage";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PAIN = uuid(1);
const OPPORTUNITY = uuid(10);
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const source = {
  sourceId: uuid(90),
  sourceType: "community" as const,
  url: "https://forum.example.com/t/1",
  title: "Forum thread",
  publishedAt: null,
  collectedAt: "2025-03-04T10:00:00.000Z",
  accessibility: "accessible" as const,
};

// ---------------------------------------------------------------- fixtures

const envelope = (data: unknown) => ({
  ok: true as const,
  value: { sessionId: SESSION, sessionStatus: "completed", resultsComplete: true, data },
});

const painSummary = {
  painPointId: PAIN,
  title: "Pain 1",
  description: "Description 1",
  category: "billing",
  observedFrequency: "recurring",
  independentSourceCount: 3,
  estimatedIntensity: { level: "high", label: "ai_estimate" },
  confidence: { level: "medium", independentSourceCount: 3, sourceTypeCount: 2 },
  validationStatus: "validated",
  sourceTypes: ["community"],
};

const painDetail = {
  summary: painSummary,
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

const marketAnalysis = {
  analyses: [
    {
      painPointId: PAIN,
      summary: "Few tools cover this.",
      competitors: [],
      marketGaps: [
        {
          marketGapId: uuid(6),
          painPointId: PAIN,
          title: "No offline billing",
          description: "Nobody works offline.",
          claims: [],
          sources: [source],
        },
      ],
    },
  ],
  marketContext: null,
};

const opportunityCard = {
  opportunityId: OPPORTUNITY,
  painPointId: PAIN,
  painPointTitle: "Slow invoices",
  name: "Opportunity 1",
  shortDescription: "Description 1",
  auditStatus: "verified",
  sourceIndicator: { sourceCount: 3, sourceTypes: ["community"] },
};

const evidenceItem = {
  evidenceId: uuid(40),
  excerpt: "Excerpt 1",
  excerptOrigin: "extracted_content",
  evidenceClass: "direct",
  source,
};

const SCORE_DIMENSIONS = [
  "frequency",
  "pain_intensity",
  "existing_spending",
  "willingness_to_pay",
  "market_size",
  "competition",
  "accessibility",
  "feasibility",
] as const;

const opportunityDetail = {
  opportunityId: OPPORTUNITY,
  painPointId: PAIN,
  painPointTitle: "Late invoices",
  name: "InvoiceNudge",
  description: "Reminds clients to pay.",
  targetCustomers: "Freelance designers",
  proposedSolution: "Automatic reminders",
  valueProposition: "Get paid sooner",
  mainFeatures: ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8"],
  differentiation: "Tone control",
  businessModel: "Subscription",
  monetizationStrategy: "Monthly plan",
  pricingHypotheses: "Ten per month",
  goToMarketStrategy: "Communities",
  initialReleaseScope: "Email only",
  preliminaryFeasibility: "Feasible",
  risksAndAssumptions: ["Clients ignore email"],
  successMetrics: ["Days to payment"],
  auditStatus: "partially_supported",
  persona: null,
  scores: SCORE_DIMENSIONS.map((dimension) => ({
    dimension,
    value: 50,
    direction: dimension === "competition" ? "higher_is_worse" : "higher_is_better",
    rationale: null,
    label: "ai_estimate",
  })),
  competitors: [],
  marketGaps: [],
  claims: [],
  evidence: [evidenceItem],
};

const audit = {
  opportunityId: OPPORTUNITY,
  auditStatus: "partially_supported",
  confidenceLevel: "medium",
  findingCodes: ["dependent_sources"],
  summary: "Automated summary.",
  claims: [],
  duplicateSources: [],
  dependentSourceGroups: [],
  contradictingEvidence: [],
  sources: [source],
};

const specification = {
  generator: { kind: "deterministic", version: 1 },
  opportunityId: OPPORTUNITY,
  painPointId: PAIN,
  generatedAt: "2026-01-01T00:00:00.000Z",
  opportunityAuditStatus: "partially_supported",
  sections: SPECIFICATION_SECTION_KEYS.map((key) => ({ key, items: [] })),
  sources: [],
  claims: [],
};

const librarySession = {
  id: uuid(2),
  status: "completed",
  configuration: { audience: "Audience 1", region: "Chile", industry: "Retail", languages: ["es"] },
  scope: "standard",
  isSaved: true,
  createdAt: "2025-03-04T10:00:00.000Z",
  updatedAt: "2025-03-04T11:00:00.000Z",
};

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

const resultsOverview = {
  session: { ...librarySession, id: SESSION, isSaved: false },
  audienceProfile: null,
  painPoints: [
    {
      painPoint: { ...painSummary, title: "Shift handover errors" },
      opportunities: [{ ...opportunityCard, name: "HandoverPad" }],
    },
  ],
  limitations: [],
  counts: { ...emptyCounts, painPoints: 1, opportunities: 1 },
};

// ---------------------------------------------------------------- harness

type Respond = (callNumber: number) => Promise<unknown>;

interface Mounted {
  /** Requests the view sent for its own data (not the gate's status request). */
  readonly calls: () => number;
}

interface ViewCase {
  readonly name: string;
  readonly loadingLabel: string;
  readonly mount: (respond: Respond) => Mounted;
  readonly success: unknown;
  readonly expectSuccess: () => Promise<unknown>;
  readonly empty?: { readonly result: unknown; readonly title: string };
  /** Kinds this view answers with something other than the shared error state. */
  readonly errorExceptions?: Readonly<Partial<Record<ClientErrorKind, "unavailable" | "skip">>>;
  readonly signedIn?: boolean;
}

const hints = () => makeHintStore(null, () => NOW);
const okStatus = () =>
  vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: SESSION, status: "completed", isSaved: true } },
  });

function counted(respond: Respond) {
  let calls = 0;
  const request = vi.fn(() => respond(++calls));
  return { request, calls: () => request.mock.calls.length };
}

const CASES: readonly ViewCase[] = [
  {
    name: "Pain_Point_Explorer",
    loadingLabel: "Loading pain points",
    success: envelope({ painPoints: [painSummary] }),
    empty: {
      result: envelope({ painPoints: [] }),
      title: "We couldn't confirm any problem with enough independent sources.",
    },
    expectSuccess: () => screen.findByRole("heading", { name: "Pain 1" }),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <PainPointExplorer
          sessionId={SESSION}
          api={{ getStatus: okStatus(), getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Pain_Point detail",
    loadingLabel: "Loading pain point",
    success: envelope(painDetail),
    expectSuccess: () => screen.findByText("Users lose invoices"),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <PainPointDetailView
          sessionId={SESSION}
          painPointId={PAIN}
          api={{ getStatus: okStatus(), getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Market_Explorer",
    loadingLabel: "Loading market intelligence",
    success: envelope(marketAnalysis),
    empty: {
      result: envelope({ analyses: [], marketContext: null }),
      title: "No market intelligence yet",
    },
    expectSuccess: () => screen.findByText("No offline billing"),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <MarketExplorer
          sessionId={SESSION}
          api={{ getStatus: okStatus(), getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Opportunity_Explorer",
    loadingLabel: "Loading opportunities",
    success: envelope({ opportunities: [opportunityCard] }),
    empty: { result: envelope({ opportunities: [] }), title: "No opportunities yet" },
    expectSuccess: () => screen.findByRole("article", { name: "Opportunity 1" }),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <OpportunityExplorer
          sessionId={SESSION}
          api={{ getStatus: okStatus(), getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Opportunity_Page",
    loadingLabel: "Loading the opportunity",
    success: envelope(opportunityDetail),
    expectSuccess: () => screen.findByRole("heading", { level: 1, name: "InvoiceNudge" }),
    mount(respond) {
      let detailCalls = 0;
      const getResults = vi.fn((route: string) =>
        route === "opportunity-detail" ? respond(++detailCalls) : Promise.resolve(envelope(audit)),
      );
      render(
        <OpportunityPage
          sessionId={SESSION}
          opportunityId={OPPORTUNITY}
          api={{ getStatus: okStatus(), getResults } as never}
          hints={hints()}
        />,
      );
      return { calls: () => detailCalls };
    },
  },
  {
    name: "audit view",
    loadingLabel: "Loading the audit",
    success: envelope(audit),
    // The detail view already succeeded, so a 404 here means "not audited yet" (Requirement 19.8).
    errorExceptions: { not_found: "skip" },
    expectSuccess: () => screen.findByText("Automated summary."),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <AuditSection
          sessionId={SESSION}
          opportunityId={OPPORTUNITY}
          api={{ getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Evidence_Explorer",
    loadingLabel: "Loading evidence",
    success: envelope({ items: [evidenceItem], nextCursor: null }),
    empty: {
      result: envelope({ items: [], nextCursor: null }),
      title: "No evidence to show",
    },
    expectSuccess: () => screen.findByText("Excerpt 1"),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <EvidenceExplorer
          sessionId={SESSION}
          query={{}}
          api={{ getStatus: okStatus(), getResults: getResults.request } as never}
          hints={hints()}
        />,
      );
      return getResults;
    },
  },
  {
    name: "Specification_Page",
    loadingLabel: "Loading the product specification",
    success: { ok: true, value: { specification } },
    // `not_complete` has its own unavailable state with the not-ready explanation.
    errorExceptions: { not_complete: "skip" },
    expectSuccess: () => screen.findByRole("heading", { name: "Product Overview" }),
    mount(respond) {
      const getSpecification = counted(respond);
      render(
        <SpecificationPage
          sessionId={SESSION}
          opportunityId={OPPORTUNITY}
          api={{ getStatus: okStatus(), getSpecification: getSpecification.request } as never}
          hints={hints()}
        />,
      );
      return getSpecification;
    },
  },
  {
    name: "Library_Page",
    loadingLabel: "Loading your research",
    signedIn: true,
    success: { ok: true, value: { items: [librarySession], nextCursor: null } },
    empty: {
      result: { ok: true, value: { items: [], nextCursor: null } },
      title: "No saved research yet",
    },
    expectSuccess: () => screen.findByRole("link", { name: "Audience 1" }),
    mount(respond) {
      const listLibrary = counted(respond);
      render(<LibraryPage api={{ listLibrary: listLibrary.request } as never} hints={hints()} />);
      return listLibrary;
    },
  },
  {
    name: "Results_Dashboard",
    loadingLabel: "Loading results",
    success: {
      ok: true,
      value: {
        sessionId: SESSION,
        sessionStatus: "completed",
        resultsComplete: true,
        data: resultsOverview,
      },
    },
    empty: {
      result: {
        ok: true,
        value: {
          sessionId: SESSION,
          sessionStatus: "completed",
          resultsComplete: true,
          data: { ...resultsOverview, painPoints: [], counts: emptyCounts },
        },
      },
      title: "We couldn't confirm any problem with enough independent sources.",
    },
    // 401 and 404 show the unavailable state of Requirement 14.10 with the shared message.
    errorExceptions: { not_found: "unavailable", authentication: "unavailable" },
    expectSuccess: () => screen.findByRole("heading", { name: "Shift handover errors" }),
    mount(respond) {
      const getResults = counted(respond);
      render(
        <ResultsDashboard
          sessionId={SESSION}
          api={{ getResults: getResults.request } as never}
          hints={hints()}
          progress={null}
        />,
      );
      return getResults;
    },
  },
];

const SHARED_MESSAGE = "We could not find that, or you do not have access to it.";
const SHARED_KINDS: readonly ClientErrorKind[] = ["not_found", "authentication"];

const failure = (kind: ClientErrorKind) =>
  Promise.resolve({
    ok: false as const,
    error: { kind, message: CLIENT_ERROR_MESSAGES[kind] } satisfies ClientError,
  });

const never: Respond = () => new Promise(() => undefined);

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
  auth.signedIn = false;
  auth.status = "signed_out";
});

function prepare(view: ViewCase): void {
  auth.signedIn = view.signedIn === true;
  auth.status = view.signedIn === true ? "signed_in" : "signed_out";
}

function expectNoServerDetail(text: string): void {
  expect(text).not.toMatch(/https?:|\/\/|[0-9a-f]{8}-[0-9a-f]{4}-|\bat\s+\S+\s*\(|Error:/i);
}

// ---------------------------------------------------------------- the table

describe.each(CASES.map((view) => [view.name, view] as const))("%s view states", (_name, view) => {
  it("loading: a busy status region with the accessible name, and no alert", async () => {
    prepare(view);
    const mounted = view.mount(never);
    const status = await screen.findByRole("status", { name: view.loadingLabel });
    expect(status.getAttribute("aria-busy")).toBe("true");
    // A skeleton reserves the layout; its shapes are hidden from assistive technology.
    const skeleton = status.querySelector(".skeleton");
    expect(skeleton).not.toBeNull();
    expect(skeleton?.getAttribute("aria-hidden")).toBe("true");
    expect(status.textContent).toContain(view.loadingLabel);
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(mounted.calls()).toBe(1));
  });

  it("success: shows the content with no busy region and no alert", async () => {
    prepare(view);
    view.mount(() => Promise.resolve(view.success));
    await view.expectSuccess();
    expect(screen.queryByRole("alert")).toBeNull();
    // The Opportunity_Page loads its audit section after its own content.
    await waitFor(() => expect(screen.queryByRole("status", { busy: true })).toBeNull());
  });

  if (view.empty !== undefined) {
    const { result, title } = view.empty;
    it("empty: a titled region with a heading, an explanation, and a next-step link", async () => {
      prepare(view);
      view.mount(() => Promise.resolve(result));
      const region = await screen.findByRole("region", { name: title });
      expect(within(region).getByRole("heading", { level: 2, name: title })).toBeTruthy();
      const explanation = region.querySelector("p");
      expect((explanation?.textContent ?? "").length).toBeGreaterThan(10);
      const link = within(region).getAllByRole("link")[0];
      expect(link?.getAttribute("href")).toMatch(/^\//);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("status", { busy: true })).toBeNull();
    });
  }

  describe.each(CLIENT_ERROR_KINDS.map((kind) => [kind] as const))("error kind %s", (kind) => {
    const exception = view.errorExceptions?.[kind];
    if (exception === "skip") {
      it.skip("has its own state for this view", () => undefined);
      return;
    }
    const shared = SHARED_KINDS.includes(kind);
    const expected = shared ? SHARED_MESSAGE : CLIENT_ERROR_MESSAGES[kind];

    it(`shows the fixed message${shared ? " with links to Home and Discover" : ""}`, async () => {
      prepare(view);
      view.mount(() => failure(kind));
      if (exception === "unavailable") {
        const region = await screen.findByRole("region", { name: "Research not found" });
        expect(within(region).getByText(expected)).toBeTruthy();
        expect(within(region).getByRole("link", { name: "Go to Home" }).getAttribute("href")).toBe(
          "/",
        );
        expect(
          within(region).getByRole("link", { name: "Discover a problem" }).getAttribute("href"),
        ).toBe("/discover");
        return;
      }
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText(expected)).toBeTruthy();
      expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
      expectNoServerDetail(alert.textContent ?? "");
      const links = within(alert).queryAllByRole("link");
      if (shared) {
        expect(links.map((link) => link.getAttribute("href"))).toEqual(["/", "/discover"]);
        expect(links.map((link) => link.textContent)).toEqual(["Go to Home", "Discover a problem"]);
      } else {
        expect(links).toHaveLength(0);
      }
    });
  });

  it("retry: sends exactly one request per activation", async () => {
    prepare(view);
    const mounted = view.mount(() => failure("server"));
    await screen.findByRole("alert");
    expect(mounted.calls()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mounted.calls()).toBe(2));
    await screen.findByRole("alert");
    expect(mounted.calls()).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mounted.calls()).toBe(3));
    await screen.findByRole("alert");
    expect(mounted.calls()).toBe(3);
  });

  it("retry: a successful repeat replaces the error with the content", async () => {
    prepare(view);
    view.mount((call) => (call === 1 ? failure("network") : Promise.resolve(view.success)));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await view.expectSuccess();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// ------------------------------------------------- Progress_Experience (no request of its own)

describe("Progress_Experience view states", () => {
  const STAGES = [
    "audience_research",
    "pain_discovery",
    "pain_validation",
    "market_research",
    "market_gap_analysis",
    "opportunity_generation",
    "opportunity_evaluation",
    "evidence_audit",
  ];
  const view = {
    session: { ...librarySession, id: SESSION, status: "pain_discovery", isSaved: false },
    progress: {
      status: "pain_discovery",
      currentStageIndex: 2,
      activeAgentType: "pain_hunter",
      stages: STAGES.map((stage, index) => ({
        stage,
        state: index === 0 ? "completed" : index === 1 ? "running" : "pending",
      })),
      sourcesFound: 12,
      sourcesReusedFromCache: 4,
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };

  function mount(
    data: unknown,
    pollState: unknown = null,
    retry: () => void = () => undefined,
  ): void {
    render(
      <ProgressExperience
        sessionId={SESSION}
        progress={
          {
            view: data,
            pollState,
            announcement: "",
            retry,
            switchIdentityAfterSave: () => undefined,
          } as never
        }
        api={{ getResults: vi.fn() } as never}
        hints={hints()}
        signedIn={false}
      />,
    );
  }

  const pollError = (kind: ClientErrorKind) => ({
    phase: "error",
    consecutiveFailures: 1,
    connectionNotice: false,
    lastError: { kind, message: CLIENT_ERROR_MESSAGES[kind] },
  });

  it("loading: a busy status region before the first response", () => {
    mount(null);
    expect(
      screen.getByRole("status", { name: "Loading research progress" }).getAttribute("aria-busy"),
    ).toBe("true");
    // Eight skeleton rows, one per research stage.
    expect(document.querySelectorAll(".skeleton-rows .skeleton-row")).toHaveLength(8);
  });

  it("success: shows the eight stages and the source counts", () => {
    mount(view, {
      phase: "running",
      consecutiveFailures: 0,
      connectionNotice: false,
      lastError: null,
    });
    const stages = screen.getByRole("list", { name: "Research stages" });
    expect(within(stages).getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getByText("Sources found")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(CLIENT_ERROR_KINDS.map((kind) => [kind] as const))(
    "error kind %s: fixed message, and one retry call per activation",
    (kind) => {
      const retry = vi.fn();
      mount(null, pollError(kind), retry);
      const shared = SHARED_KINDS.includes(kind);
      const alert = screen.getByRole("alert");
      expect(
        within(alert).getByText(shared ? SHARED_MESSAGE : CLIENT_ERROR_MESSAGES[kind]),
      ).toBeTruthy();
      expectNoServerDetail(alert.textContent ?? "");
      if (shared) {
        expect(within(alert).getByRole("link", { name: "Go to Home" }).getAttribute("href")).toBe(
          "/",
        );
        expect(within(alert).getByRole("link", { name: "Discover a problem" })).toBeTruthy();
      }
      fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
      expect(retry).toHaveBeenCalledTimes(1);
      fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
      expect(retry).toHaveBeenCalledTimes(2);
    },
  );

  it("unavailable: explains without naming the session and links to Discover", () => {
    mount(null, {
      phase: "unavailable",
      consecutiveFailures: 0,
      connectionNotice: false,
      lastError: null,
    });
    const region = screen.getByRole("region", { name: "This research is not available" });
    expect(
      within(region).getByRole("link", { name: "Start a new research" }).getAttribute("href"),
    ).toBe("/discover");
  });
});
