// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconButton } from "./IconButton";

afterEach(cleanup);

describe("IconButton", () => {
  it("names the button with the label and renders the icon decoratively", () => {
    render(<IconButton icon="moon" label="Switch to dark theme" />);
    const button = screen.getByRole("button", { name: "Switch to dark theme" });
    const icon = button.querySelector("[data-icon]");
    expect(icon?.getAttribute("data-icon")).toBe("moon");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("renders a tooltip with the same text as the name", () => {
    render(<IconButton icon="sun" label="Switch to light theme" />);
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toBe("Switch to light theme");
  });

  it("dismisses the tooltip on Escape without moving focus, and re-arms on blur", () => {
    render(<IconButton icon="sun" label="Go" />);
    const button = screen.getByRole("button", { name: "Go" });
    button.focus();
    fireEvent.keyDown(button, { key: "Escape" });
    expect(button.getAttribute("data-dismissed")).toBe("true");
    expect(document.activeElement).toBe(button);
    fireEvent.blur(button);
    expect(button.getAttribute("data-dismissed")).toBeNull();
  });

  it("keeps the label in the DOM for every label policy", () => {
    for (const policy of ["always", "tablet-up", "never"] as const) {
      const { unmount } = render(
        <IconButton icon="sign-in" label="Sign in" showLabelFrom={policy} />,
      );
      expect(screen.getByRole("button", { name: "Sign in" }).getAttribute("data-label-from")).toBe(
        policy,
      );
      unmount();
    }
  });

  it("forwards onClick, aria-expanded, and aria-controls", () => {
    const onClick = vi.fn();
    render(
      <IconButton
        icon="menu"
        label="Open menu"
        onClick={onClick}
        ariaExpanded={false}
        ariaControls="p"
      />,
    );
    const button = screen.getByRole("button", { name: "Open menu" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("p");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("styles a touch-target minimum size and clips (not hides) the label on narrow viewports", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "icon-button.css"),
      "utf8",
    );
    expect(css).toMatch(/min-width:\s*var\(--touch-target\)/);
    expect(css).toMatch(/min-height:\s*var\(--touch-target\)/);
    expect(css).toMatch(/max-width: 767px\)[\s\S]*tablet-up[\s\S]*clip/);
    expect(css).not.toMatch(/label\s*\{[^}]*display:\s*none/);
  });
});
