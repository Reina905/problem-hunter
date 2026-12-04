// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SPECIFICATION_SECTION_KEYS, type ProductSpecification } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client";
import { makeHintStore } from "../../lib/hint-store";
import { clearRememberedIdentities } from "../research-session/session-identity";

const auth = vi.hoisted(() => ({
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: vi.fn(),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../../lib/download", () => ({ saveDownload: vi.fn() }));

import {
  EMPTY_SECTION_TEXT,
  HYPOTHESIS_LABEL,
  NOT_COMPLETE_REASON,
  SECTION_HEADINGS,
  SpecificationPage,
  TEMPLATE_LABEL,
} from "./SpecificationPage";

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const P = "33333333-3333-4333-8333-333333333333";
const C = "44444444-4444-4444-8444-444444444444";
const SRC = "55555555-5555-4555-8555-555555555555";

function specification(): ProductSpecification {
  const references = { painPointId: P, claimIds: [C], sourceIds: [SRC] };
  return {
    generator: { kind: "deterministic", version: 1 },
    opportunityId: O,
    painPointId: P,
    generatedAt: "2026-01-01T00:00:00.000Z",
    opportunityAuditStatus: "partially_supported",
    sections: SPECIFICATION_SECTION_KEYS.map((key) => {
      if (key === "product_overview") {
        return {
          key,
          items: [
            { kind: "hypothesis", text: "Idea text", origin: "research", references },
            { kind: "fact", text: "Fact text", origin: "research", references },
          ],
        };
      }
      if (key === "acceptance_criteria") {
        return {
          key,
          items: [
            { kind: "interpretation", text: "Template text", origin: "template", references },
          ],
        };
      }
      return { key, items: [] };
    }),
    sources: [
      {
        sourceId: SRC,
        sourceType: "community",
        url: "https://example.com/post",
        title: "A post",
        claimAuditStatuses: ["verified"],
      },
    ],
    claims: [{ claimId: C, claimType: "fact", auditStatus: "verified" }],
  };
}

function setup(spec: unknown) {
  const getStatus = vi.fn().mockResolvedValue({
    ok: true,
    value: { session: { id: S, status: "completed", isSaved: false } },
  });
  const getSpecification = vi.fn().mockResolvedValue(spec);
  const api = { getStatus, getSpecification } as unknown as ApiClient;
  render(
    <SpecificationPage
      sessionId={S}
      opportunityId={O}
      api={api}
      hints={makeHintStore(null, () => 0)}
    />,
  );
  return { getSpecification };
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("SpecificationPage", () => {
  it("shows the thirteen sections with fixed headings in order", async () => {
    setup({ ok: true, value: { specification: specification() } });
    await screen.findByRole("heading", { name: "Product Overview" });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(SPECIFICATION_SECTION_KEYS.map((key) => SECTION_HEADINGS[key]));
    expect(headings).toHaveLength(13);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("labels hypotheses and template items, and shows a Kind_Marker per item", async () => {
    setup({ ok: true, value: { specification: specification() } });
    const overview = (await screen.findByRole("heading", { name: "Product Overview" })).closest(
      "section",
    ) as HTMLElement;
    const items = within(overview)
      .getAllByRole("listitem")
      .filter((li) => li.classList.contains("specification-item"));
    const hypothesisItem = items[0] as HTMLElement;
    const factItem = items[1] as HTMLElement;
    expect(within(hypothesisItem).getByText(HYPOTHESIS_LABEL)).toBeTruthy();
    expect(within(hypothesisItem).getByText("Hypothesis")).toBeTruthy();
    expect(within(factItem).queryByText(HYPOTHESIS_LABEL)).toBeNull();
    expect(within(factItem).getByText("Fact")).toBeTruthy();
    expect(screen.getAllByText(TEMPLATE_LABEL)).toHaveLength(1);
    expect(screen.getByText("Interpretation")).toBeTruthy();
  });

  it("links references to the Evidence_Explorer and renders the source from the index", async () => {
    setup({ ok: true, value: { specification: specification() } });
    await screen.findByRole("heading", { name: "Product Overview" });
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(`/research/${S}/evidence?painPointId=${P}`);
    expect(hrefs).toContain(`/research/${S}/evidence?claimId=${C}`);
    const sourceLink = screen.getAllByRole("link", { name: "A post" })[0] as HTMLElement;
    expect(sourceLink.getAttribute("href")).toBe("https://example.com/post");
  });

  it("states that an empty section holds no data", async () => {
    setup({ ok: true, value: { specification: specification() } });
    await screen.findByRole("heading", { name: "Product Overview" });
    expect(screen.getAllByText(EMPTY_SECTION_TEXT)).toHaveLength(11);
  });

  it("enables both download actions for a completed research", async () => {
    setup({ ok: true, value: { specification: specification() } });
    const download = await screen.findByRole("button", { name: "Download opportunity file" });
    const kiro = screen.getByRole("button", { name: "Create with Kiro" });
    expect((download as HTMLButtonElement).disabled).toBe(false);
    expect((kiro as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables both actions with the reason when the research is not complete", async () => {
    setup({
      ok: false,
      error: { kind: "not_complete", message: "This research is not finished yet." },
    });
    const download = await screen.findByRole("button", { name: "Download opportunity file" });
    expect((download as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Create with Kiro" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText(NOT_COMPLETE_REASON)).toBeTruthy();
  });

  it("shows the error state with a retry for another failure", async () => {
    const { getSpecification } = setup({
      ok: false,
      error: { kind: "server", message: "Something went wrong on our side. Try again later." },
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(getSpecification).toHaveBeenCalledTimes(1);
  });
});
