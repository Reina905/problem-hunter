// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENTS, PRINCIPLE, SLOGAN } from "./landing-content";
import { LandingPage } from "./LandingPage";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

describe("LandingPage", () => {
  it("contains the slogan, the principle, and a single h1", () => {
    const { container } = render(<LandingPage />);
    const text = container.textContent ?? "";
    expect(text).toContain(SLOGAN);
    expect(container.querySelector("h1")?.textContent?.replace(/\u00a0/g, " ")).toContain(
      PRINCIPLE,
    );
    expect(container.querySelectorAll("h1")).toHaveLength(1);
  });

  it("keeps the wordmark outside the heading, in the same hero stack as heading, slogan, and action", () => {
    const { container } = render(<LandingPage />);
    const hero = container.querySelector(".landing-hero");
    const wordmark = hero?.querySelector("#landing-hero-title");
    expect(wordmark?.textContent).toBe("Problem Hunter");
    expect(wordmark?.closest("h1")).toBeNull();
    expect(Array.from(hero?.children ?? []).map((node) => node.className)).toEqual([
      "landing-eyebrow",
      "landing-hero-heading",
      "landing-slogan",
      "landing-subslogan",
      "landing-actions",
    ]);
    expect(hero?.querySelectorAll(".hero-word").length).toBe(PRINCIPLE.split(" ").length);
  });

  it("lists the four agents with the sources they read", () => {
    const { container } = render(<LandingPage />);
    expect(container.querySelectorAll("ol.landing-agents > li")).toHaveLength(4);
    const text = container.textContent ?? "";
    for (const name of [
      "Pain Hunter",
      "Market Hunter",
      "Opportunity Architect",
      "Evidence Auditor",
    ]) {
      expect(text).toContain(name);
    }
    expect(AGENTS).toHaveLength(4);
  });

  it("states that it does not guarantee business success", () => {
    const { container } = render(<LandingPage />);
    expect(container.textContent).toContain("does not guarantee business success");
  });

  it("presents no digits as statistics", () => {
    const { container } = render(<LandingPage />);
    expect(container.textContent?.replace(/G2/g, "").match(/\d/g) ?? []).toEqual([]);
  });

  it("hides every illustration from assistive technology or gives it a text alternative", () => {
    const { container } = render(<LandingPage />);
    const illustrations = container.querySelectorAll("svg, img");
    expect(illustrations.length).toBeGreaterThan(0);
    for (const node of Array.from(illustrations)) {
      const hidden = node.closest("[aria-hidden='true']") !== null;
      const alt =
        node.tagName === "IMG"
          ? (node.getAttribute("alt") ?? "").trim() !== ""
          : node.getAttribute("aria-label") !== null || node.querySelector("title") !== null;
      expect(hidden || alt).toBe(true);
    }
  });

  it("renders content without reveal classes before any script runs", () => {
    const html = renderToString(<LandingPage />);
    expect(html).not.toMatch(/reveal-(armed|in)/);
    expect(html).toContain("Problem Hunter is here to help");
  });
});
