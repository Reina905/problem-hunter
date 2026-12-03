import type {
  AddSourceResult,
  PoolSource,
  ResearchPool,
} from "../application/ports/research-pool.ts";

export type ResearchPoolOperationName =
  "addSource" | "getByCanonicalUrl" | "listSources" | "attachContent";

/**
 * Failure injection points. `before` is synchronous and runs strictly before an
 * operation's read; `after` runs strictly after its write and may delay or throw.
 */
export interface ResearchPoolFailureHooks {
  before(operation: ResearchPoolOperationName): void;
  after(operation: ResearchPoolOperationName): Promise<void> | void;
}

const noopHooks: ResearchPoolFailureHooks = { before: () => {}, after: () => {} };

/**
 * In-memory pool. Sources are keyed by (session, canonical URL); each
 * conditional operation runs in one synchronous block.
 */
export class InMemoryResearchPool implements ResearchPool {
  /** sessionId -> canonicalUrl -> source (insertion ordered). */
  readonly #sessions = new Map<string, Map<string, PoolSource>>();
  readonly #hooks: ResearchPoolFailureHooks;
  #nextId = 1;

  constructor(hooks: ResearchPoolFailureHooks = noopHooks) {
    this.#hooks = hooks;
  }

  /** Test-side stand-in for inserting a research session row. */
  createSession(sessionId: string = `pool-session-${this.#sessions.size + 1}`): string {
    if (this.#sessions.has(sessionId)) throw new Error("Duplicate session id");
    this.#sessions.set(sessionId, new Map());
    return sessionId;
  }

  async addSource(
    sessionId: string,
    input: Omit<PoolSource, "id">,
    maxSources: number,
  ): Promise<AddSourceResult> {
    this.#hooks.before("addSource");

    // --- synchronous compare-and-swap ---
    const sources = this.#require(sessionId);
    const existing = sources.get(input.canonicalUrl);
    let result: AddSourceResult;
    if (existing !== undefined) {
      result = { source: existing, isNew: false };
    } else if (sources.size >= maxSources) {
      result = { refused: true };
    } else {
      const source: PoolSource = { ...input, id: `source-${this.#nextId++}` };
      sources.set(input.canonicalUrl, source);
      result = { source, isNew: true };
    }
    // --- end synchronous block ---

    await this.#hooks.after("addSource");
    return result;
  }

  async getByCanonicalUrl(sessionId: string, canonicalUrl: string): Promise<PoolSource | null> {
    this.#hooks.before("getByCanonicalUrl");
    const found = this.#sessions.get(sessionId)?.get(canonicalUrl) ?? null;
    await this.#hooks.after("getByCanonicalUrl");
    return found;
  }

  async listSources(sessionId: string): Promise<readonly PoolSource[]> {
    this.#hooks.before("listSources");
    const list = [...(this.#sessions.get(sessionId)?.values() ?? [])];
    await this.#hooks.after("listSources");
    return list;
  }

  async attachContent(
    sessionId: string,
    canonicalUrl: string,
    content: { readonly text: string; readonly contentHash: string; readonly truncated: boolean },
  ): Promise<void> {
    this.#hooks.before("attachContent");

    // --- synchronous compare-and-swap: only when no content is attached yet ---
    const sources = this.#sessions.get(sessionId);
    const current = sources?.get(canonicalUrl);
    if (sources !== undefined && current !== undefined && current.extractedContent === null) {
      sources.set(canonicalUrl, {
        ...current,
        extractedContent: content.text,
        contentHash: content.contentHash,
        contentTruncated: content.truncated,
      });
    }
    // --- end synchronous block ---

    await this.#hooks.after("attachContent");
  }

  #require(sessionId: string): Map<string, PoolSource> {
    const sources = this.#sessions.get(sessionId);
    if (sources === undefined) throw new Error("Unknown research session");
    return sources;
  }
}

/** Harness shape required by the ResearchPool contract suite. */
export function createInMemoryResearchPoolHarness(hooks?: ResearchPoolFailureHooks): {
  readonly pool: InMemoryResearchPool;
  createSession(): Promise<string>;
} {
  const pool = new InMemoryResearchPool(hooks);
  return { pool, createSession: () => Promise.resolve(pool.createSession()) };
}
