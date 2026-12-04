import { test as base } from "@playwright/test";
import { classifyRequest, type NetworkViolation } from "./network-audit.ts";

export const THEMES = ["light", "dark"] as const;
export type ThemeName = (typeof THEMES)[number];

const ALLOWED_ORIGINS = [
  `http://127.0.0.1:${process.env.E2E_WEB_PORT ?? "3100"}`,
  `http://127.0.0.1:${process.env.E2E_FAKE_BACKEND_PORT ?? "3101"}`,
] as const;

/**
 * Theme fixture: `theme` is applied through the browser's color-scheme preference, so the
 * bootstrap script chooses it on first paint exactly as for a real visitor. Parametrize a
 * journey with `for (const theme of THEMES) test.describe(theme, () => { test.use({ theme }); … })`.
 *
 * The automatic `networkGuard` fixture audits every request of every page in the test's
 * context, second tabs included, and fails the test when one targets an Edge Function URL or
 * any origin other than the Web_App and the Fake_Backend (Requirement 32.3).
 */
export const test = base.extend<{ theme: ThemeName; networkGuard: void }>({
  theme: ["light", { option: true }],
  page: async ({ page, theme }, use) => {
    await page.emulateMedia({ colorScheme: theme });
    await use(page);
  },
  networkGuard: [
    async ({ context }, use) => {
      const violations: NetworkViolation[] = [];
      context.on("request", (request) => {
        const violation = classifyRequest(request.url(), request.resourceType(), ALLOWED_ORIGINS);
        if (violation) violations.push(violation);
      });
      await use();
      if (violations.length > 0) {
        const lines = violations.map((v) => `${v.reason} (${v.resourceType}): ${v.url}`);
        throw new Error(
          `Network audit found ${violations.length} violation(s):\n${lines.join("\n")}`,
        );
      }
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
