// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "@problem-hunter/contracts";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";

const auth = vi.hoisted(() => ({
  status: "signed_in" as string,
  signedIn: true,
  openAuthModal: vi.fn(),
  getAccessToken: () => Promise.resolve(null),
}));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));

import { LibraryPage } from "./LibraryPage";

function session(n: number, overrides: Partial<SessionView> = {}): SessionView {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return {
    id,
    status: "completed",
    configuration: {
      audience: `Audience ${n}`,
      region: "Chile",
      industry: "Retail",
      languages: ["es", "en"],
    },
    scope: "standard",
    isSaved: true,
    createdAt: "2025-03-04T10:00:00.000Z",
    updatedAt: "2025-03-04T11:00:00.000Z",
    ...overrides,
  };
}

const ok = (items: SessionView[], nextCursor: string | null = null) =>
  Promise.resolve({ ok: true as const, value: { items, nextCursor } });

function setup(listLibrary: ReturnType<typeof vi.fn>, deleteResearch = vi.fn()) {
  const api = { listLibrary, deleteResearch } as unknown as ApiClient;
  render(<LibraryPage api={api} hints={{} as HintStore} />);
}

afterEach(() => {
  cleanup();
  auth.status = "signed_in";
  auth.signedIn = true;
  auth.openAuthModal.mockClear();
});

describe("LibraryPage", () => {
  it("signed out: shows a sign-in prompt and sends no request", () => {
    auth.status = "signed_out";
    auth.signedIn = false;
    const listLibrary = vi.fn();
    setup(listLibrary);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(auth.openAuthModal).toHaveBeenCalledWith("signin");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(listLibrary).not.toHaveBeenCalled();
  });

  it("shows loading, then entries with all fields and no rename", async () => {
    const listLibrary = vi.fn().mockReturnValue(ok([session(1), session(2, { isSaved: false })]));
    setup(listLibrary);
    expect(screen.getByRole("status", { name: "Loading your research" })).toBeTruthy();
    const link = await screen.findByRole("link", { name: "Audience 1" });
    expect(link.getAttribute("href")).toBe("/research/00000000-0000-4000-8000-000000000001");
    const entry = link.closest("li") as HTMLElement;
    for (const text of ["Chile", "Retail", "es, en", "Research completed", "2025-03-04"]) {
      expect(within(entry).getByText(text)).toBeTruthy();
    }
    expect(within(entry).getAllByText("Saved")).toHaveLength(2);
    expect(screen.getByText("Not saved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /rename/i })).toBeNull();
    expect(listLibrary).toHaveBeenCalledWith({ limit: 12, saved: true }, expect.anything());
  });

  it("deletes a finished research only after the warning is confirmed", async () => {
    const deleteResearch = vi.fn().mockResolvedValue({
      ok: true,
      value: { deleted: true, sessionId: session(1).id },
    });
    setup(vi.fn().mockReturnValue(ok([session(1), session(2)])), deleteResearch);
    fireEvent.click(await screen.findByRole("button", { name: "Delete research: Audience 1" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this research?" });
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();
    expect(deleteResearch).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Audience 1" })).toBeNull());
    expect(deleteResearch).toHaveBeenCalledExactlyOnceWith(session(1).id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "Audience 2" })).toBeTruthy();
  });

  it("keeps the research when the warning is dismissed, and shows a failed delete", async () => {
    const deleteResearch = vi
      .fn()
      .mockResolvedValue({ ok: false, error: { kind: "server", message: "Try again later." } });
    setup(vi.fn().mockReturnValue(ok([session(1)])), deleteResearch);
    fireEvent.click(await screen.findByRole("button", { name: "Delete research: Audience 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleteResearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete research: Audience 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Try again later.");
    expect(screen.getByRole("link", { name: "Audience 1" })).toBeTruthy();
  });

  it("offers no delete for a research that is still running", async () => {
    setup(vi.fn().mockReturnValue(ok([session(1, { status: "market_research" })])));
    await screen.findByRole("link", { name: "Audience 1" });
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("tablist: Saved is the default; switching requests all research", async () => {
    const listLibrary = vi
      .fn()
      .mockReturnValueOnce(ok([session(1)]))
      .mockReturnValueOnce(ok([session(2)]));
    setup(listLibrary);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Saved", "All research"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("link", { name: "Audience 1" });
    fireEvent.click(screen.getByRole("tab", { name: "All research" }));
    await screen.findByRole("link", { name: "Audience 2" });
    expect(screen.queryByRole("link", { name: "Audience 1" })).toBeNull();
    expect(listLibrary).toHaveBeenLastCalledWith({ limit: 12 }, expect.anything());
  });

  it("Load more appends the next page and disappears without a cursor", async () => {
    const listLibrary = vi
      .fn()
      .mockReturnValueOnce(ok([session(1)], "cur1"))
      .mockReturnValueOnce(ok([session(2)], null));
    setup(listLibrary);
    await screen.findByRole("link", { name: "Audience 1" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByRole("link", { name: "Audience 2" });
    expect(screen.getByRole("link", { name: "Audience 1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(listLibrary).toHaveBeenLastCalledWith(
      { limit: 12, cursor: "cur1", saved: true },
      undefined,
    );
  });

  it("empty state links to Discover", async () => {
    setup(vi.fn().mockReturnValue(ok([])));
    expect(await screen.findByText("No saved research yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Discover a problem" }).getAttribute("href")).toBe(
      "/discover",
    );
  });

  it("error state retries with one request per activation", async () => {
    const listLibrary = vi
      .fn()
      .mockReturnValueOnce(
        Promise.resolve({ ok: false, error: { kind: "network", message: "offline" } }),
      )
      .mockReturnValueOnce(ok([session(1)]));
    setup(listLibrary);
    await screen.findByRole("alert");
    expect(listLibrary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Audience 1" })).toBeTruthy());
    expect(listLibrary).toHaveBeenCalledTimes(2);
  });
});
