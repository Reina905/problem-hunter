import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): string => readFileSync(join(__dirname, relative), "utf8");
const landingCss = read("landing.css");
const globalsCss = read("../../app/globals.css");
const tokensCss = read("../../app/tokens.css");

function rules(css: string): { selector: string; body: string }[] {
  return Array.from(css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)).map(
    (match) => ({ selector: (match[1] ?? "").trim(), body: match[2] ?? "" }),
  );
}

const HERO_SELECTOR =
  /landing-hero|landing-eyebrow|landing-slogan|hero-word|landing-actions|landing-cta/;

describe("hero layout CSS", () => {
  const heroRules = [...rules(landingCss), ...rules(globalsCss)].filter((rule) =>
    HERO_SELECTOR.test(rule.selector),
  );

  it("finds the hero rules", () => {
    expect(heroRules.length).toBeGreaterThan(3);
  });

  it("uses no absolute or fixed positioning, negative margin, or negative offset", () => {
    for (const { selector, body } of heroRules) {
      expect(body, selector).not.toMatch(/position:\s*(absolute|fixed)/);
      expect(body, selector).not.toMatch(/margin[a-z-]*:[^;]*(^|[\s:])-\d/);
      expect(body, selector).not.toMatch(/(^|[;\s])(top|right|bottom|left|inset[a-z-]*):\s*-\d/);
    }
  });

  it("stacks the hero with a space-4 gap and nav-offset top padding", () => {
    const hero = heroRules.find((rule) => rule.selector === ".landing-hero");
    expect(hero?.body).toContain("gap: var(--space-4)");
    expect(hero?.body).toContain("padding-top: calc(var(--nav-offset) + var(--space-4))");
  });

  it("keeps the heading line-height token at 1.05 or more and wraps anywhere", () => {
    const token = /--leading-heading:\s*([\d.]+)/.exec(tokensCss);
    expect(Number(token?.[1])).toBeGreaterThanOrEqual(1.05);
    const heading = heroRules.find((rule) => rule.selector === ".landing-hero-heading");
    expect(heading?.body).toContain("line-height: var(--leading-heading)");
    expect(heading?.body).toContain("overflow-wrap: anywhere");
  });
});
