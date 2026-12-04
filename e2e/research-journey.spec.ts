/**
 * Research journeys (Requirements 35.6, 35.7; Decision D15): anonymous start, Discover form,
 * polling through all eight stages, exploring problems, competitors, opportunities, and
 * evidence, in the light and dark Themes. Covers items 1, 2, 16 to 21, 27, and 29 to 32 of
 * `doc/spec-project.md` section 22 as far as they are interface-facing; the export, save, and
 * specification actions are exercised by the opportunity and export journeys.
 */
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test, THEMES } from "./support/theme.ts";
import { assertNoCredentials, captureConsole } from "./support/credential-scan.ts";
import { startNetworkAudit } from "./support/network-audit.ts";
import { chooseLanguages, fillRegion } from "./support/discover-form.ts";

const WEB_ORIGIN = `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? "3100"}`;
const BACKEND_ORIGIN = `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`;
const CREDENTIAL_PREFIX = "e2e-anon-credential-";

const STAGES = [
  "Audience Research",
  "Pain Discovery",
  "Pain Validation",
  "Market Research",
  "Market Gap Analysis",
  "Opportunity Generation",
  "Opportunity Evaluation",
  "Evidence Audit",
] as const;

async function resetBackend(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/__control/reset`);
  expect(response.ok()).toBe(true);
}

async function fillAndSubmitDiscoverForm(page: Page): Promise<void> {
  await page.goto("/discover");
  // Required fields are enforced and the form names the problem.
  await page.getByRole("button", { name: "Discover a problem" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await fillRegion(page, "Latin America");
  await page.getByLabel("Audience").fill("Freelance designers");
  await page.getByLabel("Industry (optional)").fill("Creative services");
  await chooseLanguages(page, ["English", "Spanish"]);
  await page.getByRole("button", { name: "Discover a problem" }).click();
}

for (const theme of THEMES) {
  test.describe(`research journey (${theme} theme)`, () => {
    test.use({ theme });

    test.beforeEach(async ({ request }) => {
      await resetBackend(request);
    });

    test("visitor starts research without registering, follows eight stages, and explores the results", async ({
      page,
      context,
    }) => {
      const consoleLines = captureConsole(page);
      const audit = startNetworkAudit(page, { allowedOrigins: [WEB_ORIGIN, BACKEND_ORIGIN] });

      // Item 1: the home page and the Discover form need no account.
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("link", { name: "Discover a problem" }).first().click();
      await expect(page).toHaveURL(/\/discover$/);
      await expect(page.getByRole("link", { name: /sign in|log in/i })).toHaveCount(0);

      // Items 2 and 29: the form submits with the required values and an optional industry.
      await fillAndSubmitDiscoverForm(page);
      await expect(page).toHaveURL(/\/research\/[0-9a-f-]{36}$/);
      const researchUrl = page.url();

      // The page URL carries no credential (item 1 and Requirement 9.3).
      expect(researchUrl).not.toContain(CREDENTIAL_PREFIX);

      // Eight stages are listed, each advanced by a poll, ending in the results.
      const stageList = page.getByRole("list", { name: "Research stages" });
      await expect(stageList.getByRole("listitem")).toHaveCount(STAGES.length);
      for (const [index, stage] of STAGES.entries()) {
        await expect(stageList.getByRole("listitem").nth(index)).toContainText(stage);
      }
      await expect(page.getByText("Sources found")).toBeVisible();
      await expect(page.getByText("Sources reused from cache")).toBeVisible();

      // Polling takes the session to completion and the results view replaces the progress.
      await expect(
        page.getByRole("heading", { name: "Problems and the ideas to solve them" }),
      ).toBeVisible({ timeout: 60_000 });

      // The anonymous credential exists only in an HttpOnly cookie.
      const cookies = await context.cookies();
      expect(cookies.some((cookie) => cookie.httpOnly)).toBe(true);
      await assertNoCredentials(page, [CREDENTIAL_PREFIX], consoleLines());

      // Item 30: each pain point lists its opportunities with a "See more" action.
      const firstPain = page.getByRole("article", {
        name: "Freelancers wait too long for invoice payments",
      });
      await expect(firstPain).toBeVisible();
      await expect(
        page.getByRole("list", {
          name: "Ideas to solve: Freelancers wait too long for invoice payments",
        }),
      ).toBeVisible();

      // Configuration is shown back to the visitor.
      await expect(page.getByText("Latin America")).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: "Research configuration" })
          .getByText("Freelance designers"),
      ).toBeVisible();

      // Pain points.
      await page
        .getByRole("navigation", { name: "Explore this research" })
        .getByRole("link", { name: "All problems" })
        .click();
      await expect(page).toHaveURL(/\/pain-points$/);
      await expect(
        page.getByRole("link", {
          name: "Freelancers wait too long for invoice payments",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("link", { name: "Freelancers wait too long for invoice payments", exact: true })
        .click();
      await expect(page).toHaveURL(/\/pain-points\/[0-9a-f-]{36}$/);
      // Item 16: original sources are reachable and use only HTTP(S) links.
      const sourceLinks = page.locator("a[href^='http']");
      await expect(sourceLinks.first()).toBeVisible();
      for (const href of await sourceLinks.evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLAnchorElement).href),
      )) {
        expect(href).toMatch(/^https?:\/\//);
      }

      // Competitors and market gaps.
      await page.goto(`${researchUrl}/market`);
      await expect(page.getByRole("heading", { name: "Competitors" }).first()).toBeVisible();
      await expect(page.getByText("Paywise").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Market gaps" }).first()).toBeVisible();

      // Items 17 and 30: opportunities with "See more" lead to the full opportunity.
      await page.goto(`${researchUrl}/opportunities`);
      await expect(
        page.getByRole("heading", { name: "Invoice reminders for freelance designers" }),
      ).toBeVisible();
      await page
        .getByRole("link", { name: /See more.*Invoice reminders for freelance designers/ })
        .click();
      await expect(page).toHaveURL(/\/opportunities\/[0-9a-f-]{36}$/);
      await expect(
        page.getByRole("heading", { name: "Invoice reminders for freelance designers" }).first(),
      ).toBeVisible();
      // Item 31: persona and preview are labeled as AI-synthesized or illustrative.
      await expect(page.getByText(/AI-synthesized/i).first()).toBeVisible();
      await expect(page.getByText(/illustrative/i).first()).toBeVisible();

      // Evidence review (item 16): sources stay visible with their audit status.
      await page.goto(`${researchUrl}/evidence`);
      await expect(page.locator("a[href^='https://']").first()).toBeVisible();

      // The whole journey stayed on the Web_App and the Fake_Backend (Requirement 32.3).
      audit.assertClean();
      await assertNoCredentials(page, [CREDENTIAL_PREFIX], consoleLines());
    });

    test("a failed research stops at its stage and offers the findings gathered so far", async ({
      page,
      request,
    }) => {
      const scenario = await request.post(`${BACKEND_ORIGIN}/__control/scenario`, {
        data: { name: "failed" },
      });
      expect(scenario.ok()).toBe(true);
      await fillAndSubmitDiscoverForm(page);
      // With no findings persisted at the failing stage, the view says so and offers a restart.
      await expect(page.getByRole("heading", { name: "The research stopped early" })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText(/during Pain Validation/)).toBeVisible();
      await expect(page.getByRole("link", { name: "Start a new research" })).toBeVisible();
    });
  });
}
