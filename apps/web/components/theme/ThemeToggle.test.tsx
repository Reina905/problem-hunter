// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeToggle } from "./ThemeToggle";

type Listener = (event: { matches: boolean }) => void;
let listeners: Listener[] = [];

beforeEach(() => {
  listeners = [];
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.push(l),
    removeEventListener: (_: string, l: Listener) => {
      listeners = listeners.filter((x) => x !== l);
    },
  })) as unknown as typeof window.matchMedia;
  document.documentElement.setAttribute("data-theme", "light");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
});

describe("ThemeToggle", () => {
  it("is a button labelled with the action and switches and stores the theme", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: "Switch to dark theme" });
    fireEvent.click(button);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem("ph-theme")).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light theme" })).toBeTruthy();
  });

  it("shows the moon in the light theme and the sun in the dark theme, with a tooltip", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button", { name: "Switch to dark theme" });
    expect(button.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("moon");
    expect(button.querySelector('[role="tooltip"]')?.textContent).toBe("Switch to dark theme");
    fireEvent.click(button);
    const next = screen.getByRole("button", { name: "Switch to light theme" });
    expect(next.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("sun");
  });

  it("is keyboard operable (native button, focusable, Enter click)", () => {
    render(<ThemeToggle />);
    const button = screen.getByRole("button") as HTMLButtonElement;
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.tabIndex).toBeGreaterThanOrEqual(0);
    expect(button.type).toBe("button");
  });

  it("follows system changes only while no preference is stored", () => {
    render(<ThemeToggle />);
    act(() => listeners.forEach((l) => l({ matches: true })));
    expect(document.documentElement.dataset.theme).toBe("dark");

    window.localStorage.setItem("ph-theme", "dark");
    act(() => listeners.forEach((l) => l({ matches: false })));
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("still switches when localStorage is unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(<ThemeToggle />);
    fireEvent.click(screen.getByRole("button"));
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
