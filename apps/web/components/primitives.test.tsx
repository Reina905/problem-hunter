// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./dialog/Dialog";
import { Icon, ICON_IDS } from "./icons/Icon";
import { LiveRegion } from "./live-region/LiveRegion";
import { ViewState } from "./view-state/ViewState";
import { CLIENT_ERROR_MESSAGES, type ClientError } from "../lib/client-error";

afterEach(cleanup);

function Harness({ onClose = () => {} }: { readonly onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <Dialog
        open={open}
        title="Details"
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      >
        <a href="/a">First</a>
        <input aria-label="Middle" />
      </Dialog>
    </>
  );
}

describe("Dialog", () => {
  it("renders nothing while closed and a labelled modal dialog when open", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByText("Opener"));
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
  });

  it("moves focus to the first focusable element on open", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Opener"));
    expect(document.activeElement).toBe(screen.getByText("First"));
  });

  it("wraps Tab from the last element to the first and Shift+Tab back", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("Opener"));
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("First"));
    fireEvent.keyDown(document.activeElement as Element, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
  });

  it("closes on Escape and returns focus to the opener", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByText("Opener");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes through the Close button", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByText("Opener"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ViewState", () => {
  it("loading is a busy status region with an accessible name", () => {
    render(<ViewState state="loading" label="Loading results" />);
    const region = screen.getByRole("status", { name: "Loading results" });
    expect(region.getAttribute("aria-busy")).toBe("true");
  });

  it("empty and unavailable render a heading, explanation, and next-step link", () => {
    const { unmount } = render(
      <ViewState
        state="empty"
        title="Nothing yet"
        explanation="No items."
        next={{ label: "Start", href: "/discover" }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Nothing yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start" }).getAttribute("href")).toBe("/discover");
    unmount();
    render(<ViewState state="unavailable" title="Unavailable" explanation="Later." />);
    expect(screen.getByRole("heading", { name: "Unavailable" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("error is an alert and calls the retry callback once per activation", () => {
    const onRetry = vi.fn();
    const error: ClientError = { kind: "server", message: CLIENT_ERROR_MESSAGES.server };
    render(<ViewState state="error" error={error} onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toContain(CLIENT_ERROR_MESSAGES.server);
    const retry = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("not_found and authentication show the same message and navigation links", () => {
    const texts = (["not_found", "authentication"] as const).map((kind) => {
      const { container, unmount } = render(
        <ViewState
          state="error"
          error={{ kind, message: CLIENT_ERROR_MESSAGES[kind] }}
          onRetry={() => {}}
        />,
      );
      const text = container.textContent;
      expect(screen.getByRole("link", { name: "Go to Home" })).toBeTruthy();
      unmount();
      return text;
    });
    expect(texts[0]).toBe(texts[1]);
  });
});

describe("LiveRegion", () => {
  it("is a polite status region by default", () => {
    render(<LiveRegion message="Saved" />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("Saved");
  });

  it("is an assertive alert when requested, and stays mounted when empty", () => {
    const { rerender } = render(<LiveRegion message="" politeness="assertive" />);
    const region = screen.getByRole("alert");
    expect(region.getAttribute("aria-live")).toBe("assertive");
    expect(region.textContent).toBe("");
    rerender(<LiveRegion message="Invalid" politeness="assertive" />);
    expect(screen.getByRole("alert")).toBe(region);
    expect(region.textContent).toBe("Invalid");
  });
});

describe("Icon", () => {
  it("is hidden from assistive technology unless it has a title", () => {
    const { container, rerender } = render(<Icon id="menu" />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    rerender(<Icon id="menu" title="Menu" />);
    expect(screen.getByRole("img", { name: "Menu" })).toBeTruthy();
  });

  it("renders every id as an svg with shape content", () => {
    for (const id of ICON_IDS) {
      const { container, unmount } = render(<Icon id={id} />);
      expect(container.querySelector(`svg[data-icon="${id}"]`)?.children.length).toBeGreaterThan(0);
      unmount();
    }
  });
});
