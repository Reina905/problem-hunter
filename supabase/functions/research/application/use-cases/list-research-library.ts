import { LibraryPageSchema, type LibraryPage } from "@problem-hunter/contracts";
import type { Principal } from "../../domain/principal.ts";
import type { ApplicationSettings } from "../application-settings.ts";
import { ApplicationError } from "../errors.ts";
import { decodeLibraryCursor, encodeLibraryCursor } from "../library-cursor.ts";
import type { LibraryPosition, ResearchLibraryReader } from "../ports/research-library-reader.ts";
import { toSessionView } from "../session-view.ts";

export interface ListResearchLibraryDeps {
  readonly reader: ResearchLibraryReader;
  readonly settings: Pick<ApplicationSettings, "libraryPageSizeMax">;
}

export interface ListResearchLibraryInput {
  readonly limit: number;
  readonly cursor?: string;
  readonly saved?: boolean;
}

/**
 * Lists the sessions of the verified user, newest first (Req 24). Rows are
 * selected by the Principal's user identifier only. The page holds
 * Session_Views, so it carries no owner, anonymous session, or credential.
 */
export function makeListResearchLibrary(deps: ListResearchLibraryDeps) {
  return async function listResearchLibrary(
    principal: Principal,
    input: ListResearchLibraryInput,
  ): Promise<LibraryPage> {
    if (principal.kind !== "user") throw new ApplicationError("AUTHENTICATION_REQUIRED");

    const { limit, cursor, saved } = input;
    if (!Number.isInteger(limit) || limit < 1 || limit > deps.settings.libraryPageSizeMax) {
      throw new ApplicationError("VALIDATION_FAILED");
    }
    if (saved !== undefined && typeof saved !== "boolean") {
      throw new ApplicationError("VALIDATION_FAILED");
    }
    let after: LibraryPosition | null = null;
    if (cursor !== undefined) {
      if (typeof cursor !== "string") throw new ApplicationError("VALIDATION_FAILED");
      after = decodeLibraryCursor(cursor);
      if (after === null) throw new ApplicationError("VALIDATION_FAILED");
    }

    const rows = await deps.reader.listUserSessions({
      userId: principal.userId,
      limit,
      savedOnly: saved === true,
      after,
    });

    const page = {
      items: rows.sessions.map(toSessionView),
      nextCursor: rows.hasMore && rows.last !== null ? encodeLibraryCursor(rows.last) : null,
    };
    const parsed = LibraryPageSchema.safeParse(page);
    if (!parsed.success) throw new ApplicationError("INTERNAL_ERROR");
    return parsed.data;
  };
}
