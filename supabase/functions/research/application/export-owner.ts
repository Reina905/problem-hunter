import type { Owner } from "../domain/owner.ts";
import type { Principal } from "../domain/principal.ts";
import { ApplicationError } from "./errors.ts";
import type { AnonymousSessionRepository } from "./ports/anonymous-session-repository.ts";
import type { Clock } from "./ports/clock.ts";
import type { CredentialHasher } from "./ports/credential-hasher.ts";

export interface ExportOwnerResolverDeps {
  readonly anonymousRepo: AnonymousSessionRepository;
  readonly hasher: CredentialHasher;
  readonly clock: Clock;
}

/**
 * Resolves the Owner of an Export_Usage from the verified Principal only
 * (Decision DD5, Req 27.3). A user Principal yields its user identifier; an
 * anonymous Principal yields the Anonymous_Session found by credential hash.
 * No identifier supplied by the client is read. An absent, unknown, or
 * expired credential is AUTHENTICATION_REQUIRED; a system Principal is FORBIDDEN.
 */
export function makeExportOwnerResolver(
  deps: ExportOwnerResolverDeps,
): (principal: Principal) => Promise<Owner> {
  return async function resolveExportOwner(principal) {
    if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");
    if (principal.kind === "user") return { kind: "user", userId: principal.userId };

    if (!principal.anonymousCredential) throw new ApplicationError("AUTHENTICATION_REQUIRED");
    const hash = await deps.hasher.hash(principal.anonymousCredential);
    const record = await deps.anonymousRepo.findByCredentialHash(hash);
    if (!record || record.expiresAt <= deps.clock.now()) {
      throw new ApplicationError("AUTHENTICATION_REQUIRED");
    }
    return { kind: "anonymous", anonymousSessionId: record.id };
  };
}
