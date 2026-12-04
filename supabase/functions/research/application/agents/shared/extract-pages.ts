import type { StageServices } from "../../ports/stage-handler.ts";
import type { AgentRuntime } from "./agent-runtime.ts";
import { onExtractionFailure } from "./degrade.ts";

export interface ExtractPagesInput {
  readonly services: Pick<StageServices, "extraction" | "concurrencyLimiter">;
  readonly runtime: AgentRuntime;
  /** Page URLs in reading order. The most useful come first. */
  readonly urls: readonly string[];
  /** Pages read at the same time: the research scope's concurrency. */
  readonly width: number;
  /** Called for each page whose text was retrieved. */
  readonly onRead?: (url: string, text: string) => void;
}

type PageOutcome =
  | { readonly ok: true; readonly url: string; readonly text: string }
  | { readonly ok: false; readonly error: unknown };

export interface ExtractPagesResult {
  /** True when the worker time guard stopped the reading before every page was tried. */
  readonly stoppedByDeadline: boolean;
}

/**
 * Sites whose pages the extraction provider never returns. In the hosted data none of 193
 * Reddit, 44 Trustpilot, or 19 Stack Overflow pages was ever extracted, yet each attempt
 * spent one unit of the session's extraction budget. With community sources read first,
 * a few Reddit links used the whole Pain Discovery allotment and no page was read at all.
 * Their search snippets stay in the pool and are still analyzed; only extraction is skipped.
 */
const UNEXTRACTABLE_DOMAINS: readonly string[] = [
  "reddit.com",
  "stackoverflow.com",
  "trustpilot.com",
];

/** True when the URL's host is, or is a subdomain of, a site that is never extractable. */
export function isKnownUnextractable(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return UNEXTRACTABLE_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Reads pages in waves of `width`. Each wave reserves its extractions first (so the allotment
 * and the time guard are checked in reading order), then reads its pages at the same time.
 * Reading one page after another let six slow pages use the whole worker window before the
 * analysis could start, so the stage was re-queued again and again.
 *
 * A page on a site that is never extractable is dropped before any extraction is reserved.
 * A page that cannot be read is skipped. A refused budget, or a provider outage on the last
 * attempt, ends the reading and the stage goes on with the pages it has (see `degrade.ts`).
 * Any other failure is rethrown after the wave settles, so the stage retries.
 */
export async function extractPages(input: ExtractPagesInput): Promise<ExtractPagesResult> {
  const { services, runtime } = input;
  const urls = input.urls.filter((url) => !isKnownUnextractable(url));
  const width = Math.max(1, Math.floor(input.width));
  let next = 0;
  while (next < urls.length) {
    const wave: string[] = [];
    while (next < urls.length && wave.length < width) {
      const decision = runtime.begin("extraction", "extractions");
      if (!decision.ok) {
        if (wave.length === 0) return { stoppedByDeadline: decision.reason === "deadline" };
        break;
      }
      wave.push(urls[next] as string);
      next += 1;
    }
    if (wave.length === 0) return { stoppedByDeadline: false };
    const outcomes = await Promise.all(
      wave.map((url): Promise<PageOutcome> =>
        services.concurrencyLimiter
          .run(() => services.extraction.extract({ url }))
          .then(
            (content): PageOutcome => ({ ok: true, url, text: content.text }),
            (error: unknown): PageOutcome => ({ ok: false, error }),
          ),
      ),
    );
    let stop = false;
    for (const outcome of outcomes) {
      if (outcome.ok) {
        input.onRead?.(outcome.url, outcome.text);
        continue;
      }
      if (onExtractionFailure(outcome.error, runtime) === "stop") stop = true;
    }
    if (stop) return { stoppedByDeadline: false };
  }
  return { stoppedByDeadline: false };
}
