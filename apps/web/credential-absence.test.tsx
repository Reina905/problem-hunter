// @vitest-environment jsdom
/**
 * Property 8, view half: no credential or token appears in any browser-visible
 * output. Every view is rendered with an Api_Client fake whose fixtures carry
 * the sentinel credential and access token (in unknown extra fields and in a
 * hostile server error message), and the document, the URL, both storages,
 * `document.cookie`, and the console are scanned for either sentinel.
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPECIFICATION_SECTION_KEYS } from "@problem-hunter/contracts";
import { toClientError } from "./lib/client-error";
import { makeHintStore } from "./lib/hint-store";
import { clearRememberedIdentities } from "./features/research-session/session-identity";

const CREDENTIAL = "SENTINEL-CREDENTIAL-7f3a9c1e5b2d4086a1c3e5f70912b4d6";
const TOKEN = "SENTINEL-ACCESS-TOKEN-eyJhbGciOiJIUzI1NiJ9.c2VudGluZWw.sig9x8y7";
const SENTINELS = [CREDENTIAL, TOKEN] as const;

const auth = vi.hoisted(() => ({
  status: "signed_in" as string,
  signedIn: true,
  openAuthModal: vi.fn(),
  getAccessToken: (): Promise<string | null> => Promise.resolve(null),
  onAuthEvent: () => () => undefined,
}));
vi.mock("./features/auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("./lib/download", () => ({ saveDownload: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { AuthModal } from "./features/auth/AuthModal";
import { DiscoverForm } from "./features/discover/DiscoverForm";
import { EvidenceExplorer } from "./features/evidence/EvidenceExplorer";
import { LandingPage } from "./features/landing/LandingPage";
import { LibraryPage } from "./features/library/LibraryPage";
import { MarketExplorer } from "./features/market/MarketExplorer";
import { OpportunityExplorer } from "./features/opportunities/OpportunityExplorer";
import { OpportunityPage } from "./features/opportunities/OpportunityPage";
import { PainPointDetailView } from "./features/pain-points/PainPointDetailView";
import { PainPointExplorer } from "./features/pain-points/PainPointExplorer";
import { ProgressExperience } from "./features/progress/ProgressExperience";
import { ResultsDashboard } from "./features/results/ResultsDashboard";
import { SpecificationPage } from "./features/specification/SpecificationPage";
import { NavBar } from "./components/shell/NavBar";

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";
const C = "44444444-4444-4444-8444-444444444444";
const SRC = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-01-01T00:00:00.000Z";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Extra, non-schema fields a leaky server (or a careless view) could echo. */
const LEAK_BAIT = {
  anonymousCredential: CREDENTIAL,
  accessToken: TOKEN,
  authorization: `Bearer ${TOKEN}`,
};

const source = {
  sourceId: SRC,
  sourceType: "community" as const,
  url: "https://example.com/thread",
  title: "A thread",
  publishedAt: null,
  collectedAt: NOW,
  accessibility: "accessible" as const,
  ...LEAK_BAIT,
};
const evidence = {
  evidenceId: uuid(30),
  excerpt: "I hate chasing invoices",
  excerptOrigin: "extracted_content" as const,
  evidenceClass: "direct" as const,
  stance: "supports" as const,
  source,
  ...LEAK_BAIT,
};
const painSummary = {
  painPointId: P,
  title: "Late invoices",
  description: "Clients pay late.",
  category: "billing",
  observedFrequency: "recurring" as const,
  independentSourceCount: 3,
  estimatedIntensity: { level: "high", label: "ai_estimate" },
  confidence: { level: "medium", independentSourceCount: 3, sourceTypeCount: 2 },
  validationStatus: "validated" as const,
  sourceTypes: ["community"],
  ...LEAK_BAIT,
};
const card = {
  opportunityId: O,
  painPointId: P,
  painPointTitle: "Late invoices",
  name: "InvoiceNudge",
  shortDescription: "Reminds clients to pay.",
  auditStatus: "verified" as const,
  sourceIndicator: { sourceCount: 3, sourceTypes: ["community"] },
  ...LEAK_BAIT,
};
const session = {
  id: S,
  status: "completed",
  configuration: {
    audience: "Freelancers",
    region: "Chile",
    industry: "Design",
    languages: ["es", "en"],
  },
  scope: "standard",
  isSaved: false,
  createdAt: NOW,
  updatedAt: NOW,
  ...LEAK_BAIT,
};
const DIMENSIONS = [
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
  opportunityId: O,
  painPointId: P,
  painPointTitle: "Late invoices",
  name: "InvoiceNudge",
  description: "Reminds clients to pay.",
  targetCustomers: "Freelance designers",
  proposedSolution: "Automatic reminders",
  valueProposition: "Get paid sooner",
  mainFeatures: ["F1", "F2", "F3"],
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
  persona: {
    label: "ai_synthesized",
    descriptiveLabel: "Solo designer",
    summary: "Works alone.",
    goals: ["Get paid"],
    frustrations: ["Chasing"],
    currentWorkarounds: ["Spreadsheets"],
  },
  scores: DIMENSIONS.map((dimension, index) => ({
    dimension,
    value: index === 0 ? null : 50,
    direction: dimension === "competition" ? "higher_is_worse" : "higher_is_better",
    rationale: null,
    label: "ai_estimate",
  })),
  competitors: [],
  marketGaps: [],
  claims: [],
  evidence: [evidence],
  ...LEAK_BAIT,
};
const auditView = {
  opportunityId: O,
  auditStatus: "partially_supported",
  confidenceLevel: "medium",
  findingCodes: ["dependent_sources"],
  summary: "Automated summary.",
  claims: [],
  duplicateSources: [],
  dependentSourceGroups: [],
  contradictingEvidence: [],
  sources: [source],
  ...LEAK_BAIT,
};
const competitor = {
  competitorId: uuid(1),
  name: "Acme Tool",
  competitorType: "direct",
  websiteUrl: "https://acme.example.com",
  features: ["Invoices"],
  businessModel: "Subscription",
  limitations: ["No offline mode"],
  coverage: "partial",
  limitationNote: "Covers billing only.",
  pricingStatus: "documented",
  pricing: "$12 per month",
  claims: [],
  sources: [source],
  sourceTypeCount: 1,
  ...LEAK_BAIT,
};
const marketView = {
  analyses: [
    {
      painPointId: P,
      summary: "Few tools cover this.",
      competitors: [competitor],
      marketGaps: [
        {
          marketGapId: uuid(6),
          painPointId: P,
          title: "No offline billing",
          description: "Nobody works offline.",
          claims: [],
          sources: [source],
        },
      ],
    },
  ],
  marketContext: null,
  ...LEAK_BAIT,
};
const painDetail = {
  summary: painSummary,
  claims: [
    {
      claimId: C,
      statement: "Users lose invoices",
      claimType: "fact",
      auditStatus: "verified",
      minIndependentSources: 2,
    },
  ],
  evidence: [evidence],
  competitors: [],
  marketGaps: [],
  opportunities: [card],
  ...LEAK_BAIT,
};
const overview = {
  session,
  audienceProfile: null,
  painPoints: [{ painPoint: painSummary, opportunities: [card] }],
  limitations: [],
  counts: {
    painPoints: 1,
    competitors: 1,
    opportunities: 1,
    claimsByAuditStatus: {
      verified: 1,
      partially_supported: 0,
      unsupported: 0,
      contradicted: 0,
      needs_review: 0,
    },
  },
  ...LEAK_BAIT,
};
const references = { painPointId: P, claimIds: [C], sourceIds: [SRC] };
const specification = {
  generator: { kind: "deterministic", version: 1 },
  opportunityId: O,
  painPointId: P,
  generatedAt: NOW,
  opportunityAuditStatus: "partially_supported",
  sections: SPECIFICATION_SECTION_KEYS.map((key) =>
    key === "product_overview"
      ? {
          key,
          items: [
            { kind: "hypothesis", text: "Idea text", origin: "research", references },
            { kind: "fact", text: "Fact text", origin: "research", references },
          ],
        }
      : { key, items: [] },
  ),
  sources: [
    {
      sourceId: SRC,
      sourceType: "community",
      url: source.url,
      title: "A thread",
      claimAuditStatuses: ["verified"],
    },
  ],
  claims: [{ claimId: C, claimType: "fact", auditStatus: "verified" }],
  ...LEAK_BAIT,
};

const envelope = (data: unknown) => ({
  ok: true as const,
  value: { sessionId: S, sessionStatus: "completed", resultsComplete: true, data, ...LEAK_BAIT },
});

/**
 * A failed response whose code and body carry the sentinels. The Api_Client maps
 * it to a Client_Error from the status and code only, so no server text survives.
 */
const hostileError = {
  ok: false as const,
  error: toClientError(500, `${CREDENTIAL}.${TOKEN}`, TOKEN, "research-results"),
};

const DATA_BY_ROUTE: Record<string, unknown> = {
  "research-results": overview,
  "pain-points": { painPoints: [painSummary], ...LEAK_BAIT },
  "pain-point-detail": painDetail,
  "market-analysis": marketView,
  opportunities: { opportunities: [card], ...LEAK_BAIT },
  "opportunity-detail": opportunityDetail,
  evidence: { items: [evidence], nextCursor: null, ...LEAK_BAIT },
  "opportunity-audit": auditView,
};

function makeApi(failing: boolean) {
  const getStatus = vi.fn(() =>
    Promise.resolve(
      failing
        ? hostileError
        : { ok: true as const, value: { session, progress: {}, ...LEAK_BAIT } },
    ),
  );
  // Session gates read the status first; the data calls fail only in the error scenario.
  const getResults = vi.fn((route: string) =>
    Promise.resolve(failing ? hostileError : envelope(DATA_BY_ROUTE[route])),
  );
  return {
    getStatus,
    getResults,
    getSpecification: vi.fn(() =>
      Promise.resolve(
        failing ? hostileError : { ok: true as const, value: { specification, ...LEAK_BAIT } },
      ),
    ),
    listLibrary: vi.fn(() =>
      Promise.resolve(
        failing
          ? hostileError
          : { ok: true as const, value: { items: [session], nextCursor: null, ...LEAK_BAIT } },
      ),
    ),
    createResearch: vi.fn(() => Promise.resolve(hostileError)),
    saveResearch: vi.fn(() => Promise.resolve(hostileError)),
    downloadOpportunityFile: vi.fn(() => Promise.resolve(hostileError)),
    downloadKiroArchive: vi.fn(() => Promise.resolve(hostileError)),
    clearCredential: vi.fn(() => Promise.resolve({ ok: true as const, value: null })),
  };
}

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

function progressView(status: string, stageIndex: number) {
  return {
    session: { ...session, status },
    progress: {
      status,
      currentStageIndex: stageIndex,
      activeAgentType: "pain_hunter",
      stages: STAGES.map((stage, index) => ({
        stage,
        state:
          index + 1 < stageIndex ? "completed" : index + 1 === stageIndex ? "running" : "pending",
      })),
      sourcesFound: 12,
      sourcesReusedFromCache: 4,
      updatedAt: NOW,
      ...LEAK_BAIT,
    },
    ...LEAK_BAIT,
  };
}

interface ViewCase {
  readonly name: string;
  /** Text proving the success state rendered (not a loading or error stub). */
  readonly ready: string;
  readonly build: (api: ReturnType<typeof makeApi>) => ReactElement;
  /** Views that read data through the Api_Client and so have an error state. */
  readonly dataView: boolean;
}

const hints = () => makeHintStore(window.localStorage, () => Date.parse(NOW));

const VIEWS: readonly ViewCase[] = [
  { name: "LandingPage", ready: "Problem Hunter", dataView: false, build: () => <LandingPage /> },
  { name: "NavBar", ready: "Discover", dataView: false, build: () => <NavBar /> },
  {
    name: "DiscoverForm",
    ready: "Region",
    dataView: false,
    build: (api) => <DiscoverForm api={api as never} hints={hints()} />,
  },
  {
    name: "AuthModal",
    ready: "Email",
    dataView: false,
    build: () => (
      <AuthModal
        open
        initialMode="signin"
        onClose={() => undefined}
        signUp={() => Promise.resolve({ ok: false } as never)}
        signIn={() => Promise.resolve({ ok: false } as never)}
      />
    ),
  },
  {
    name: "ProgressExperience",
    ready: "Audience Research",
    dataView: false,
    build: (api) => (
      <ProgressExperience
        sessionId={S}
        progress={
          {
            view: progressView("pain_discovery", 2),
            pollState: {
              phase: "running",
              consecutiveFailures: 0,
              connectionNotice: false,
              lastError: null,
            },
            announcement: "",
            retry: () => undefined,
            switchIdentityAfterSave: () => undefined,
          } as never
        }
        api={api as never}
        hints={hints()}
        signedIn
      />
    ),
  },
  {
    name: "ResultsDashboard",
    ready: "InvoiceNudge",
    dataView: true,
    build: (api) => (
      <ResultsDashboard sessionId={S} api={api as never} hints={hints()} progress={null} />
    ),
  },
  {
    name: "PainPointExplorer",
    ready: "Late invoices",
    dataView: true,
    build: (api) => <PainPointExplorer sessionId={S} api={api as never} hints={hints()} />,
  },
  {
    name: "PainPointDetailView",
    ready: "Users lose invoices",
    dataView: true,
    build: (api) => (
      <PainPointDetailView sessionId={S} painPointId={P} api={api as never} hints={hints()} />
    ),
  },
  {
    name: "MarketExplorer",
    ready: "Acme Tool",
    dataView: true,
    build: (api) => <MarketExplorer sessionId={S} api={api as never} hints={hints()} />,
  },
  {
    name: "OpportunityExplorer",
    ready: "InvoiceNudge",
    dataView: true,
    build: (api) => <OpportunityExplorer sessionId={S} api={api as never} hints={hints()} />,
  },
  {
    name: "OpportunityPage",
    ready: "Get paid sooner",
    dataView: true,
    build: (api) => (
      <OpportunityPage sessionId={S} opportunityId={O} api={api as never} hints={hints()} />
    ),
  },
  {
    name: "EvidenceExplorer",
    ready: "I hate chasing invoices",
    dataView: true,
    build: (api) => (
      <EvidenceExplorer sessionId={S} query={{}} api={api as never} hints={hints()} />
    ),
  },
  {
    name: "SpecificationPage",
    ready: "Idea text",
    dataView: true,
    build: (api) => (
      <SpecificationPage sessionId={S} opportunityId={O} api={api as never} hints={hints()} />
    ),
  },
  {
    name: "LibraryPage",
    ready: "Freelancers",
    dataView: true,
    build: (api) => <LibraryPage api={api as never} hints={hints()} />,
  },
];

const consoleOutput: string[] = [];

function capture(...args: unknown[]): void {
  consoleOutput.push(
    args
      .map((arg) => {
        if (typeof arg === "string") return arg;
        if (arg instanceof Error) return `${arg.name}: ${arg.message}\n${arg.stack ?? ""}`;
        try {
          return JSON.stringify(arg);
        } catch {
          return String(arg);
        }
      })
      .join(" "),
  );
}

function browserVisibleSurfaces(): Record<string, string> {
  const storage = (area: Storage) =>
    JSON.stringify(
      Array.from({ length: area.length }, (_, i) => [area.key(i), area.getItem(area.key(i) ?? "")]),
    );
  return {
    document: new XMLSerializer().serializeToString(document),
    url: window.location.href,
    localStorage: storage(window.localStorage),
    sessionStorage: storage(window.sessionStorage),
    cookie: document.cookie,
    console: consoleOutput.join("\n"),
  };
}

function expectNoSentinel(label: string): void {
  for (const [surface, text] of Object.entries(browserVisibleSurfaces())) {
    for (const sentinel of SENTINELS) {
      expect(text.includes(sentinel), `${label}: ${surface} contains a sentinel`).toBe(false);
    }
  }
}

beforeEach(() => {
  consoleOutput.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
  // The signed-in token source holds the access token, as the real session does.
  auth.getAccessToken = () => Promise.resolve(TOKEN);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
  vi.restoreAllMocks();
});

describe("credential absence over every view (Property 8, view half)", () => {
  it("the fixtures really carry both sentinels", () => {
    const serialized = JSON.stringify([overview, opportunityDetail]);
    expect(serialized).toContain(CREDENTIAL);
    expect(serialized).toContain(TOKEN);
  });

  describe.each(VIEWS)("$name", (view) => {
    it("success state shows neither sentinel anywhere", async () => {
      const { container } = render(view.build(makeApi(false)));
      await waitFor(() => expect(container.textContent).toContain(view.ready));
      // Let any follow-up request or effect settle before scanning.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expectNoSentinel(view.name);
    });

    if (view.dataView) {
      it("error state shows fixed text only, never the server message or sentinels", async () => {
        const { container } = render(view.build(makeApi(true)));
        await waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expectNoSentinel(`${view.name} (error)`);
      });
    }
  });

  it("the scan detects a sentinel on each surface (negative control)", () => {
    document.body.insertAdjacentHTML("beforeend", `<p>${TOKEN}</p>`);
    window.localStorage.setItem("k", CREDENTIAL);
    window.sessionStorage.setItem("k", TOKEN);
    document.cookie = `c=${CREDENTIAL}`;
    capture("leak", TOKEN);
    window.history.replaceState(null, "", `/?t=${CREDENTIAL}`);
    const surfaces = browserVisibleSurfaces();
    for (const [name, text] of Object.entries(surfaces)) {
      expect(
        SENTINELS.some((s) => text.includes(s)),
        `${name} control`,
      ).toBe(true);
    }
    document.cookie = "c=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
    window.history.replaceState(null, "", "/");
  });
});
