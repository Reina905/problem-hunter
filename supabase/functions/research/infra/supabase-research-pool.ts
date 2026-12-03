import { SourceTypeSchema } from "@problem-hunter/contracts";
import { z } from "zod";
import type {
  AddSourceResult,
  PoolSource,
  ResearchPool,
} from "../application/ports/research-pool.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const StageSchema = z
  .string()
  .refine((value): value is ResearchStage =>
    (RESEARCH_STAGES as readonly string[]).includes(value),
  );

const PoolRowSchema = z.object({
  id: z.string(),
  canonical_url: z.string(),
  url: z.string(),
  source_type: SourceTypeSchema,
  origin: z.enum(["search", "extraction", "economic_data"]),
  provider: z.string(),
  discovered_by_stage: StageSchema,
  discovery_query: z.string().nullable(),
  reused_from_cache: z.boolean(),
  extracted_content: z.string().nullable(),
  content_hash: z.string().nullable(),
  content_truncated: z.boolean(),
});

const AddRowsSchema = z
  .array(
    z.object({
      added: z.boolean(),
      refused: z.boolean(),
      source_id: z.string().nullable(),
    }),
  )
  .length(1);

function toPoolSource(operation: string, value: unknown): PoolSource {
  const parsed = PoolRowSchema.safeParse(value);
  // Issues are dropped on purpose: they could echo row contents.
  if (!parsed.success) throw new DatabaseError(operation, null);
  const row = parsed.data;
  return {
    id: row.id,
    canonicalUrl: row.canonical_url,
    originalUrl: row.url,
    sourceType: row.source_type,
    origin: row.origin,
    provider: row.provider,
    discoveredByStage: row.discovered_by_stage as ResearchStage,
    discoveryQuery: row.discovery_query,
    reusedFromCache: row.reused_from_cache,
    extractedContent: row.extracted_content,
    contentHash: row.content_hash,
    contentTruncated: row.content_truncated,
  };
}

/** ResearchPool over `add_pool_source`, `attach_pool_content` and the pool read functions. */
export class SupabaseResearchPool implements ResearchPool {
  readonly #client: RpcClient;
  constructor(client: RpcClient) {
    this.#client = client;
  }

  async addSource(
    sessionId: string,
    input: Omit<PoolSource, "id">,
    maxSources: number,
  ): Promise<AddSourceResult> {
    const data = await callRpc(this.#client, "add_pool_source", {
      p_session_id: sessionId,
      p_canonical_url: input.canonicalUrl,
      p_original_url: input.originalUrl,
      p_source_type: input.sourceType,
      p_origin: input.origin,
      p_provider: input.provider,
      p_discovered_by_stage: input.discoveredByStage,
      p_discovery_query: input.discoveryQuery,
      p_reused_from_cache: input.reusedFromCache,
      // Postgres integer; clamp so "no cap" sentinels fit.
      p_max_sources: Math.min(maxSources, 2_147_483_647),
    });
    const rows = AddRowsSchema.safeParse(data);
    if (!rows.success) throw new DatabaseError("add_pool_source", null);
    const [row] = rows.data;
    if (row === undefined) throw new DatabaseError("add_pool_source", null);
    if (row.refused) return { refused: true };
    const source = await this.getByCanonicalUrl(sessionId, input.canonicalUrl);
    if (source === null) throw new DatabaseError("get_pool_source", null);
    return { source, isNew: row.added };
  }

  async getByCanonicalUrl(sessionId: string, canonicalUrl: string): Promise<PoolSource | null> {
    const data = await callRpc(this.#client, "get_pool_source", {
      p_session_id: sessionId,
      p_canonical_url: canonicalUrl,
    });
    return data === null || data === undefined ? null : toPoolSource("get_pool_source", data);
  }

  async listSources(sessionId: string): Promise<readonly PoolSource[]> {
    const data = await callRpc(this.#client, "list_pool_sources", { p_session_id: sessionId });
    if (!Array.isArray(data)) throw new DatabaseError("list_pool_sources", null);
    return data.map((row: unknown) => toPoolSource("list_pool_sources", row));
  }

  async attachContent(
    sessionId: string,
    canonicalUrl: string,
    content: { readonly text: string; readonly contentHash: string; readonly truncated: boolean },
  ): Promise<void> {
    await callRpc(this.#client, "attach_pool_content", {
      p_session_id: sessionId,
      p_canonical_url: canonicalUrl,
      p_text: content.text,
      p_content_hash: content.contentHash,
      p_truncated: content.truncated,
    });
  }
}

export function makeSupabaseResearchPool(client: RpcClient): SupabaseResearchPool {
  return new SupabaseResearchPool(client);
}
