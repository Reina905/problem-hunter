import type {
  LibraryQuery,
  LibraryRows,
  ResearchLibraryReader,
} from "../application/ports/research-library-reader.ts";
import type { ResearchSession } from "../domain/research-session.ts";

/** Same order as the SQL function: `created_at DESC, id DESC`. */
function compareDescending(
  a: { createdAt: number; id: string },
  b: { createdAt: number; id: string },
): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/** Test double of the ResearchLibraryReader. Only rows of the queried user are visible. */
export class InMemoryResearchLibraryReader implements ResearchLibraryReader {
  readonly #sessions: ResearchSession[] = [];

  add(session: ResearchSession): void {
    this.#sessions.push(session);
  }

  listUserSessions(query: LibraryQuery): Promise<LibraryRows> {
    const after =
      query.after === null
        ? null
        : { createdAt: Date.parse(query.after.createdAt), id: query.after.id };
    const ordered = this.#sessions
      .filter(
        (s) =>
          s.owner.kind === "user" &&
          s.owner.userId === query.userId &&
          (!query.savedOnly || s.isSaved),
      )
      .map((session) => ({ session, createdAt: session.createdAt.getTime(), id: session.id }))
      .sort(compareDescending)
      .filter((row) => after === null || compareDescending(row, after) > 0);

    const page = ordered.slice(0, query.limit);
    const lastRow = page[page.length - 1];
    return Promise.resolve({
      sessions: page.map((row) => row.session),
      last:
        lastRow === undefined
          ? null
          : { createdAt: lastRow.session.createdAt.toISOString(), id: lastRow.id },
      hasMore: ordered.length > query.limit,
    });
  }
}
