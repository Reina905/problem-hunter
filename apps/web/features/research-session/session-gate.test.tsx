// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHintStore } from "../../lib/hint-store.ts";
import { useLeaveConfirmation } from "../../hooks/use-leave-confirmation.ts";
import { AnonymousExpiryNotice } from "./AnonymousExpiryNotice.tsx";
import { SessionGate } from "./SessionGate.tsx";
import { clearRememberedIdentities } from "./session-identity.ts";

const SESSION = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const NOW = Date.parse("2026-01-01T00:00:00.000Z");
const IN_90_MIN = new Date(NOW + 90 * 60_000).toISOString();

function statusResponse(status: string, isSaved = false) {
  return { ok: true as const, value: { session: { id: SESSION, status, isSaved } } };
}

function anonymousHints() {
  const hints = makeHintStore(null, () => NOW);
  hints.record({
    sessionId: SESSION,
    kind: "anonymous",
    anonymousExpiresAt: IN_90_MIN,
    recordedAt: NOW,
  });
  return hints;
}

afterEach(() => {
  cleanup();
  clearRememberedIdentities();
});

describe("SessionGate", () => {
  it("shows the in-progress notice with a link and no data while the session is active", async () => {
    const getStatus = vi.fn().mockResolvedValue(statusResponse("pain_discovery"));
    render(
      <SessionGate
        sessionId={SESSION}
        api={{ getStatus } as never}
        hints={makeHintStore(null, () => NOW)}
      >
        <p>explorer data</p>
      </SessionGate>,
    );
    await screen.findByRole("heading", { name: "Research in progress" });
    expect(screen.queryByText("explorer data")).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).toBe(`/research/${SESSION}`);
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it("renders the children once for a terminal session", async () => {
    const getStatus = vi.fn().mockResolvedValue(statusResponse("completed"));
    render(
      <SessionGate
        sessionId={SESSION}
        api={{ getStatus } as never}
        hints={makeHintStore(null, () => NOW)}
      >
        <p>explorer data</p>
      </SessionGate>,
    );
    await screen.findByText("explorer data");
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it("shows the loading state first and the error state for a failed read", async () => {
    const getStatus = vi.fn().mockResolvedValue({
      ok: false,
      error: { kind: "server", message: "Something went wrong on our side. Try again later." },
    });
    render(
      <SessionGate
        sessionId={SESSION}
        api={{ getStatus } as never}
        hints={makeHintStore(null, () => NOW)}
      >
        <p>explorer data</p>
      </SessionGate>,
    );
    expect(screen.getByRole("status", { busy: true })).toBeTruthy();
    await screen.findByRole("alert");
    expect(screen.queryByText("explorer data")).toBeNull();
  });

  it("shows the expiry notice above the children for an anonymous unsaved session", async () => {
    const getStatus = vi.fn().mockResolvedValue(statusResponse("completed"));
    render(
      <SessionGate sessionId={SESSION} api={{ getStatus } as never} hints={anonymousHints()}>
        <p>explorer data</p>
      </SessionGate>,
    );
    await screen.findByText("explorer data");
    await waitFor(() => expect(screen.getByLabelText("Research retention")).toBeTruthy());
  });
});

describe("AnonymousExpiryNotice", () => {
  const hint = {
    sessionId: SESSION,
    kind: "anonymous" as const,
    anonymousExpiresAt: IN_90_MIN,
    recordedAt: NOW,
  };

  it("states the remaining time, the loss, and both ways to keep the research", () => {
    render(<AnonymousExpiryNotice hint={hint} isSaved={false} now={NOW} />);
    const text = screen.getByLabelText("Research retention").textContent ?? "";
    expect(text).toContain("1 hour");
    expect(text).toContain("lost unless you save it");
    expect(text).toContain("creating an account");
    expect(text).toContain("downloading the opportunity file");
  });

  it("renders nothing for a saved session, a user hint, or no hint", () => {
    const saved = render(<AnonymousExpiryNotice hint={hint} isSaved now={NOW} />);
    expect(saved.container.textContent).toBe("");
    saved.unmount();
    const user = render(
      <AnonymousExpiryNotice
        hint={{ sessionId: SESSION, kind: "user", recordedAt: NOW }}
        isSaved={false}
      />,
    );
    expect(user.container.textContent).toBe("");
    user.unmount();
    const none = render(<AnonymousExpiryNotice hint={null} isSaved={false} />);
    expect(none.container.textContent).toBe("");
  });
});

describe("useLeaveConfirmation", () => {
  function Probe({ active }: { readonly active: boolean }) {
    useLeaveConfirmation(active);
    return null;
  }

  it("requests the browser confirmation only while active", () => {
    const { rerender } = render(<Probe active />);
    const active = new Event("beforeunload", { cancelable: true });
    act(() => void window.dispatchEvent(active));
    expect(active.defaultPrevented).toBe(true);

    rerender(<Probe active={false} />);
    const inactive = new Event("beforeunload", { cancelable: true });
    act(() => void window.dispatchEvent(inactive));
    expect(inactive.defaultPrevented).toBe(false);
  });
});
