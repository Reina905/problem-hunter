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
 * Reads pages in waves of `width`. Each wave reserves its extractions first (so the allotment
 * and the time guard are checked in reading order), then reads its pages at the same time.
 * Reading one page after another let six slow pages use the whole worker window before the
 * analysis could start, so the stage was re-queued again and again.
 *
 * A page that cannot be read is skipped. A refused budget, or a provider outage on the last
 * attempt, ends the reading and the stage goes on with the pages it has (see `degrade.ts`).
 * Any other failure is rethrown after the wave settles, so the stage retries.
 */
export async function extractPages(input: ExtractPagesInput): Promise<ExtractPagesResult> {
  const { services, runtime, urls } = input;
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
