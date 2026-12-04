import type { ConfigurationInput, SessionStatus } from "@problem-hunter/contracts";
import { makeAdvanceResearchSession } from "../application/use-cases/advance-research-session.ts";
import { makeCreateResearchSession } from "../application/use-cases/create-research-session.ts";
import { makeFailResearchSession } from "../application/use-cases/fail-research-session.ts";
import { makeGetResearchStatus } from "../application/use-cases/get-research-status.ts";
import { makeDeleteResearchSession } from "../application/use-cases/delete-research-session.ts";
import { makeSaveResearchSession } from "../application/use-cases/save-research-session.ts";
import type { ResearchCoreSettings } from "../application/settings.ts";
import type { ResearchConfiguration } from "../domain/configuration.ts";
import type { FailureRecord } from "../domain/failure.ts";
import type { Owner } from "../domain/owner.ts";
import type { Principal } from "../domain/principal.ts";
import { restoreResearchSession, type ResearchSession } from "../domain/research-session.ts";
import { FixedClock } from "./fixed-clock.ts";
import { FixedCredentialGenerator } from "./fixed-credential-generator.ts";
import { InMemoryAnonymousSessionRepository } from "./in-memory-anonymous-session-repository.ts";
import {
  type FailureHooks,
  InMemoryResearchSessionRepository,
} from "./in-memory-research-session-repository.ts";
import { InMemoryStageScheduler } from "./in-memory-stage-scheduler.ts";
import { SequentialIdGenerator } from "./sequential-id-generator.ts";
import { StubCredentialHasher } from "./stub-credential-hasher.ts";
import { makeCancelResearchSession } from "../application/use-cases/cancel-research-session.ts";

/** Reference values: TTL 86400 s, active caps 1 anonymous / 3 user, scope limits 40/24/20/16/3. */
export const DEFAULT_TEST_SETTINGS: ResearchCoreSettings = Object.freeze({
  anonymousSessionTtlSeconds: 86400,
  userMaxActiveSessions: 3,
  anonymousMaxActiveSessions: 1,
  scopeLimits: Object.freeze({
    maxSources: 40,
    maxQueries: 24,
    maxExtractions: 20,
    maxAnalyses: 16,
    maxConcurrency: 3,
  }),
});

export const VALID_CONFIGURATION_INPUT: ConfigurationInput = {
  audience: "Freelance designers",
  region: "Latin America",
  languages: ["en", "es"],
};

export const VALID_CONFIGURATION: ResearchConfiguration = {
  audience: "Freelance designers",
  region: "Latin America",
  languages: ["en", "es"],
};

export interface TestHarnessOptions {
  /** Partial overrides merged over `DEFAULT_TEST_SETTINGS` (scopeLimits merged too). */
  readonly settings?: Partial<Omit<ResearchCoreSettings, "scopeLimits">> & {
    readonly scopeLimits?: Partial<ResearchCoreSettings["scopeLimits"]>;
  };
  /** Failure hooks passed to the in-memory session repository. */
  readonly hooks?: FailureHooks;
  readonly initialTime?: Date;
}

export interface SeedSessionOptions {
  readonly id?: string;
  readonly owner?: Owner;
  readonly status?: SessionStatus;
  /** Required shape for `failed`; defaults to `internal_error` at `pending`. */
  readonly failure?: FailureRecord;
  readonly isSaved?: boolean;
  readonly configuration?: ResearchConfiguration;
}

export interface CreatedAnonymousSession {
  readonly credential: string;
  readonly principal: Principal;
  readonly anonymousSessionId: string;
  readonly owner: Owner;
  readonly sessionId: string;
}

/** Test-only. Never exported by `mod.ts`. */
export function makeTestHarness(options: TestHarnessOptions = {}) {
  const settings: ResearchCoreSettings = {
    ...DEFAULT_TEST_SETTINGS,
    ...options.settings,
    scopeLimits: { ...DEFAULT_TEST_SETTINGS.scopeLimits, ...options.settings?.scopeLimits },
  };

  const clock = new FixedClock(options.initialTime);
  const ids = new SequentialIdGenerator();
  const credentials = new FixedCredentialGenerator();
  const hasher = new StubCredentialHasher();
  const repo = new InMemoryResearchSessionRepository(options.hooks);
  const anonymousRepo = new InMemoryAnonymousSessionRepository();
  const scheduler = new InMemoryStageScheduler();

  const createResearchSession = makeCreateResearchSession({
    repo,
    anonymousRepo,
    scheduler,
    clock,
    ids,
    credentials,
    hasher,
    settings,
  });
  const getResearchStatus = makeGetResearchStatus({ repo, anonymousRepo, clock, hasher });
  const saveResearchSession = makeSaveResearchSession({ repo, anonymousRepo, hasher, clock });
  const deleteResearchSession = makeDeleteResearchSession({ repo });
  const advanceResearchSession = makeAdvanceResearchSession({ repo, scheduler, clock });
  const failResearchSession = makeFailResearchSession({ repo, clock });
  const cancelResearchSession = makeCancelResearchSession({
    getResearchStatus,
    failResearchSession,
  });

  const userPrincipal = (userId = "user-1"): Principal => ({ kind: "user", userId });
  const anonymousPrincipal = (anonymousCredential?: string): Principal =>
    anonymousCredential === undefined
      ? { kind: "anonymous" }
      : { kind: "anonymous", anonymousCredential };
  const systemPrincipal = (): Principal => ({ kind: "system" });

  /**
   * Inserts a session directly in `status`, bypassing the use cases and the
   * active cap. Resets nothing on the scheduler.
   */
  async function seedSession(seed: SeedSessionOptions = {}): Promise<ResearchSession> {
    const status = seed.status ?? "pending";
    const now = clock.now();
    const session = restoreResearchSession({
      id: seed.id ?? ids.nextId(),
      owner: seed.owner ?? { kind: "user", userId: "user-1" },
      configuration: seed.configuration ?? VALID_CONFIGURATION,
      scope: "standard",
      status,
      failure:
        status === "failed"
          ? (seed.failure ?? { code: "internal_error", failedAtStatus: "pending" })
          : null,
      isSaved: seed.isSaved ?? false,
      createdAt: now,
      updatedAt: now,
    });
    const inserted = await repo.insertIfUnderActiveCap(session, Number.MAX_SAFE_INTEGER);
    if (!inserted.applied) throw new Error("seedSession: insert unexpectedly not applied");
    return session;
  }

  /**
   * Creates an anonymous session through the real use case and returns the
   * once-only credential with a principal that presents it.
   */
  async function createAnonymousSession(
    input: ConfigurationInput = VALID_CONFIGURATION_INPUT,
  ): Promise<CreatedAnonymousSession> {
    const result = await createResearchSession(input, anonymousPrincipal());
    const credential = result.anonymousCredential;
    if (credential === undefined) throw new Error("createAnonymousSession: no credential returned");
    const record = await anonymousRepo.findByCredentialHash(await hasher.hash(credential));
    if (record === null) throw new Error("createAnonymousSession: record missing");
    return {
      credential,
      principal: anonymousPrincipal(credential),
      anonymousSessionId: record.id,
      owner: { kind: "anonymous", anonymousSessionId: record.id },
      sessionId: result.session.id,
    };
  }

  return {
    settings,
    // Doubles, exposed for failure injection and time control.
    clock,
    ids,
    credentials,
    hasher,
    repo,
    anonymousRepo,
    scheduler,
    // Use cases.
    createResearchSession,
    getResearchStatus,
    saveResearchSession,
    deleteResearchSession,
    advanceResearchSession,
    failResearchSession,
    cancelResearchSession,
    // Helpers.
    userPrincipal,
    anonymousPrincipal,
    systemPrincipal,
    seedSession,
    createAnonymousSession,
  };
}

export type TestHarness = ReturnType<typeof makeTestHarness>;
