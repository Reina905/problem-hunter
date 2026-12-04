// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../lib/api-client";
import type { HintStore } from "../../lib/hint-store";

const auth = vi.hoisted(() => ({ signedIn: false, openAuthModal: vi.fn() }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("../../lib/download", () => ({ saveDownload: vi.fn() }));

import { SaveAction } from "./SaveAction";

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";

function setup() {
  const saveResearch = vi.fn().mockResolvedValue({ ok: true, value: {} });
  const downloadOpportunityFile = vi
    .fn()
    .mockResolvedValue({ ok: false, error: { kind: "server", message: "m" } });
  const api = {
    saveResearch,
    downloadOpportunityFile,
    clearCredential: vi.fn(),
  } as unknown as ApiClient;
  const hints = {
    get: vi.fn(() => null),
    record: vi.fn(),
    convertToUser: vi.fn(() => ({ lastAnonymousRemoved: false })),
    clearPendingSave: vi.fn(),
    setPendingSave: vi.fn(),
    delete: vi.fn(),
  } as unknown as HintStore;
  render(<SaveAction api={api} hints={hints} sessionId={S} opportunityId={O} identity="user" />);
  return { saveResearch, downloadOpportunityFile, hints };
}

afterEach(() => {
  cleanup();
  auth.signedIn = false;
  auth.openAuthModal.mockClear();
});

describe("SaveAction", () => {
  it("signed in: one research-save, then 'Saved' announced politely", async () => {
    auth.signedIn = true;
    const { saveResearch } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(saveResearch).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Saved" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("visitor: opens the two-choice dialog and sends no save request", () => {
    const { saveResearch } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Create an account to keep this research" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Download the opportunity file without an account" }),
    ).toBeTruthy();
    expect(saveResearch).not.toHaveBeenCalled();
  });

  it("create account: stores the Pending_Save and opens the Auth_Modal", () => {
    const { hints } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Create an account to keep this research" }),
    );
    expect(hints.setPendingSave).toHaveBeenCalledWith(S);
    expect(auth.openAuthModal).toHaveBeenCalledWith("signup");
  });

  it("download choice: performs the opportunity file export without an account", async () => {
    const { downloadOpportunityFile } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Download the opportunity file without an account" }),
    );
    await waitFor(() => expect(downloadOpportunityFile).toHaveBeenCalledWith(S, O, "user"));
  });
});
