/**
 * Registration and save journeys (Requirements 35.6, 22.7, 22.8, 23.12, 23.13, 24.11, 9.9):
 * saving by registering with and without email confirmation (the confirmation completed from a
 * second tab), saving existing research after sign-in, the library listing of the saved research,
 * and sign-out leaving the anonymous cookie in place.
 */
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./support/theme.ts";
import { assertNoCredentials, captureConsole } from "./support/credential-scan.ts";
import { startNetworkAudit } from "./support/network-audit.ts";
import { chooseLanguages, fillRegion } from "./support/discover-form.ts";

const WEB_ORIGIN = `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? "3100"}`;
const BACKEND_ORIGIN = `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`;
const CREDENTIAL_PREFIX = "e2e-anon-credential-";
const OPPORTUNITY_NAME = "Invoice reminders for freelance designers";
const AUDIENCE = "Freelance designers";
// Meets the sign-up rules: at least 8 characters, a letter, and a number.
const PASSWORD = "Correct-Horse-Battery-9";
const ANONYMOUS_COOKIE = "ph_anon";
const PENDING_SAVE_KEY = "ph-pending-save";

async function resetBackend(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/__control/reset`);
  expect(response.ok()).toBe(true);
}

async function requireEmailConfirmation(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/__control/auth-confirmation`, {
    data: { required: true },
  });
  expect(response.ok()).toBe(true);
}

/** Creates a confirmed account directly in the Fake_Backend, without touching the browser. */
async function createAccount(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/auth/v1/signup`, {
    data: { email, password: PASSWORD },
  });
  expect(response.ok()).toBe(true);
}

async function completeResearch(page: Page): Promise<string> {
  await page.goto("/discover");
  await fillRegion(page, "Latin America");
  await page.getByLabel("Audience").fill(AUDIENCE);
  await chooseLanguages(page, ["English"]);
  await page.getByRole("button", { name: "Discover a problem" }).click();
  await expect(page).toHaveURL(/\/research\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole("heading", { name: "Problems and the ideas to solve them" }),
  ).toBeVisible({
    timeout: 60_000,
  });
  return page.url();
}

async function openOpportunity(page: Page, researchUrl: string): Promise<void> {
  await page.goto(`${researchUrl}/opportunities`);
  await page.getByRole("link", { name: new RegExp(`See more.*${OPPORTUNITY_NAME}`) }).click();
  await expect(page).toHaveURL(/\/opportunities\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: OPPORTUNITY_NAME, level: 1 })).toBeVisible();
}

/** Save, then "Create an account", then submit the sign-up form. Returns the open modal. */
async function startRegistration(page: Page, email: string) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Save this research" })
    .getByRole("button", { name: "Sign in or create an account to save" })
    .click();
  const modal = page.getByRole("dialog", { name: "Create account" });
  await expect(modal).toBeVisible();
  await modal.getByLabel("Email").fill(email);
  await modal.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await modal.getByRole("button", { name: "Create account", exact: true }).click();
  return modal;
}

async function anonymousCookie(page: Page) {
  const cookies = await page.context().cookies();
  return cookies.find((cookie) => cookie.name === ANONYMOUS_COOKIE);
}

async function waitForPendingSaveDone(page: Page): Promise<void> {
  await page.waitForFunction((key) => window.localStorage.getItem(key) === null, PENDING_SAVE_KEY);
}

async function expectSavedInLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  await expect(
    page.getByRole("heading", { name: "Your research library", level: 1 }),
  ).toBeVisible();
  const entry = page.locator(".library-entry", { hasText: AUDIENCE });
  await expect(entry).toHaveCount(1);
  await expect(entry.getByRole("link", { name: AUDIENCE })).toBeVisible();
  await expect(entry.getByText("Saved", { exact: true }).last()).toBeVisible();
  await expect(entry.getByText("Not saved")).toHaveCount(0);
}

test.describe("registration and save journeys", () => {
  test.beforeEach(async ({ request }) => {
    await resetBackend(request);
  });

  test("saving by registering without email confirmation lists the research in the library", async ({
    page,
  }) => {
    const consoleLines = captureConsole(page);
    const audit = startNetworkAudit(page, { allowedOrigins: [WEB_ORIGIN, BACKEND_ORIGIN] });
    const researchUrl = await completeResearch(page);
    expect(await anonymousCookie(page)).toBeDefined();
    await openOpportunity(page, researchUrl);

    const modal = await startRegistration(page, "no-confirm@example.com");
    await expect(modal).toBeHidden();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await waitForPendingSaveDone(page);

    // The save used the anonymous credential once; nothing else needs it now.
    await expect.poll(async () => anonymousCookie(page)).toBeUndefined();
    await expectSavedInLibrary(page);

    audit.assertClean();
    await assertNoCredentials(page, [CREDENTIAL_PREFIX], consoleLines());
  });

  test("saving with email confirmation completes from a second tab", async ({
    page,
    context,
    request,
  }) => {
    await requireEmailConfirmation(request);
    const email = "confirm@example.com";
    const researchUrl = await completeResearch(page);
    await openOpportunity(page, researchUrl);

    const modal = await startRegistration(page, email);
    await expect(modal.getByRole("status")).toContainText("Check your email and confirm");
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    // Nothing is saved before the address is confirmed, and the pending save is kept.
    expect(
      await page.evaluate((key) => window.localStorage.getItem(key), PENDING_SAVE_KEY),
    ).not.toBeNull();

    // The confirmation link opens in a second tab of the same browser.
    const confirmation = await request.post(`${BACKEND_ORIGIN}/__control/confirm-email`, {
      data: { email },
    });
    expect(confirmation.ok()).toBe(true);
    const { code } = (await confirmation.json()) as { code: string };
    const secondTab = await context.newPage();
    await secondTab.goto(`/?code=${code}`);
    await expect(secondTab.getByRole("button", { name: "Sign out" })).toBeVisible();
    // The redirect parameters leave the address bar.
    await expect(secondTab).toHaveURL(`${WEB_ORIGIN}/`);

    // The first tab learns of the sign-in and completes the save.
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await waitForPendingSaveDone(page);
    await secondTab.close();
    await expectSavedInLibrary(page);
  });

  test("existing research is saved after signing in to an existing account", async ({
    page,
    request,
  }) => {
    const email = "returning@example.com";
    await createAccount(request, email);
    const researchUrl = await completeResearch(page);
    await openOpportunity(page, researchUrl);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Save this research" })
      .getByRole("button", { name: "Sign in or create an account to save" })
      .click();
    const modal = page.getByRole("dialog", { name: "Create account" });
    await modal.getByRole("button", { name: "I already have an account" }).click();
    const signIn = page.getByRole("dialog", { name: "Sign in" });
    await signIn.getByLabel("Email").fill(email);
    await signIn.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(signIn).toBeHidden();
    await waitForPendingSaveDone(page);
    await expectSavedInLibrary(page);
  });

  test("signed-in visitor saves existing research with the Save button", async ({
    page,
    request,
  }) => {
    const email = "signed-in@example.com";
    await createAccount(request, email);
    const researchUrl = await completeResearch(page);

    await page.getByRole("button", { name: "Log in", exact: true }).click();
    const signIn = page.getByRole("dialog", { name: "Sign in" });
    await signIn.getByLabel("Email").fill(email);
    await signIn.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    await openOpportunity(page, researchUrl);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
    await expectSavedInLibrary(page);
  });

  test("the library asks a signed-out visitor to sign in", async ({ page }) => {
    await page.goto("/library");
    await expect(page.getByText("Sign in to see your research library.")).toBeVisible();
  });

  test("signing out leaves the anonymous cookie in place", async ({ page, request }) => {
    const email = "sign-out@example.com";
    await createAccount(request, email);
    const researchUrl = await completeResearch(page);
    const before = await anonymousCookie(page);
    expect(before).toBeDefined();

    await page.getByRole("button", { name: "Log in", exact: true }).click();
    const signIn = page.getByRole("dialog", { name: "Sign in" });
    await signIn.getByLabel("Email").fill(email);
    await signIn.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    // Sign-out asks once before it signs the user out.
    await page
      .getByRole("dialog", { name: "Sign out?" })
      .getByRole("button", { name: "Sign out" })
      .click();
    await expect(page.getByRole("button", { name: "Log in", exact: true })).toBeVisible();

    const after = await anonymousCookie(page);
    expect(after?.value).toBe(before?.value);

    // The research is still reachable as the visitor that started it.
    await page.goto(researchUrl);
    await expect(
      page.getByRole("heading", { name: "Problems and the ideas to solve them" }),
    ).toBeVisible({
      timeout: 60_000,
    });
  });
});
