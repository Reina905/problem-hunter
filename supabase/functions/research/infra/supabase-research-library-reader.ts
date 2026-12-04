import { z } from "zod";
import type {
  LibraryPosition,
  LibraryQuery,
  LibraryRows,
  ResearchLibraryReader,
} from "../application/ports/research-library-reader.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";
import { parseSessionRow } from "./supabase-research-session-repository.ts";
const OPERATION = "list_user_research_sessions";
/** UTC with microseconds, as produced by the function's `to_char`. */
const MICROSECOND_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const PageSchema = z.strictObject({
  items: z.array(z.unknown()),
  has_more: z.boolean(),
  last_created_at: z.string().regex(MICROSECOND_TIMESTAMP).nullable(),
  last_id: z.string().min(1).nullable(),
});
/** ResearchLibraryReader over `list_user_research_sessions` (keyset on created_at, id). */
export function makeSupabaseResearchLibraryReader(client: RpcClient): ResearchLibraryReader {
  return {
    async listUserSessions(query: LibraryQuery): Promise<LibraryRows> {
      const data = await callRpc(client, OPERATION, {
        p_user_id: query.userId,
        p_limit: query.limit,
        p_saved_only: query.savedOnly,
        p_after_created_at: query.after?.createdAt ?? null,
        p_after_id: query.after?.id ?? null,
      });
      const parsed = PageSchema.safeParse(data);
      if (!parsed.success) throw new DatabaseError(OPERATION, null);
      const page = parsed.data;
      if (page.items.length > query.limit) throw new DatabaseError(OPERATION, null);
      const sessions = page.items.map((row) => parseSessionRow(OPERATION, row));
      // Every row must belong to the requested user: a mismatch is a defect, not data.
      for (const session of sessions) {
        if (session.owner.kind !== "user" || session.owner.userId !== query.userId) {
          throw new DatabaseError(OPERATION, null);
        }
      }
      let last: LibraryPosition | null = null;
      if (sessions.length === 0) {
        if (page.has_more) throw new DatabaseError(OPERATION, null);
      } else {
        if (page.last_created_at === null || page.last_id === null) {
          throw new DatabaseError(OPERATION, null);
        }
        const lastSession = sessions[sessions.length - 1];
        if (lastSession === undefined || lastSession.id !== page.last_id) {
          throw new DatabaseError(OPERATION, null);
        }
        last = { createdAt: page.last_created_at, id: page.last_id };
      }
      return { sessions, last, hasMore: page.has_more };
    },
  };
}
