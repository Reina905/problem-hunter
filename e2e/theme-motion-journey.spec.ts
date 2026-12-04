/**
 * Theme and reduced-motion journeys (Requirements 35.6, 35.7, 3.6, 3.7, 3.9, 5.4, 37.7):
 * no flash of the wrong Theme on first paint, a persisted explicit choice, system changes
 * followed only without a stored choice, and a journey under `prefers-reduced-motion: reduce`
 * that shows final states with no animated position or scale change.
 */
import type { Page } from "@playwright/test";
import { expect, test, THEMES, type ThemeName } from "./support/theme.ts";
import { chooseLanguages, fillRegion } from "./support/discover-form.ts";

const BACKEND_ORIGIN = `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`;
const THEME_KEY = "ph-theme";

/** Records every value `data-theme` takes from the first moment a script can run. */
async function recordThemeHistory(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __themeHistory: Array<string | null> };
    w.__themeHistory = [];
    const push = () => w.__themeHistory.push(document.documentElement.getAttribute("data-theme"));
    // The init script can run before <html> exists, so observe the document itself.
    new MutationObserver((records) => {
      if (records.some((record) => record.type === "attributes")) push();
    }).observe(document, { attributes: true, attributeFilter: ["data-theme"], subtree: true });
    // Also sample the value when the first paint is reported.
    new PerformanceObserver((list) => {
      if (list.getEntriesByName("first-paint").length > 0) push();
    }).observe({ type: "paint", buffered: true });
  });
}

async function themeHistory(page: Page): Promise<Array<string | null>> {
  return page.evaluate(
    () => (window as unknown as { __themeHistory: Array<string | null> }).__themeHistory,
  );
}

const appliedTheme = (page: Page) => page.locator("html").getAttribute("data-theme");
const toggle = (page: Page) => page.getByRole("button", { name: /Switch to (dark|light) theme/ });

for (const theme of THEMES) {
  test.describe(`first paint (${theme} system preference)`, () => {
    test.use({ theme });

    test("applies the system Theme before first paint without ever showing the other one", async ({
      page,
    }) => {
      await recordThemeHistory(page);
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const history = await themeHistory(page);
      // Only the expected value was ever present; the attribute was never absent at a paint.
      expect(history.every((value) => value === theme)).toBe(true);
      expect(history.length).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe(theme);
    });

    test("a stored explicit choice wins over the system preference on first paint", async ({
      page,
    }) => {
      const stored: ThemeName = theme === "light" ? "dark" : "light";
      await page.addInitScript(
        ([key, value]) => window.localStorage.setItem(key as string, value as string),
        [THEME_KEY, stored],
      );
      await recordThemeHistory(page);
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", stored);
      const history = await themeHistory(page);
      expect(history.length).toBeGreaterThan(0);
      expect(history.every((value) => value === stored)).toBe(true);
    });
  });
}

test.describe("theme persistence and system changes", () => {
  test.use({ theme: "light" });

  test("an explicit choice persists across reloads and navigation", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await page.evaluate((key) => window.localStorage.getItem(key), THEME_KEY)).toBe("dark");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.goto("/discover");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Toggling back is persisted too.
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("follows system changes while no choice is stored", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate((key) => window.localStorage.getItem(key), THEME_KEY)).toBeNull();

    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => appliedTheme(page)).toBe("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => appliedTheme(page)).toBe("light");
    // Following the system does not store a choice.
    expect(await page.evaluate((key) => window.localStorage.getItem(key), THEME_KEY)).toBeNull();
  });

  test("ignores system changes once a choice is stored", async ({ page }) => {
    await page.goto("/");
    await toggle(page).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    // Allow any (incorrect) listener to run before asserting that nothing changed.
    await page.waitForTimeout(300);
    expect(await appliedTheme(page)).toBe("dark");
  });
});

test.describe("reduced motion", () => {
  test.use({ theme: "light" });

  test("shows final states with no animated position or scale change", async ({
    page,
    request,
  }) => {
    expect((await request.post(`${BACKEND_ORIGIN}/__control/reset`)).ok()).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });

    /** Animations that move or scale an element; opacity and color changes are permitted. */
    const movingAnimations = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter((animation) => {
            const effect = animation.effect as KeyframeEffect | null;
            if (!effect || typeof effect.getKeyframes !== "function") return false;
            return effect
              .getKeyframes()
              .some((frame) =>
                Object.keys(frame).some((property) =>
                  /^(transform|translate|scale|rotate|top|left|right|bottom|inset|margin|width|height)/.test(
                    property,
                  ),
                ),
              );
          })
          .map((animation) => (animation as CSSAnimation).animationName ?? animation.id ?? "?"),
      );

    // Home: hero words and scroll reveals are in their final state straight away.
    await page.goto("/");
    expect(
      await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
    ).toBe(true);
    const heroWords = page.locator(".hero-word");
    const wordCount = await heroWords.count();
    for (let index = 0; index < wordCount; index += 1) {
      const style = await heroWords.nth(index).evaluate((node) => {
        const computed = getComputedStyle(node);
        return {
          opacity: computed.opacity,
          transform: computed.transform,
          name: computed.animationName,
        };
      });
      expect(style.opacity).toBe("1");
      expect(style.transform).toBe("none");
      expect(style.name).toBe("none");
    }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const hidden = await page.evaluate(
      () =>
        Array.from(document.querySelectorAll(".reveal-armed, .reveal-in")).filter((node) => {
          const computed = getComputedStyle(node);
          return computed.opacity !== "1" || computed.transform !== "none";
        }).length,
    );
    expect(hidden).toBe(0);
    expect(await movingAnimations()).toEqual([]);
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
    ).toBe("auto");

    // Discover form and progress view: the stage list shows states without moving parts.
    await page.getByRole("link", { name: "Discover a problem" }).first().click();
    await fillRegion(page, "Latin America");
    await page.getByLabel("Audience").fill("Freelance designers");
    await chooseLanguages(page, ["English"]);
    await page.getByRole("button", { name: "Discover a problem" }).click();
    await expect(page).toHaveURL(/\/research\/[0-9a-f-]{36}$/);
    const stageList = page.getByRole("list", { name: "Research stages" });
    await expect(stageList.getByRole("listitem")).toHaveCount(8);
    expect(await movingAnimations()).toEqual([]);
    // No running animation of any kind on the assembly line (pulse is disabled).
    expect(
      await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.playState === "running" && a instanceof CSSAnimation).length,
      ),
    ).toBe(0);

    // The journey still completes and the results appear in their final state.
    await expect(
      page.getByRole("heading", { name: "Problems and the ideas to solve them" }),
    ).toBeVisible({
      timeout: 60_000,
    });
    expect(await movingAnimations()).toEqual([]);
  });
});
