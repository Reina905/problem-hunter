// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvidenceView } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";
import { contrastOf, parseTokenBlocks, resolveToken } from "../../lib/contrast.ts";
import { parseEvidenceFilter } from "./evidence-query.ts";

const auth = vi.hoisted(() => ({
  status: "signed_out" as string,
  signedIn: false,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

import { EvidenceExplorer, STANCE_MARKERS } from "./EvidenceExplorer";

const SESSION = "00000000-0000-4000-8000-000000000001";
const CLAIM = "00000000-0000-4000-8000-0000000000c1";
const PAIN = "00000000-0000-4000-8000-0000000000d1";

function evidence(n: number, overrides: Partial<EvidenceView> = {}): EvidenceView {
  return {
    evidenceId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    excerpt: `Excerpt ${n}`,
    excerptOrigin: "extracted_content",
    evidenceClass: "direct",
    source: {
      sourceId: `00000000-0000-4000-8000-${String(n + 500).padStart(12, "0")}`,
      sourceType: "community",
      url: `https://example.com/post-${n}`,
      title: `Post ${n}`,
      publishedAt: null,
      collectedAt: "2025-03-04T10:00:00.000Z",
      accessibility: "accessible",
    },
    ...overrides,
  };
}

const envelope = (items: EvidenceView[], nextCursor: string | null = null) =>
  Promise.resolve({
    ok: true as const,
    value: {
      sessionId: SESSION,
      sessionStatus: "completed",
      resultsComplete: true,
      data: { items, nextCursor },
    },
  });

const hints = { get: () => null } as unknown as HintStore;

function setup(
  getResults: ReturnType<typeof vi.fn>,
  query: Record<string, string | string[] | undefined> = {},
) {
  const getStatus = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      value: { session: { id: SESSION, status: "completed", isSaved: false } },
    }),
  );
  const api = { getResults, getStatus } as unknown as ApiClient;
  render(<EvidenceExplorer sessionId={SESSION} query={query} api={api} hints={hints} />);
}

afterEach(cleanup);

describe("parseEvidenceFilter", () => {
  it("keeps exactly one valid filter", () => {
    expect(parseEvidenceFilter({ claimId: CLAIM })).toEqual({ key: "claimId", id: CLAIM });
  });
  it("ignores two filters", () => {
    expect(parseEvidenceFilter({ claimId: CLAIM, painPointId: PAIN })).toBeNull();
  });
  it("ignores a non-UUID, a repeated key, and no filter", () => {
    expect(parseEvidenceFilter({ claimId: "not-a-uuid" })).toBeNull();
    expect(parseEvidenceFilter({ claimId: [CLAIM, CLAIM] })).toBeNull();
    expect(parseEvidenceFilter({})).toBeNull();
  });
});

describe("EvidenceExplorer", () => {
  it("requests limit 20 with the valid filter only", async () => {
    const getResults = vi.fn(() => envelope([evidence(1)]));
    setup(getResults, { painPointId: PAIN, claimId: CLAIM });
    await screen.findByText("Excerpt 1");
    expect(getResults).toHaveBeenCalledWith(
      "evidence",
      { sessionId: SESSION, limit: 20 },
      "anonymous",
      expect.anything(),
    );
  });

  it("sends the single valid filter", async () => {
    const getResults = vi.fn((..._args: unknown[]) => envelope([evidence(1)]));
    setup(getResults, { claimId: CLAIM });
    await screen.findByText("Excerpt 1");
    expect(getResults.mock.calls[0]?.[1]).toEqual({
      sessionId: SESSION,
      claimId: CLAIM,
      limit: 20,
    });
    expect(screen.getByText("Showing the sources of one claim.")).toBeTruthy();
  });

  it("appends the next page on Load more", async () => {
    const getResults = vi
      .fn()
      .mockReturnValueOnce(envelope([evidence(1)], "cursor-2"))
      .mockReturnValueOnce(envelope([evidence(2)], null));
    setup(getResults);
    await screen.findByText("Excerpt 1");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Excerpt 2");
    expect(screen.getByText("Excerpt 1")).toBeTruthy();
    expect(getResults.mock.calls[1]?.[1]).toEqual({
      sessionId: SESSION,
      limit: 20,
      cursor: "cursor-2",
    });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("shows stance by text, icon, and border, plus origin and a source link", async () => {
    setup(
      vi.fn(() =>
        envelope([
          evidence(1, { stance: "supports" }),
          evidence(2, { stance: "contradicts", excerptOrigin: "search_snippet" }),
        ]),
      ),
    );
    await screen.findByText("Excerpt 1");
    const supports = screen.getByText("Supports").closest("[data-stance]");
    const contradicts = screen.getByText("Contradicts").closest("[data-stance]");
    expect(supports?.getAttribute("data-icon")).not.toBe(contradicts?.getAttribute("data-icon"));
    expect(supports?.getAttribute("data-border")).not.toBe(
      contradicts?.getAttribute("data-border"),
    );
    expect(screen.getByText("Search snippet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Post 1" }).getAttribute("href")).toBe(
      "https://example.com/post-1",
    );
  });

  it("renders the excerpt as escaped text", async () => {
    setup(vi.fn(() => envelope([evidence(1, { excerpt: "<img src=x onerror=alert(1)>" })])));
    await screen.findByText("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows loading, empty, and error states", async () => {
    setup(vi.fn(() => envelope([])));
    expect(await screen.findByText("No evidence to show")).toBeTruthy();
    cleanup();
    const failing = vi.fn(() =>
      Promise.resolve({ ok: false as const, error: { kind: "network", message: "Network down." } }),
    );
    setup(failing);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    cleanup();
    setup(vi.fn(() => new Promise(() => undefined)));
    expect(screen.getByRole("status", { name: "Checking the research status" })).toBeTruthy();
  });
});

describe("stance marker contrast", () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../app/tokens.css"),
    "utf8",
  );
  const blocks = parseTokenBlocks(css);
  const themes = [blocks.light, { ...blocks.light, ...blocks.dark }];

  it("uses borders of at least 2 px that differ in style, at 3:1 in both Themes", () => {
    const { supports, contradicts } = STANCE_MARKERS;
    expect(supports.border).not.toBe(contradicts.border);
    expect(supports.icon).not.toBe(contradicts.icon);
    expect(supports.borderWidthPx).toBeGreaterThanOrEqual(2);
    expect(contradicts.borderWidthPx).toBeGreaterThanOrEqual(2);
    for (const tokens of themes) {
      for (const surface of ["--color-canvas", "--color-surface", "--color-surface-raised"]) {
        expect(
          contrastOf(resolveToken(tokens, "--color-kind-border"), resolveToken(tokens, surface)),
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
