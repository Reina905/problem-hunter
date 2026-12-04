// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpportunityCard as Card, SessionStatus } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";

const auth = vi.hoisted(() => ({
  status: "signed_in",
  signedIn: true,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => (
    <a href={href} {...rest}>
      {children as never}
    </a>
  ),
}));

import { OpportunityExplorer } from "./OpportunityExplorer";
import { filterByAuditStatus, groupByPainPoint } from "./opportunity-model";

const S = "11111111-1111-4111-8111-111111111111";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const P2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const card = (n: number, over: Partial<Card> = {}): Card => ({
  opportunityId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  painPointId: P1,
  painPointTitle: "Slow invoices",
  name: `Opportunity ${n}`,
  shortDescription: `Description ${n}`,
  auditStatus: "verified",
  sourceIndicator: { sourceCount: 3, sourceTypes: ["community", "web"] },
  ...over,
});

function setup(cards: Card[], sessionStatus: SessionStatus = "completed", sessionId = S) {
  const getResults = vi.fn().mockResolvedValue({
    ok: true,
    value: { sessionId, sessionStatus, resultsComplete: true, data: { opportunities: cards } },
  });
  const getStatus = vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: sessionId, status: sessionStatus, isSaved: false } },
  });
  const hints = { get: () => null } as unknown as HintStore;
  render(
    <OpportunityExplorer
      sessionId={sessionId}
      api={{ getResults, getStatus } as unknown as ApiClient}
      hints={hints}
    />,
  );
  return { getResults };
}

afterEach(cleanup);

describe("opportunity-model", () => {
  it("groups by pain point in first-seen order and filters by status", () => {
    const cards = [card(1), card(2, { painPointId: P2, auditStatus: "contradicted" }), card(3)];
    expect(groupByPainPoint(cards).map((g) => [g.painPointId, g.opportunities.length])).toEqual([
      [P1, 2],
      [P2, 1],
    ]);
    expect(filterByAuditStatus(cards, "contradicted")).toHaveLength(1);
    expect(filterByAuditStatus(cards, "all")).toHaveLength(3);
  });
});

describe("OpportunityExplorer", () => {
  it("shows the card content, grouped by pain point, with named links", async () => {
    setup([card(1), card(2, { painPointId: P2, painPointTitle: "Lost receipts" })]);
    expect(await screen.findByRole("heading", { name: "Slow invoices" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Lost receipts" })).toBeTruthy();
    const article = screen.getByRole("article", { name: "Opportunity 1" });
    expect(within(article).getByText("Description 1")).toBeTruthy();
    expect(within(article).getByRole("img", { name: "Audit status: Verified" })).toBeTruthy();
    const more = within(article).getByRole("link", { name: /See more.*Opportunity 1/ });
    expect(more.getAttribute("href")).toBe(`/research/${S}/opportunities/${card(1).opportunityId}`);
    const sources = within(article).getByRole("link", { name: /3 sources/ });
    expect(sources.getAttribute("href")).toBe(
      `/research/${S}/evidence?opportunityId=${card(1).opportunityId}`,
    );
    expect(sources.textContent).toContain("Community, Web");
    expect(screen.queryByText("Preliminary, not fully audited")).toBeNull();
  });

  it("filters the loaded list in the browser without another request", async () => {
    const { getResults } = setup([card(1), card(2, { auditStatus: "contradicted" })]);
    await screen.findByText("Opportunity 1");
    fireEvent.change(screen.getByLabelText("Audit status"), { target: { value: "contradicted" } });
    expect(screen.queryByText("Opportunity 1")).toBeNull();
    expect(screen.getByText("Opportunity 2")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Audit status"), { target: { value: "unsupported" } });
    expect(screen.getByText("No opportunity has this audit status.")).toBeTruthy();
    expect(getResults).toHaveBeenCalledTimes(1);
  });

  it("marks a failed session as preliminary and offers no export action", async () => {
    setup([card(1)], "failed");
    await screen.findByText("Opportunity 1");
    expect(screen.getAllByText("Preliminary, not fully audited").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /export|download|kiro|save/i })).toBeNull();
  });

  it("shows the empty state", async () => {
    setup([]);
    expect(await screen.findByText("No opportunities yet")).toBeTruthy();
  });

  it("shows the error state with retry", async () => {
    const getResults = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { kind: "network", message: "Network down" } });
    const getStatus = vi.fn().mockResolvedValue({
      ok: true,
      value: { session: { id: S, status: "completed", isSaved: false } },
    });
    render(
      <OpportunityExplorer
        sessionId={S}
        api={{ getResults, getStatus } as unknown as ApiClient}
        hints={{ get: () => null } as unknown as HintStore}
      />,
    );
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the loading state first", () => {
    setup([card(1)]);
    expect(screen.getAllByRole("status", { busy: true }).length).toBeGreaterThan(0);
  });

  it("shows not found for a malformed session id without a request", () => {
    const { getResults } = setup([], "completed", "not-a-uuid");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(getResults).not.toHaveBeenCalled();
  });
});
