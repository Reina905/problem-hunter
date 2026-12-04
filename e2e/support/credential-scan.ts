import type { ConsoleMessage, Page } from "@playwright/test";

export interface CredentialLeak {
  readonly surface: "document" | "url" | "localStorage" | "sessionStorage" | "cookie" | "console";
  readonly sentinel: string;
}

/**
 * Captures console output from the moment it is called. Call before the first navigation
 * and pass the result to `scanForSentinels`.
 */
export function captureConsole(page: Page): () => readonly string[] {
  const lines: string[] = [];
  page.on("console", (message: ConsoleMessage) => lines.push(message.text()));
  page.on("pageerror", (error) => lines.push(String(error.message)));
  return () => lines;
}

/**
 * Scans the rendered document, the current URL, local and session storage, and the cookies
 * readable by scripts (`document.cookie`, so HttpOnly cookies are excluded by design) for the
 * given sentinels (Requirements 9.3, 32.1). Returns every leak found; an empty array is clean.
 */
export async function scanForSentinels(
  page: Page,
  sentinels: readonly string[],
  consoleLines: readonly string[] = [],
): Promise<readonly CredentialLeak[]> {
  const surfaces = await page.evaluate(() => {
    const dump = (storage: Storage): string => {
      const entries: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key !== null) entries.push(key, storage.getItem(key) ?? "");
      }
      return entries.join("\n");
    };
    return {
      document: document.documentElement.outerHTML,
      url: window.location.href,
      localStorage: dump(window.localStorage),
      sessionStorage: dump(window.sessionStorage),
      cookie: document.cookie,
    };
  });

  const text: Record<CredentialLeak["surface"], string> = {
    ...surfaces,
    console: consoleLines.join("\n"),
  };

  const leaks: CredentialLeak[] = [];
  for (const sentinel of sentinels) {
    if (sentinel === "") continue;
    for (const surface of Object.keys(text) as CredentialLeak["surface"][]) {
      if (text[surface].includes(sentinel)) leaks.push({ surface, sentinel: "[sentinel]" });
    }
  }
  return leaks;
}

/** Throws when any sentinel appears; the message names surfaces, never the sentinel value. */
export async function assertNoCredentials(
  page: Page,
  sentinels: readonly string[],
  consoleLines: readonly string[] = [],
): Promise<void> {
  const leaks = await scanForSentinels(page, sentinels, consoleLines);
  if (leaks.length === 0) return;
  const surfaces = [...new Set(leaks.map((leak) => leak.surface))].join(", ");
  throw new Error(`A credential sentinel is visible in: ${surfaces}`);
}
