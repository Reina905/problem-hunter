// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SourceLink } from "./SourceLink";

afterEach(cleanup);

const MARKUP = '<script>alert(1)</script><img src=x onerror="alert(1)"> **bold** [m](http://e.com)';

describe("SourceLink", () => {
  it("renders a safe anchor for https with noopener noreferrer and a full-URL description", () => {
    const { container } = render(
      <SourceLink url="https://example.com/a?b=1" sourceType="community" title="A thread" />,
    );
    const link = screen.getByRole("link", { name: "A thread" });
    expect(link.getAttribute("href")).toBe("https://example.com/a?b=1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("dir")).toBe("auto");
    expect(link.getAttribute("aria-describedby")).toBeTruthy();
    expect(link.getAttribute("href")).not.toBeNull();
    expect(container.textContent).toContain("example.com");
    expect(container.textContent).toContain("Community");
    expect(
      document.getElementById(link.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toContain("https://example.com/a?b=1");
  });

  it("accepts http and uses the host when the title is null", () => {
    render(<SourceLink url="http://example.org/x" sourceType="web" title={null} />);
    expect(screen.getByRole("link", { name: "example.org" })).toBeTruthy();
  });

  it("shows the punycode host for a non-ASCII domain", () => {
    const { container } = render(
      <SourceLink url="https://exаmple.com/" sourceType="web" title="Look-alike" />,
    );
    expect(container.textContent).toContain("xn--");
    expect(container.textContent).not.toContain("exаmple.com ·");
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "ftp://example.com/file",
    "//example.com",
    "not a url",
    "",
  ])("renders %j as plain text without a link", (url) => {
    const { container } = render(<SourceLink url={url} sourceType="web" title="T" />);
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("[href]")).toBeNull();
    expect(container.textContent).toContain(url);
  });

  it("renders markup in title and URL as inert text", () => {
    const { container, rerender } = render(
      <SourceLink url="https://example.com/" sourceType="reviews" title={MARKUP} />,
    );
    expect(container.querySelector("script, img")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(1);
    expect(container.querySelector("a")?.textContent).toBe(MARKUP);
    expect(container.querySelector("[onerror]")).toBeNull();

    rerender(<SourceLink url={MARKUP} sourceType="reviews" title={MARKUP} />);
    expect(container.querySelector("script, img, a")).toBeNull();
    expect(container.textContent).toContain(MARKUP);
  });
});
