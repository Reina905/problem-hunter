// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AssemblyLine, type AssemblyLineModule } from "./AssemblyLine";

afterEach(cleanup);

const MODULES: readonly AssemblyLineModule[] = [
  { key: "a", label: "Texto uno", glyph: "community", state: "done" },
  { key: "b", label: "Texto dos", glyph: "stage", state: "active" },
  { key: "c", label: "Texto tres", glyph: "result", state: "failed" },
  { key: "d", label: "Texto cuatro", glyph: "code", state: "idle" },
];

describe("AssemblyLine", () => {
  it("maps each module state and caller-supplied label to the rendered module", () => {
    const { container } = render(<AssemblyLine modules={MODULES} variant="progress" decorative />);
    const svg = container.querySelector("svg.assembly-svg-horizontal");
    const rendered = Array.from(svg?.querySelectorAll(".assembly-module") ?? []).map((node) => [
      node.getAttribute("data-state"),
      node.getAttribute("data-label"),
      node.querySelector("title")?.textContent,
    ]);
    expect(rendered).toEqual([
      ["done", "Texto uno", "Texto uno"],
      ["active", "Texto dos", "Texto dos"],
      ["failed", "Texto tres", "Texto tres"],
      ["idle", "Texto cuatro", "Texto cuatro"],
    ]);
    expect(svg?.querySelectorAll(".assembly-fail-mark")).toHaveLength(1);
  });

  it("draws the seam up to the last done module", () => {
    const { container } = render(
      <AssemblyLine modules={MODULES} variant="hero" decorative={false} />,
    );
    const seam = container.querySelector(".assembly-seam");
    expect(seam?.getAttribute("data-progress")).toBe("0");
    const done = MODULES.map((m, i) => (i < 3 ? { ...m, state: "done" as const } : m));
    cleanup();
    const full = render(<AssemblyLine modules={done} variant="hero" decorative />);
    expect(
      Number(full.container.querySelector(".assembly-seam")?.getAttribute("data-progress")),
    ).toBeCloseTo(2 / 3);
  });

  it("marks the wrapper and every SVG aria-hidden", () => {
    const { container } = render(
      <AssemblyLine modules={MODULES} variant="compact" decorative={false} />,
    );
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    const svgs = container.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    svgs.forEach((svg) => expect(svg.getAttribute("aria-hidden")).toBe("true"));
  });

  it("renders no seam for a single module", () => {
    const { container } = render(
      <AssemblyLine modules={[MODULES[0]!]} variant="compact" decorative />,
    );
    expect(container.querySelector(".assembly-seam")).toBeNull();
  });

  it("removes seam transitions and animations under reduced motion", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "assembly-line.css"),
      "utf8",
    );
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toContain(".assembly-seam");
    expect(block).toMatch(/animation:\s*none\s*!important/);
    expect(block).toMatch(/transition:\s*none\s*!important/);
  });
});
