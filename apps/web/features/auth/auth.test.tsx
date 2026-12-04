// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../lib/api-client";
import { makeHintStore, type HintStore } from "../../lib/hint-store";
import type { BrowserSupabase } from "../../lib/supabase-client";
import {
  AUTH_ERROR_MESSAGES,
  CONFIRMATION_REQUIRED_MESSAGE,
  classifyAuthError,
} from "./auth-errors";
import { AuthEntry } from "./AuthEntry";
import { AuthProvider, cleanAuthRedirectFromUrl } from "./AuthProvider";

type StateListener = (event: string, session: { access_token: string } | null) => void;

interface FakeSupabase {
  readonly client: BrowserSupabase;
  readonly emit: StateListener;
  readonly signUp: ReturnType<typeof vi.fn>;
  readonly signIn: ReturnType<typeof vi.fn>;
  readonly signOut: ReturnType<typeof vi.fn>;
  readonly setAuth: ReturnType<typeof vi.fn>;
}

function fakeSupabase(): FakeSupabase {
  let listener: StateListener = () => undefined;
  const signUp = vi.fn(() => Promise.resolve({ data: { session: null }, error: null }));
  const signIn = vi.fn(() => Promise.resolve({ data: {}, error: null }));
  const signOut = vi.fn(() => Promise.resolve({ error: null }));
  const setAuth = vi.fn();
  const client = {
    auth: {
      signUp,
      signInWithPassword: signIn,
      signOut,
      getSession: () => Promise.resolve({ data: { session: null } }),
      onAuthStateChange: (callback: StateListener) => {
        listener = callback;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
    realtime: { setAuth, channel: vi.fn(), removeChannel: vi.fn() },
  } as unknown as BrowserSupabase;
  return {
    client,
    emit: (event, session) => listener(event, session),
    signUp,
    signIn,
    signOut,
    setAuth,
  };
}

const SESSION_ID = "3f2b8c1e-6d4a-4b7e-9c10-5a1e2d3f4b5c";

function fakeApi(saveResearch: ApiClient["saveResearch"]) {
  const clearCredential = vi.fn(() => Promise.resolve({ ok: true as const, value: null }));
  return { api: { saveResearch, clearCredential } as unknown as ApiClient, clearCredential };
}

function memoryHints(): HintStore {
  return makeHintStore(null, () => 1_000);
}

let fake: FakeSupabase;

beforeEach(() => {
  fake = fakeSupabase();
});
afterEach(cleanup);

function renderAuth(hints: HintStore = memoryHints(), api: ApiClient = fakeApi(vi.fn()).api) {
  return render(
    <AuthProvider supabase={fake.client} api={api} hints={hints}>
      <AuthEntry />
    </AuthProvider>,
  );
}

async function openModal(): Promise<HTMLElement> {
  const opener = await screen.findByRole("button", { name: "Log in" });
  opener.focus();
  fireEvent.click(opener);
  return screen.findByRole("dialog");
}

function fill(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
}

describe("Auth_Modal dialog behavior", () => {
  it("is a modal dialog with an accessible name, closes on Escape, and returns focus", async () => {
    renderAuth();
    const opener = await screen.findByRole("button", { name: "Log in" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps Tab inside the dialog", async () => {
    renderAuth();
    const dialog = await openModal();
    const buttons = dialog.querySelectorAll("button");
    const last = buttons[buttons.length - 1] as HTMLElement;
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByLabelText("Email"));
  });
});

describe("Auth_Modal validation and errors", () => {
  it("shows fixed field messages that do not echo the values and sends no request", async () => {
    renderAuth();
    await openModal();
    fill("not-an-email-SECRET", "short");
    fireEvent.submit(screen.getByLabelText("Email").closest("form") as HTMLFormElement);
    expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
    expect(screen.getByText("Use a password of at least 8 characters.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("SECRET");
    expect(fake.signIn).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "invalid_credentials", message: "SERVER-TEXT" }, "invalid_credentials"],
    [{ code: "user_already_exists", message: "SERVER-TEXT" }, "account_exists"],
    [{ code: "weak_password", message: "SERVER-TEXT" }, "weak_password"],
    [{ name: "AuthRetryableFetchError", status: 0, message: "SERVER-TEXT" }, "network"],
    [{ code: "unexpected_failure", message: "SERVER-TEXT" }, "other"],
  ] as const)("maps %j to a fixed message without server text", async (serverError, category) => {
    expect(classifyAuthError(serverError)).toBe(category);
    fake.signIn.mockResolvedValueOnce({ data: {}, error: serverError });
    renderAuth();
    await openModal();
    fill("person@example.com", "long-enough-password");
    fireEvent.submit(screen.getByLabelText("Email").closest("form") as HTMLFormElement);
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      AUTH_ERROR_MESSAGES[category],
    );
    expect(document.body.textContent).not.toContain("SERVER-TEXT");
  });

  it("tells the visitor to confirm the email when sign-up returns no session", async () => {
    renderAuth();
    await openModal();
    fireEvent.click(screen.getByRole("button", { name: "Create an account instead" }));
    fill("person@example.com", "long-enough-password-1");
    fireEvent.submit(screen.getByLabelText("Email").closest("form") as HTMLFormElement);
    expect(await screen.findByText(CONFIRMATION_REQUIRED_MESSAGE)).toBeTruthy();
    const call = fake.signUp.mock.calls[0] as unknown as [{ options: { emailRedirectTo: string } }];
    expect(call[0].options.emailRedirectTo).toBe(`${window.location.origin}/`);
  });
});

describe("Pending_Save continuation", () => {
  it("completes the save once on SIGNED_IN and removes the Pending_Save", async () => {
    const hints = memoryHints();
    hints.record({
      sessionId: SESSION_ID,
      kind: "anonymous",
      anonymousExpiresAt: "2999-01-01T00:00:00Z",
      recordedAt: 1,
    });
    hints.setPendingSave(SESSION_ID);
    const saveResearch = vi.fn(() => Promise.resolve({ ok: true as const, value: {} }));
    const { api, clearCredential } = fakeApi(saveResearch as unknown as ApiClient["saveResearch"]);
    renderAuth(hints, api);
    await screen.findByRole("button", { name: "Log in" });

    act(() => fake.emit("SIGNED_IN", { access_token: "t" }));
    act(() => fake.emit("SIGNED_IN", { access_token: "t" }));
    await waitFor(() => expect(hints.getPendingSave()).toBeNull());
    expect(saveResearch).toHaveBeenCalledTimes(1);
    expect(hints.get(SESSION_ID)?.kind).toBe("user");
    expect(clearCredential).toHaveBeenCalledTimes(1);
  });

  it("keeps the Pending_Save when the save fails with an authentication error", async () => {
    const hints = memoryHints();
    hints.setPendingSave(SESSION_ID);
    const saveResearch = vi.fn(() =>
      Promise.resolve({ ok: false as const, error: { kind: "authentication", message: "x" } }),
    );
    renderAuth(hints, fakeApi(saveResearch as unknown as ApiClient["saveResearch"]).api);
    await screen.findByRole("button", { name: "Log in" });
    act(() => fake.emit("SIGNED_IN", { access_token: "t" }));
    await waitFor(() => expect(saveResearch).toHaveBeenCalledTimes(1));
    expect(hints.getPendingSave()?.sessionId).toBe(SESSION_ID);
  });
});

describe("session events", () => {
  it("updates the Realtime token on TOKEN_REFRESHED", async () => {
    renderAuth();
    await screen.findByRole("button", { name: "Log in" });
    act(() => fake.emit("TOKEN_REFRESHED", { access_token: "fresh" }));
    expect(fake.setAuth).toHaveBeenCalledWith("fresh");
  });

  it("sign-out leaves hints and the Pending_Save unchanged and shows the signed-out entry", async () => {
    const hints = memoryHints();
    hints.record({ sessionId: SESSION_ID, kind: "user", recordedAt: 1 });
    hints.setPendingSave(SESSION_ID);
    renderAuth(hints);
    await screen.findByRole("button", { name: "Log in" });
    act(() => fake.emit("SIGNED_IN", { access_token: "t" }));
    const signOut = await screen.findByRole("button", { name: "Sign out" });
    fireEvent.click(signOut);
    // A warning comes first; nothing is signed out until the user confirms.
    const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
    expect(fake.signOut).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(fake.signOut).toHaveBeenCalledTimes(1));
    act(() => fake.emit("SIGNED_OUT", null));
    expect(await screen.findByRole("button", { name: "Log in" })).toBeTruthy();
    expect(fake.setAuth).toHaveBeenCalledWith(null);
    expect(hints.get(SESSION_ID)?.kind).toBe("user");
  });
});

describe("sign-out warning", () => {
  it("keeps the user signed in when the warning is dismissed", async () => {
    renderAuth(memoryHints());
    await screen.findByRole("button", { name: "Log in" });
    act(() => fake.emit("SIGNED_IN", { access_token: "t" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign out?" });
    expect(within(dialog).getByText(/saved research stays in your library/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Stay signed in" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.signOut).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });
});

describe("redirect cleanup", () => {
  it("removes code, error parameters, and the fragment but keeps other parameters", () => {
    const replaceState = vi.fn();
    cleanAuthRedirectFromUrl(
      {
        pathname: "/results",
        search: "?code=abc&error=x&error_code=y&error_description=z&keep=1",
        hash: "#access_token=t",
      },
      { replaceState, state: null },
    );
    expect(replaceState).toHaveBeenCalledWith(null, "", "/results?keep=1");
  });

  it("does nothing for a clean address", () => {
    const replaceState = vi.fn();
    cleanAuthRedirectFromUrl(
      { pathname: "/", search: "", hash: "" },
      { replaceState, state: null },
    );
    expect(replaceState).not.toHaveBeenCalled();
  });
});
