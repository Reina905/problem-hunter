/**
 * Opportunity and export journeys (Requirements 35.6, 35.7, 25.19, 26.18, 26.19, 27.12):
 * "See more" to the sources, saving by downloading the opportunity file, the product
 * specification, the Kiro ZIP read back entry by entry, and the limit denial, in both Themes.
 */
import { readFile } from "node:fs/promises";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test, THEMES } from "./support/theme.ts";
import { assertNoCredentials, captureConsole } from "./support/credential-scan.ts";
import { startNetworkAudit } from "./support/network-audit.ts";
import { chooseLanguages, fillRegion } from "./support/discover-form.ts";

const WEB_ORIGIN = `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? "3100"}`;
const BACKEND_ORIGIN = `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`;
const CREDENTIAL_PREFIX = "e2e-anon-credential-";
const OPPORTUNITY_NAME = "Invoice reminders for freelance designers";
const SLUG_PATTERN = /^[a-z0-9-]{1,48}$/;

async function resetBackend(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_ORIGIN}/__control/reset`);
  expect(response.ok()).toBe(true);
}

/** Starts a research through the Discover form and waits for the results view. */
async function completeResearch(page: Page): Promise<string> {
  await page.goto("/discover");
  await fillRegion(page, "Latin America");
  await page.getByLabel("Audience").fill("Freelance designers");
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

interface ZipFileEntry {
  readonly name: string;
  readonly text: string;
}

/** Minimal reader for the store-only (method 0) ZIP the export delivers; checks the layout. */
function readStoreZip(bytes: Buffer): ZipFileEntry[] {
  const END_SIGNATURE = 0x06054b50;
  const CENTRAL_SIGNATURE = 0x02014b50;
  const LOCAL_SIGNATURE = 0x04034b50;
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== END_SIGNATURE) end -= 1;
  expect(end).toBeGreaterThanOrEqual(0);
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  const entries: ZipFileEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    expect(bytes.readUInt32LE(cursor)).toBe(CENTRAL_SIGNATURE);
    const method = bytes.readUInt16LE(cursor + 10);
    const size = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    expect(method).toBe(0);
    expect(bytes.readUInt32LE(localOffset)).toBe(LOCAL_SIGNATURE);
    const dataStart =
      localOffset +
      30 +
      bytes.readUInt16LE(localOffset + 26) +
      bytes.readUInt16LE(localOffset + 28);
    entries.push({ name, text: bytes.subarray(dataStart, dataStart + size).toString("utf8") });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

for (const theme of THEMES) {
  test.describe(`opportunity and export journeys (${theme} theme)`, () => {
    test.use({ theme });

    test.beforeEach(async ({ request }) => {
      await resetBackend(request);
    });

    test("See more reaches the opportunity and its always-visible sources", async ({ page }) => {
      const consoleLines = captureConsole(page);
      const audit = startNetworkAudit(page, { allowedOrigins: [WEB_ORIGIN, BACKEND_ORIGIN] });
      const researchUrl = await completeResearch(page);
      await openOpportunity(page, researchUrl);

      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByText(/AI-synthesized/i).first()).toBeVisible();
      await expect(page.getByText(/illustrative/i).first()).toBeVisible();

      const sources = page.locator("#sources");
      await expect(sources.getByRole("heading", { name: "Sources" })).toBeVisible();
      const hrefs = await sources
        .locator("a[href^='http']")
        .evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href));
      expect(hrefs.length).toBeGreaterThan(0);
      for (const href of hrefs) expect(href).toMatch(/^https?:\/\//);

      audit.assertClean();
      await assertNoCredentials(page, [CREDENTIAL_PREFIX], consoleLines());
    });

    test("a visitor saves by downloading the opportunity file", async ({ page }) => {
      const researchUrl = await completeResearch(page);
      await openOpportunity(page, researchUrl);

      await page.getByRole("button", { name: "Save", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Save this research" });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Sign in or create an account to save" }),
      ).toBeVisible();

      const downloadPromise = page.waitForEvent("download");
      await dialog
        .getByRole("button", { name: "Download the opportunity file without an account" })
        .click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^[a-z0-9-]{1,48}\.md$/);
      const path = await download.path();
      const text = await readFile(path, "utf8");
      expect(text).toContain(OPPORTUNITY_NAME);
      await expect(dialog.getByText("Opportunity file downloaded.")).toBeAttached();
    });

    test("the product specification shows every section with evidence references", async ({
      page,
    }) => {
      const researchUrl = await completeResearch(page);
      await openOpportunity(page, researchUrl);

      // The page is no longer linked from the opportunity; it stays reachable by its URL.
      await page.goto(`${page.url()}/specification`);
      await expect(page).toHaveURL(/\/specification$/);
      await expect(
        page.getByRole("heading", { name: "Product specification", level: 1 }),
      ).toBeVisible();
      for (const heading of [
        "Product Overview",
        "Problem Statement",
        "Functional Requirements",
        "Evidence and Assumptions",
      ]) {
        await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      }
      await expect(page.getByText(/^Opportunity audit status:/).first()).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Evidence for the pain point" }).first(),
      ).toBeVisible();

      // The specification offers both downloads.
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download opportunity file" }).click();
      expect((await downloadPromise).suggestedFilename()).toMatch(/\.md$/);
    });

    test("Create with Kiro downloads a ZIP with the three spec files", async ({ page }) => {
      const researchUrl = await completeResearch(page);
      await openOpportunity(page, researchUrl);

      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Create with Kiro" }).click();
      const download = await downloadPromise;
      const filename = download.suggestedFilename();
      expect(filename).toMatch(/^[a-z0-9-]{1,48}\.zip$/);
      const slug = filename.replace(/\.zip$/, "");
      expect(slug).toMatch(SLUG_PATTERN);

      const entries = readStoreZip(await readFile(await download.path()));
      expect(entries.map((entry) => entry.name)).toEqual([
        `${slug}/.kiro/specs/${slug}/requirements.md`,
        `${slug}/.kiro/specs/${slug}/design.md`,
        `${slug}/.kiro/specs/${slug}/tasks.md`,
      ]);
      for (const entry of entries) {
        expect(entry.text.trim().length).toBeGreaterThan(0);
      }
      await expect(page.getByText("Kiro spec downloaded.")).toBeAttached();
    });

    test("an export denied by the limit shows the message and disables the action", async ({
      page,
      request,
    }) => {
      const researchUrl = await completeResearch(page);
      await openOpportunity(page, researchUrl);
      const scenario = await request.post(`${BACKEND_ORIGIN}/__control/scenario`, {
        data: { name: "export_limit" },
      });
      expect(scenario.ok()).toBe(true);

      const kiro = page.getByRole("button", { name: "Create with Kiro" });
      await kiro.click();
      await expect(
        page.getByText(/You have reached the export limit\. Try again after/),
      ).toBeAttached();
      await expect(kiro).toBeDisabled();

      // No file reached the visitor, and the other export is unaffected until it is tried.
      const file = page.getByRole("button", { name: "Download the opportunity file" });
      await file.click();
      await expect(file).toBeDisabled();
    });
  });
}
