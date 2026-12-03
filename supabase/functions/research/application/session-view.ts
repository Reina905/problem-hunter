import type { SessionView } from "@problem-hunter/contracts";
import type { ResearchSession } from "../domain/research-session.ts";

/**
 * Maps a session to its public representation. Fields are copied explicitly so
 * owner, credential, and failure-cause data can never leak into the view.
 * `failureCode` is present only when the session has a failure record.
 */
export function toSessionView(session: ResearchSession): SessionView {
  const base = {
    id: session.id,
    status: session.status,
    configuration: {
      ...session.configuration,
      languages: [...session.configuration.languages],
    },
    scope: session.scope,
    isSaved: session.isSaved,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  };
  return session.failure === null ? base : { ...base, failureCode: session.failure.code };
}
