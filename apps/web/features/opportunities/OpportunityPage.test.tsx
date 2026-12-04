// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditView, OpportunityDetail } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client";
import { makeHintStore } from "../../lib/hint-store";
import { clearRememberedIdentities } from "../research-session/session-identity";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../../lib/download", () => ({ saveDownload: vi.fn() }));

import { OpportunityPage } from "./OpportunityPage";

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";
const SRC = "44444444-4444-4444-8444-444444444444";
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const source = {
  sourceId: SRC,
  sourceType: "community" as const,
  url: "https://example.com/thread",
  title: "A thread",
  publishedAt: null,
  collectedAt: "2026-01-01T00:00:00.000Z",
  accessibility: "accessible" as const,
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

function detail(overrides: Partial<OpportunityDetail> = {}): OpportunityDetail {
  return {
    opportunityId: O,
    painPointId: P,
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
      direction:
        dimension === "competition" ? ("higher_is_worse" as const) : ("higher_is_better" as const),
      rationale: index === 1 ? "Strong complaints" : null,
      label: "ai_estimate" as const,
    })),
    competitors: [],
    marketGaps: [],
    claims: [],
    evidence: [
      {
        evidenceId: "55555555-5555-4555-8555-555555555555",
        excerpt: "I hate chasing",
        excerptOrigin: "extracted_content",
        evidenceClass: "direct",
        source,
      } as OpportunityDetail["evidence"][number],
    ],
    ...overrides,
  };
}

function envelope<T>(data: T, sessionStatus = "completed") {
  return { ok: true as const, value: { sessionId: S, sessionStatus, resultsComplete: true, data } };
}

const audit: AuditView = {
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
};

function setup(opts: { detail?: unknown; audit?: unknown; status?: string }) {
  const getResults = vi.fn((route: string) =>
    Promise.resolve(
      route === "opportunity-detail"
        ? (opts.detail ?? envelope(detail(), opts.status))
        : (opts.audit ?? envelope(audit)),
    ),
  );
  const getStatus = vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: S, status: opts.status ?? "completed", isSaved: false } },
  });
  const api = {
    getResults,
    getStatus,
    downloadKiroArchive: vi.fn(),
    downloadOpportunityFile: vi.fn(),
  } as unknown as ApiClient;
  render(
    <OpportunityPage
      sessionId={S}
      opportunityId={O}
      api={api}
      hints={makeHintStore(null, () => NOW)}
    />,
  );
  return { getResults };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("OpportunityPage", () => {
  it("shows the fields, the persona, and no overall score", async () => {
    setup({});
    await screen.findByRole("heading", { level: 1, name: "InvoiceNudge" });
    expect(screen.getByRole("link", { name: "Late invoices" }).getAttribute("href")).toBe(
      `/research/${S}/pain-points/${P}`,
    );
    expect(screen.getByText("Automatic reminders")).toBeTruthy();
    expect(screen.getByText("AI-synthesized persona, not a real person")).toBeTruthy();
    expect(screen.queryByText(/overall score/i, { selector: "h2,h3,li,span" })).toBeNull();
  });

  it("persona has no photo, no name field, and no quotation markup", async () => {
    setup({});
    await screen.findByText("Solo designer");
    const persona = screen.getByRole("region", { name: "Persona" });
    expect(persona.querySelector("img, picture, blockquote, q, svg[role=img]")).toBeNull();
  });

  it("shows target customers text and no persona when the persona is null", async () => {
    setup({ detail: envelope(detail({ persona: null })) });
    await screen.findByText("Freelance designers");
    expect(screen.queryByRole("region", { name: "Persona" })).toBeNull();
  });

  it("labels the preview and limits it to the name and six features", async () => {
    setup({});
    await screen.findByText("Illustrative concept, a hypothesis, not evidence");
    const list = screen.getByRole("list", { name: "Main features in the concept" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["F1", "F2", "F3", "F4", "F5", "F6"]);
    const figure = list.closest("figure") as HTMLElement;
    expect(figure.querySelector("img")).toBeNull();
    expect(figure.querySelector("[aria-hidden=true]")).not.toBeNull();
  });

  it("shows eight AI estimate scores with direction and 'Not enough evidence' for null", async () => {
    setup({});
    await screen.findByText("Not enough evidence");
    expect(document.querySelectorAll(".score-row")).toHaveLength(8);
    expect(screen.getAllByText("AI estimate").length).toBeGreaterThanOrEqual(8);
    expect(screen.getByText("Higher is worse")).toBeTruthy();
    expect(screen.getAllByText("Higher is better")).toHaveLength(7);
  });

  it("shows the audit from opportunity-audit with the automated-check statement", async () => {
    const { getResults } = setup({});
    await screen.findByText("Automated summary.");
    expect(document.getElementById("audit")).not.toBeNull();
    expect(screen.getByText(/automated check/i)).toBeTruthy();
    expect(getResults.mock.calls.filter(([r]) => r === "opportunity-audit")).toHaveLength(1);
  });

  it("states that the opportunity has not been audited on a 404 audit", async () => {
    setup({ audit: { ok: false, error: { kind: "not_found", message: "m" } } });
    await screen.findByText("This opportunity has not been audited");
    const audit = document.getElementById("audit") as HTMLElement;
    expect(within(audit).queryByRole("img", { name: /Audit status/ })).toBeNull();
  });

  it("always shows the Sources section with deduplicated links", async () => {
    setup({});
    const sources = (await screen.findByRole("heading", { name: "Sources" })).closest(
      "section",
    ) as HTMLElement;
    expect(within(sources).getAllByRole("link", { name: "A thread" })).toHaveLength(1);
  });

  it("shows the not-found state for a 404 detail", async () => {
    setup({ detail: { ok: false, error: { kind: "not_found", message: "m" } } });
    await screen.findByText("We could not find that, or you do not have access to it.");
  });

  it("disables the actions with a reason for a non-completed session", async () => {
    setup({ status: "failed" });
    await screen.findByRole("heading", { level: 1, name: "InvoiceNudge" });
    expect(screen.getByText(/once the research has completed/)).toBeTruthy();
    for (const name of ["Save", "Create with Kiro", "Download the opportunity file"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.queryByRole("region", { name: "How to open it in Kiro" })).toBeNull();
  });

  it("enables the actions for a completed session", async () => {
    setup({});
    await screen.findByRole("heading", { level: 1, name: "InvoiceNudge" });
    expect(
      (screen.getByRole("button", { name: "Create with Kiro" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    // The specification page is merged into the Kiro download: no separate link remains.
    expect(screen.queryByRole("link", { name: "Product specification" })).toBeNull();
    const steps = screen.getByRole("region", { name: "How to open it in Kiro" });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(3);
    expect(within(steps).getByText("kiro .")).toBeTruthy();
  });
});
