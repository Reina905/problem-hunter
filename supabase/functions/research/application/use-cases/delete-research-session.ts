import type { Principal } from "../../domain/principal.ts";
import { ApplicationError } from "../errors.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";

export interface DeleteResearchSessionDeps {
  readonly repo: Pick<ResearchSessionRepository, "deleteTerminalForUser">;
}

/**
 * Permanently deletes a finished session owned by a registered user. The owner is the
 * verified principal, never a client value. A missing session and another owner's session
 * are indistinguishable (NOT_FOUND). A running session is refused (RESEARCH_NOT_COMPLETE);
 * the user must stop it first.
 */
export function makeDeleteResearchSession(deps: DeleteResearchSessionDeps) {
  return async function deleteResearchSession(
    sessionId: string,
    principal: Principal,
  ): Promise<{ readonly deleted: true; readonly sessionId: string }> {
    if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");
    if (principal.kind !== "user") throw new ApplicationError("AUTHENTICATION_REQUIRED");
    const outcome = await deps.repo.deleteTerminalForUser(sessionId, principal.userId);
    if (outcome === "not_found") throw new ApplicationError("NOT_FOUND");
    if (outcome === "active") throw new ApplicationError("RESEARCH_NOT_COMPLETE");
    return { deleted: true, sessionId };
  };
}
