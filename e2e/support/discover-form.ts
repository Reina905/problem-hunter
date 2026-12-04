import type { Page } from "@playwright/test";

/** Fills the Region combobox and closes its list, so the next field gets the keystrokes. */
export async function fillRegion(page: Page, region: string): Promise<void> {
  await page.getByRole("combobox", { name: "Region" }).fill(region);
  await page.keyboard.press("Escape");
}

/** Picks languages from the Language_Multiselect combobox by their visible name. */
export async function chooseLanguages(page: Page, names: readonly string[]): Promise<void> {
  await page.getByRole("combobox", { name: "Languages" }).click();
  for (const name of names) {
    await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  }
  await page.keyboard.press("Escape");
}
