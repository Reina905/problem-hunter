import type { SessionView } from "@problem-hunter/contracts";
import type { Owner } from "../../domain/owner.ts";
import { sameOwner } from "../../domain/owner.ts";
import type { Principal } from "../../domain/principal.ts";
import { ApplicationError } from "../errors.ts";
import type { AnonymousSessionRepository } from "../ports/anonymous-session-repository.ts";
import type { Clock } from "../ports/clock.ts";
import type { CredentialHasher } from "../ports/credential-hasher.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import { toSessionView } from "../session-view.ts";

export interface GetResearchStatusDeps {
  repo: ResearchSessionRepository;
  anonymousRepo: AnonymousSessionRepository;
  clock: Clock;
  hasher: CredentialHasher;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function makeGetResearchStatus(
  deps: GetResearchStatusDeps,
): (sessionId: string, principal: Principal) => Promise<SessionView> {
  return async function execute(sessionId, principal) {
    if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");
    if (typeof sessionId !== "string" || !UUID_PATTERN.test(sessionId)) {
      throw new ApplicationError("VALIDATION_FAILED");
    }

    let owner: Owner;
    if (principal.kind === "user") {
      owner = { kind: "user", userId: principal.userId };
    } else {
      if (!principal.anonymousCredential) throw new ApplicationError("AUTHENTICATION_REQUIRED");
      const hash = await deps.hasher.hash(principal.anonymousCredential);
      const record = await deps.anonymousRepo.findByCredentialHash(hash);
      if (!record || record.expiresAt <= deps.clock.now()) {
        throw new ApplicationError("AUTHENTICATION_REQUIRED");
      }
      owner = { kind: "anonymous", anonymousSessionId: record.id };
    }

    const session = await deps.repo.findById(sessionId);
    // Missing and owned-by-another are indistinguishable (Req 8.2).
    if (!session || !sameOwner(session.owner, owner)) throw new ApplicationError("NOT_FOUND");
    return toSessionView(session);
  };
}
