/**
 * Keyboard-only journey (Requirements 30.2, 30.3, 30.8, 35.6): from Home to an Opportunity_Page
 * with no pointer input, asserting focus order, the skip link, the menu, the modal focus trap,
 * and focus on the `h1` after navigation. Every interaction below uses `page.keyboard`.
 */
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/theme.ts";

const BACKEND_ORIGIN = `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`;

/** Accessible-ish name of the focused element: aria-label, label text, or text content. */
async function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (element === null || element === document.body) return "";
    const label = element.getAttribute("aria-label");
    if (label !== null) return label.trim();
    const labels = (element as HTMLInputElement).labels;
    if (labels !== undefined && labels !== null && labels.length > 0) {
      return (labels[0]?.textContent ?? "").trim();
    }
    return (element.textContent ?? "").replace(/\s+/g, " ").trim();
  });
}

/** Presses Tab until the focused element's name matches; fails after `limit` presses. */
async function tabTo(page: Page, name: string | RegExp, limit = 60): Promise<void> {
  const seen: string[] = [];
  for (let press = 0; press < limit; press += 1) {
    await page.keyboard.press("Tab");
    const current = await focusedName(page);
    seen.push(current);
    if (typeof name === "string" ? current === name : name.test(current)) return;
  }
  throw new Error(`Tab never reached ${String(name)}; visited: ${seen.join(" | ")}`);
}

async function expectFocusedH1(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active !== null && active.tagName === "H1";
      }),
    )
    .toBe(true);
}

async function resetBackend(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/__control/reset`);
  expect(response.ok()).toBe(true);
}

test.describe("keyboard-only journey", () => {
  test.beforeEach(async ({ request }) => {
    await resetBackend(request);
  });

  test("skip link is first and moves focus to the main content", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("Tab");
    expect(await focusedName(page)).toBe("Skip to main content");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    // The next Tab continues inside main, not from the top of the navigation.
    await page.keyboard.press("Tab");
    const insideMain = await page.evaluate(
      () => document.querySelector("main")?.contains(document.activeElement) ?? false,
    );
    expect(insideMain).toBe(true);
  });

  test("navigation focus order follows the visual order", async ({ page }) => {
    await page.goto("/");
    // The authentication entry renders once the session status is known.
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    const order: string[] = [];
    for (let press = 0; press < 8; press += 1) {
      await page.keyboard.press("Tab");
      order.push(await focusedName(page));
    }
    expect(order[0]).toBe("Skip to main content");
    expect(order.slice(1, 4)).toEqual(["Problem Hunter", "Discover", "Library"]);
    expect(order[4]).toMatch(/theme/i);
    expect(order.slice(5, 7)).toEqual(["Log in", "Sign up"]);
    expect(order[7]).toBe("Discover a problem");
  });

  test("the authentication dialog traps focus, closes on Escape, and returns focus", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    await tabTo(page, "Log in");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Sign in" });
    await expect(dialog).toBeVisible();
    expect(await focusedName(page)).toBe("Email");

    // Forward cycle stays inside the dialog and wraps from Close to Email.
    const forward: string[] = [];
    for (let press = 0; press < 7; press += 1) {
      await page.keyboard.press("Tab");
      forward.push(await focusedName(page));
      const inside = await dialog.evaluate((node) => node.contains(document.activeElement));
      expect(inside).toBe(true);
    }
    expect(forward).toEqual([
      "Password",
      "Show password",
      "Forgot your password?",
      "Sign in",
      "Create an account instead",
      "Close",
      "Email",
    ]);

    // Shift+Tab from the first control wraps to the last.
    await page.keyboard.press("Shift+Tab");
    expect(await focusedName(page)).toBe("Close");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await focusedName(page)).toBe("Log in");
  });

  test("the narrow-viewport menu opens by keyboard and Escape returns focus to the toggle", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto("/");
    await tabTo(page, "Open menu");
    const toggle = page.getByRole("button", { name: /menu/i });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAccessibleName("Close menu");
    // The opened menu is reachable next in tab order.
    await page.keyboard.press("Tab");
    expect(await focusedName(page)).toBe("Discover");
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await focusedName(page)).toBe("Close menu".replace("Close", "Open"));
  });

  test("Home to an Opportunity_Page with the keyboard only, with focus on each h1", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    await tabTo(page, "Discover a problem");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/discover$/);
    await expectFocusedH1(page);
    // Let the form hydrate so Enter submits through the handler, not a native submit.
    await page.waitForLoadState("networkidle");

    // Required fields: submitting empty moves focus to the first failing field.
    await tabTo(page, "Discover a problem");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").first()).toBeVisible();
    expect(await focusedName(page)).toBe("Region");

    await page.keyboard.type("Latin America");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    expect(await focusedName(page)).toBe("Audience");
    await page.keyboard.type("Freelance designers");
    // Languages (a multiselect combobox) come before the optional industry: open it with the
    // arrow key, then Enter picks the highlighted first option.
    await tabTo(page, "Choose one to five languages");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await tabTo(page, "Industry (optional)");
    await page.keyboard.type("Creative services");
    await tabTo(page, "Discover a problem");
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(/\/research\/[0-9a-f-]{36}$/);
    await expectFocusedH1(page);
    await expect(
      page.getByRole("heading", { name: "Problems and the ideas to solve them" }),
    ).toBeVisible({
      timeout: 60_000,
    });

    await tabTo(page, /^See more/, 120);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/opportunities\/[0-9a-f-]{36}$/);
    await expectFocusedH1(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });
});
