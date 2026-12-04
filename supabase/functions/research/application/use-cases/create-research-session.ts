import {
  ResearchConfigurationSchema,
  type ConfigurationInput,
  type SessionView,
} from "@problem-hunter/contracts";

import type { Owner } from "../../domain/owner.ts";
import type { Principal } from "../../domain/principal.ts";
import { createResearchSession } from "../../domain/research-session.ts";
import { ApplicationError } from "../errors.ts";
import type { AnonymousSessionRepository } from "../ports/anonymous-session-repository.ts";
import type { Clock } from "../ports/clock.ts";
import type { CredentialGenerator } from "../ports/credential-generator.ts";
import type { CredentialHasher } from "../ports/credential-hasher.ts";
import type { IdGenerator } from "../ports/id-generator.ts";
import type { ResearchSessionRepository } from "../ports/research-session-repository.ts";
import type { StageScheduler } from "../ports/stage-scheduler.ts";
import { toSessionView } from "../session-view.ts";
import type { ResearchCoreSettings } from "../settings.ts";

export interface CreateResearchSessionDeps {
  readonly repo: ResearchSessionRepository;
  readonly anonymousRepo: AnonymousSessionRepository;
  readonly scheduler: StageScheduler;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly credentials: CredentialGenerator;
  readonly hasher: CredentialHasher;
  readonly settings: ResearchCoreSettings;
}

export interface CreateResearchSessionResult {
  readonly session: SessionView;
  /** Present only when a new Anonymous_Session was created; returned exactly once. */
  readonly anonymousCredential?: string;
  /** Present only for Anonymous_Sessions (new or existing): the server-side expiry. */
  readonly anonymousExpiresAt?: Date;
}

export function makeCreateResearchSession(
  deps: CreateResearchSessionDeps,
): (input: ConfigurationInput, principal: Principal) => Promise<CreateResearchSessionResult> {
  return async function createResearchSessionUseCase(input, principal) {
    if (principal.kind === "system") throw new ApplicationError("FORBIDDEN");

    const parsed = ResearchConfigurationSchema.safeParse(input);
    if (!parsed.success) throw new ApplicationError("VALIDATION_FAILED");

    const now = deps.clock.now();
    let owner: Owner;
    let anonymousCredential: string | undefined;
    let anonymousExpiresAt: Date | undefined;

    if (principal.kind === "user") {
      owner = { kind: "user", userId: principal.userId };
    } else if (principal.anonymousCredential !== undefined) {
      const credentialHash = await deps.hasher.hash(principal.anonymousCredential);
      const record = await deps.anonymousRepo.findByCredentialHash(credentialHash);
      if (record === null || record.expiresAt.getTime() <= now.getTime()) {
        throw new ApplicationError("AUTHENTICATION_REQUIRED");
      }
      owner = { kind: "anonymous", anonymousSessionId: record.id };
      anonymousExpiresAt = record.expiresAt;
    } else {
      const anonymousSessionId = deps.ids.nextId();
      anonymousCredential = deps.credentials.generate();
      const credentialHash = await deps.hasher.hash(anonymousCredential);
      const expiresAt = new Date(now.getTime() + deps.settings.anonymousSessionTtlSeconds * 1000);
      anonymousExpiresAt = expiresAt;
      await deps.anonymousRepo.create({
        id: anonymousSessionId,
        credentialHash,
        createdAt: now,
        expiresAt,
      });
      owner = { kind: "anonymous", anonymousSessionId };
    }

    const maxActive =
      owner.kind === "user"
        ? deps.settings.userMaxActiveSessions
        : deps.settings.anonymousMaxActiveSessions;

    const session = createResearchSession({
      id: deps.ids.nextId(),
      owner,
      configuration: parsed.data,
      now,
    });

    const inserted = await deps.repo.insertIfUnderActiveCap(session, maxActive);
    if (!inserted.applied) throw new ApplicationError("LIMIT_EXCEEDED");

    const scheduled = await deps.scheduler.requestStage(session.id, "audience_research");
    if (!scheduled.ok) {
      await deps.repo.conditionalUpdateStatus(
        session.id,
        "pending",
        { status: "failed", failure: { code: "internal_error", failedAtStatus: "pending" } },
        deps.clock.now(),
      );
      throw new ApplicationError("INTERNAL_ERROR", scheduled.cause);
    }

    const view = toSessionView(session);
    return {
      session: view,
      ...(anonymousCredential === undefined ? {} : { anonymousCredential }),
      ...(anonymousExpiresAt === undefined ? {} : { anonymousExpiresAt }),
    };
  };
}
