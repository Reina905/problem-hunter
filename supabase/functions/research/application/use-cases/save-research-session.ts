import type { SessionView } from "@problem-hunter/contracts";
import { sameOwner, type Owner } from "../../domain/owner.ts";
import type { Principal } from "../../domain/principal.ts";
import { ApplicationError } from "../errors.ts";
import type { AnonymousSessionRepository } from "../ports/anonymous-session-repository.ts";
import type { Clock } from "../ports/clock.ts";
import type { CredentialHasher } from "../ports/credential-hasher.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import { toSessionView } from "../session-view.ts";

export interface SaveResearchSessionDeps {
  readonly repo: ResearchSessionRepository;
  readonly anonymousRepo: AnonymousSessionRepository;
  readonly hasher: CredentialHasher;
  readonly clock: Clock;
}

/**
 * Saves a session for a registered user. With an `anonymousCredential`, first
 * transfers ownership from that Anonymous_Session to the user (Req 11).
 * A session that is already saved is rejected with ALREADY_SAVED and nothing changes.
 * A stale or foreign ownership claim is
 * indistinguishable from a missing session (NOT_FOUND, Req 8.2).
 */
export function makeSaveResearchSession(deps: SaveResearchSessionDeps) {
  return async function saveResearchSession(
    sessionId: string,
    principal: Principal,
    anonymousCredential?: string,
  ): Promise<SessionView> {
    if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");
    if (principal.kind !== "user") throw new ApplicationError("AUTHENTICATION_REQUIRED");

    const now = deps.clock.now();
    const userOwner: Owner = { kind: "user", userId: principal.userId };

    if (anonymousCredential === undefined) {
      const current = await deps.repo.findById(sessionId);
      if (!current || !sameOwner(current.owner, userOwner)) {
        throw new ApplicationError("NOT_FOUND");
      }
      if (current.isSaved) throw new ApplicationError("ALREADY_SAVED");
      const saved = await deps.repo.setSaved(sessionId, true, now);
      if (!saved) throw new ApplicationError("NOT_FOUND");
      return toSessionView(saved);
    }

    const hash = await deps.hasher.hash(anonymousCredential);
    const record = await deps.anonymousRepo.findByCredentialHash(hash);
    if (!record || record.expiresAt <= now) throw new ApplicationError("AUTHENTICATION_REQUIRED");

    const expectedOwner: Owner = { kind: "anonymous", anonymousSessionId: record.id };
    const result = await deps.repo.conditionalChangeOwner(sessionId, expectedOwner, userOwner, now);
    if (!result.applied) throw new ApplicationError("NOT_FOUND");

    const saved = await deps.repo.setSaved(sessionId, true, now);
    if (!saved) throw new ApplicationError("NOT_FOUND");
    return toSessionView(saved);
  };
}
