import type { SourceType } from "@problem-hunter/contracts";
import type { ResearchStage } from "./stage-scheduler.ts";

export interface PoolSource {
  readonly id: string;
  readonly canonicalUrl: string;
  readonly originalUrl: string;
  readonly sourceType: SourceType;
  readonly origin: "search" | "extraction" | "economic_data";
  readonly provider: string;
  readonly discoveredByStage: ResearchStage;
  readonly discoveryQuery: string | null;
  readonly reusedFromCache: boolean;
  readonly extractedContent: string | null;
  readonly contentHash: string | null;
  readonly contentTruncated: boolean;
}

export type AddSourceResult =
  { readonly source: PoolSource; readonly isNew: boolean } | { readonly refused: true };

/** Session-scoped. No operation reads a source of another session. */
export interface ResearchPool {
  /** Idempotent per (session, canonical URL). Refuses only a genuinely new URL past `maxSources`. */
  addSource(
    sessionId: string,
    input: Omit<PoolSource, "id">,
    maxSources: number,
  ): Promise<AddSourceResult>;
  getByCanonicalUrl(sessionId: string, canonicalUrl: string): Promise<PoolSource | null>;
  listSources(sessionId: string): Promise<readonly PoolSource[]>;
  /** Never overwrites content a source already has. */
  attachContent(
    sessionId: string,
    canonicalUrl: string,
    content: { readonly text: string; readonly contentHash: string; readonly truncated: boolean },
  ): Promise<void>;
}
