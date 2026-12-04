// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Footer } from "./Footer";
import { NavBar } from "./NavBar";
import { SkipLink } from "./SkipLink";

const navigation = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-theme");
  window.localStorage.clear();
  document.body.replaceChildren();
});

beforeEach(() => {
  navigation.pathname = "/";
});

function renderShell() {
  return render(
    <>
      <SkipLink />
      <NavBar />
      <main id="main" tabIndex={-1}>
        <h1>Page</h1>
      </main>
      <Footer />
    </>,
  );
}

describe("shell navigation", () => {
  it("makes the skip link the first focusable element, targeting main", () => {
    const { container } = renderShell();
    const first = container.querySelector<HTMLElement>("a[href], button, input");
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(first).toBe(skip);
    expect(skip.getAttribute("href")).toBe("#main");
    expect(container.querySelector("main#main")).not.toBeNull();
  });

  it("exposes a Primary navigation landmark with the product links", () => {
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "Problem Hunter" }).getAttribute("href")).toBe(
      "/",
    );
    expect(within(nav).getByRole("link", { name: "Discover" }).getAttribute("href")).toBe(
      "/discover",
    );
    expect(within(nav).getByRole("link", { name: "Library" }).getAttribute("href")).toBe(
      "/library",
    );
    expect(within(nav).queryByRole("link", { name: "Discover a problem" })).toBeNull();
  });

  it("marks only the current route with aria-current=page", () => {
    navigation.pathname = "/library/abc";
    renderShell();
    expect(
      within(screen.getByRole("navigation", { name: "Primary" }))
        .getByRole("link", { name: "Library" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(screen.getByRole("navigation", { name: "Primary" }))
        .getByRole("link", { name: "Discover" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(
      within(screen.getByRole("navigation", { name: "Primary" }))
        .getByRole("link", { name: "Problem Hunter" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("marks the wordmark current on the home route", () => {
    renderShell();
    expect(
      within(screen.getByRole("navigation", { name: "Primary" }))
        .getByRole("link", { name: "Problem Hunter" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("opens the menu with aria-expanded and aria-controls, and Escape closes it and returns focus", () => {
    renderShell();
    const toggle = screen.getByRole("button", { name: "Open menu" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const panelId = toggle.getAttribute("aria-controls");
    expect(panelId).not.toBeNull();
    expect(document.getElementById(panelId as string)).not.toBeNull();

    fireEvent.click(toggle);
    const open = screen.getByRole("button", { name: "Close menu" });
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(panelId as string)?.getAttribute("data-open")).toBe("true");

    within(screen.getByRole("navigation", { name: "Primary" }))
      .getByRole("link", { name: "Discover" })
      .focus();
    fireEvent.keyDown(document, { key: "Escape" });
    const closed = screen.getByRole("button", { name: "Open menu" });
    expect(closed.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(closed);
  });

  it("renders the theme toggle inside the navigation and toggles the theme", () => {
    document.documentElement.setAttribute("data-theme", "light");
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    const buttons = within(nav)
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-controls") === null);
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("renders the authEntry slot inside the navigation", () => {
    render(<NavBar authEntry={<button type="button">Sign in</button>} />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("button", { name: "Sign in" })).toBeTruthy();
  });
});

describe("call to action inversion over dark sections", () => {
  it("sets data-over-dark on the nav while a dark section intersects the band", () => {
    let callback: IntersectionObserverCallback = () => {};
    const observed: Element[] = [];
    class FakeObserver {
      constructor(cb: IntersectionObserverCallback) {
        callback = cb;
      }
      observe(target: Element) {
        observed.push(target);
      }
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const darkSection = document.createElement("section");
    darkSection.setAttribute("data-surface", "dark");
    darkSection.id = "dark";
    document.body.replaceChildren(darkSection);
    render(<NavBar />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.getAttribute("data-over-dark")).toBeNull();
    expect(observed).toHaveLength(1);

    act(() => {
      callback(
        [{ isIntersecting: true, target: observed[0] } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    expect(nav.getAttribute("data-over-dark")).toBe("true");

    act(() => {
      callback(
        [{ isIntersecting: false, target: observed[0] } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    expect(nav.getAttribute("data-over-dark")).toBeNull();
  });
});

describe("footer", () => {
  it("states the product boundary inside a contentinfo landmark", () => {
    renderShell();
    const footer = screen.getByRole("contentinfo");
    expect(footer.textContent).toContain("does not guarantee business success");
    expect(footer.textContent).toContain("AI-generated content is labeled as such");
  });
});
