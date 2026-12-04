// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCT_LINKS } from "../../lib/product-links";
import { Footer } from "./Footer";
import { NavBar } from "./NavBar";

const navigation = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

beforeEach(() => {
  navigation.pathname = "/";
});
afterEach(cleanup);

describe("Site_Footer", () => {
  it("links Home, Discover, and Library inside the Footer navigation", () => {
    render(<Footer />);
    const nav = screen.getByRole("navigation", { name: "Footer" });
    expect(within(nav).getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
    expect(within(nav).getByRole("link", { name: "Discover" }).getAttribute("href")).toBe(
      "/discover",
    );
    expect(within(nav).getByRole("link", { name: "Library" }).getAttribute("href")).toBe(
      "/library",
    );
  });

  it("opens the repository constant in a new tab without opener access", () => {
    render(<Footer />);
    const link = screen.getByRole("link", { name: "Source code on GitHub" });
    expect(PRODUCT_LINKS.repository).toBe("https://github.com/Reina905/problem-hunter");
    expect(link.getAttribute("href")).toBe(PRODUCT_LINKS.repository);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")?.split(" ").sort()).toEqual(["noopener", "noreferrer"]);
  });

  it("shows the brand, slogan, and the product boundary statement", () => {
    render(<Footer />);
    const footer = screen.getByRole("contentinfo");
    expect(footer.textContent).toContain("Problem Hunter");
    expect(footer.textContent).toContain("Research the audience. Discover the pain.");
    expect(footer.textContent).toContain("does not guarantee business success");
    expect(footer.textContent).toContain("AI-generated content is labeled as such");
  });

  it("gives the two navigation landmarks distinct names", () => {
    render(
      <>
        <NavBar />
        <Footer />
      </>,
    );
    const names = screen.getAllByRole("navigation").map((n) => n.getAttribute("aria-label"));
    expect(names.sort()).toEqual(["Footer", "Primary"]);
  });

  it.each([
    ["/", "Home"],
    ["/discover", "Discover"],
    ["/library", "Library"],
    ["/research/abc", null],
  ])("marks the current page for %s", (pathname, current) => {
    navigation.pathname = pathname;
    render(<Footer />);
    const marked = screen
      .getAllByRole("link")
      .filter((a) => a.getAttribute("aria-current") === "page")
      .map((a) => a.textContent);
    expect(marked).toEqual(current === null ? [] : [current]);
  });

  it("contains no digit in its visible text", () => {
    render(<Footer />);
    expect(screen.getByRole("contentinfo").textContent).not.toMatch(/\d/);
  });
});
