import type { ResearchSession } from "../../domain/research-session.ts";

/** Keyset position. `createdAt` keeps microseconds, UTC, as text because a `Date` would lose them. */
export interface LibraryPosition {
  readonly createdAt: string;
  readonly id: string;
}

export interface LibraryQuery {
  readonly userId: string;
  readonly limit: number;
  readonly savedOnly: boolean;
  readonly after: LibraryPosition | null;
}

export interface LibraryRows {
  readonly sessions: readonly ResearchSession[];
  /** Position of the last returned row. */
  readonly last: LibraryPosition | null;
  readonly hasMore: boolean;
}

/** Separate from ResearchSessionRepository (Decision D9). */
export interface ResearchLibraryReader {
  listUserSessions(query: LibraryQuery): Promise<LibraryRows>;
}
