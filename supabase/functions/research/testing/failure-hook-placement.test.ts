// Feature: research-core, Property 9: No Interleaving_Point exists in a Conditional_Operation
// **Validates: Requirements 15.7, 15.8, 16.12**
import { describe, expect, it } from "vitest";
import type { ResearchConfiguration } from "../domain/configuration.ts";
import type { Owner } from "../domain/owner.ts";
import { createResearchSession, type ResearchSession } from "../domain/research-session.ts";
import {
  type FailureHooks,
  InMemoryResearchSessionRepository,
  type RepositoryOperationName,
} from "./in-memory-research-session-repository.ts";

const configuration: ResearchConfiguration = {
  audience: "Freelance designers",
  region: "Chile",
  languages: ["es", "en"],
};
const now = new Date("2025-01-01T00:00:00.000Z");
const later = new Date("2025-01-01T01:00:00.000Z");
const alice: Owner = { kind: "user", userId: "user-alice" };
const bob: Owner = { kind: "user", userId: "user-bob" };

const build = (id: string, owner: Owner): ResearchSession =>
  createResearchSession({ id, owner, configuration, now });

const ownerKey = (owner: Owner): string =>
  owner.kind === "user" ? `user:${owner.userId}` : `anon:${owner.anonymousSessionId}`;
const project = (session: ResearchSession | null): string =>
  session === null ? "absent" : `${session.status}|${ownerKey(session.owner)}`;

type Placement = "noop" | "delay-after" | "throw-before" | "throw-after";
const placements: readonly Placement[] = ["noop", "delay-after", "throw-before", "throw-after"];

interface LogEntry {
  readonly event: "before" | "after";
  readonly operation: RepositoryOperationName;
  /** Stored state of the inspected session, read synchronously when the hook ran. */
  readonly state: Promise<ResearchSession | null>;
}

/** Repository whose hooks record every invocation together with the stored state at that instant. */
function instrumented(placement: Placement, inspectedId: string) {
  const log: LogEntry[] = [];
  let armed = false;
  let inspecting = false;

  // findById reads synchronously, so the returned promise holds the state at call time.
  const snapshot = (): Promise<ResearchSession | null> => {
    inspecting = true;
    try {
      return repository.findById(inspectedId);
    } finally {
      inspecting = false;
    }
  };

  const hooks: FailureHooks = {
    before(operation) {
      if (!armed || inspecting) return;
      log.push({ event: "before", operation, state: snapshot() });
      if (placement === "throw-before") throw new Error("injected before failure");
    },
    async after(operation) {
      if (!armed || inspecting) return;
      log.push({ event: "after", operation, state: snapshot() });
      if (placement === "throw-after") throw new Error("injected after failure");
      if (placement === "delay-after") await new Promise((resolve) => setTimeout(resolve, 15));
    },
  };
  const repository: InMemoryResearchSessionRepository = new InMemoryResearchSessionRepository(
    hooks,
  );
  return {
    repository,
    log,
    arm: () => {
      armed = true;
    },
    disarm: () => {
      armed = false;
    },
  };
}

interface Scenario {
  readonly name: string;
  readonly operation: RepositoryOperationName;
  readonly inspectedId: string;
  readonly applies: boolean;
  setup(repository: InMemoryResearchSessionRepository): Promise<unknown>;
  run(repository: InMemoryResearchSessionRepository, call: number): Promise<{ applied: boolean }>;
  /** Projection of the inspected session before and after a committed write. */
  readonly initial: string;
  readonly committed: string;
}

const scenarios: readonly Scenario[] = [
  {
    name: "insertIfUnderActiveCap (applied)",
    operation: "insertIfUnderActiveCap",
    inspectedId: "s1",
    applies: true,
    setup: async () => {},
    run: (repo, call) => repo.insertIfUnderActiveCap(build(call === 0 ? "s1" : "s2", alice), 1),
    initial: "absent",
    committed: "pending|user:user-alice",
  },
  {
    name: "insertIfUnderActiveCap (cap reached)",
    operation: "insertIfUnderActiveCap",
    inspectedId: "s1",
    applies: false,
    setup: (repo) => repo.insertIfUnderActiveCap(build("existing", alice), 1),
    run: (repo, call) => repo.insertIfUnderActiveCap(build(call === 0 ? "s1" : "s2", alice), 1),
    initial: "absent",
    committed: "absent",
  },
  {
    name: "conditionalUpdateStatus (applied)",
    operation: "conditionalUpdateStatus",
    inspectedId: "s1",
    applies: true,
    setup: (repo) => repo.insertIfUnderActiveCap(build("s1", alice), 5),
    run: (repo) =>
      repo.conditionalUpdateStatus(
        "s1",
        "pending",
        { status: "audience_research", failure: null },
        later,
      ),
    initial: "pending|user:user-alice",
    committed: "audience_research|user:user-alice",
  },
  {
    name: "conditionalUpdateStatus (stale expected status)",
    operation: "conditionalUpdateStatus",
    inspectedId: "s1",
    applies: false,
    setup: (repo) => repo.insertIfUnderActiveCap(build("s1", alice), 5),
    run: (repo) =>
      repo.conditionalUpdateStatus(
        "s1",
        "pain_discovery",
        { status: "pain_validation", failure: null },
        later,
      ),
    initial: "pending|user:user-alice",
    committed: "pending|user:user-alice",
  },
  {
    name: "conditionalChangeOwner (applied)",
    operation: "conditionalChangeOwner",
    inspectedId: "s1",
    applies: true,
    setup: (repo) => repo.insertIfUnderActiveCap(build("s1", alice), 5),
    run: (repo) => repo.conditionalChangeOwner("s1", alice, bob, later),
    initial: "pending|user:user-alice",
    committed: "pending|user:user-bob",
  },
  {
    name: "conditionalChangeOwner (owner mismatch)",
    operation: "conditionalChangeOwner",
    inspectedId: "s1",
    applies: false,
    setup: (repo) => repo.insertIfUnderActiveCap(build("s1", alice), 5),
    run: (repo) => repo.conditionalChangeOwner("s1", bob, bob, later),
    initial: "pending|user:user-alice",
    committed: "pending|user:user-alice",
  },
];

describe("Failure_Hook placement: no Interleaving_Point in a Conditional_Operation", () => {
  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      for (const placement of placements) {
        it(`hook placement ${placement}: before runs only before the read, after only after the write`, async () => {
          const { repository, log, arm, disarm } = instrumented(placement, scenario.inspectedId);
          await scenario.setup(repository);
          arm();

          const outcome = scenario.run(repository, 0);

          if (placement === "throw-before") {
            await expect(outcome).rejects.toThrow("injected before failure");
          } else if (placement === "throw-after") {
            await expect(outcome).rejects.toThrow("injected after failure");
          } else {
            expect((await outcome).applied).toBe(scenario.applies);
          }

          disarm();
          const before = log.find((entry) => entry.event === "before");
          const after = log.find((entry) => entry.event === "after");
          expect(before).toBeDefined();
          // The state seen by `before` is the state prior to the operation.
          expect(project(await before!.state)).toBe(scenario.initial);

          if (placement === "throw-before") {
            // Nothing after `before`: no read, no write, no `after`, and state is unchanged.
            expect(log.map((entry) => entry.event)).toEqual(["before"]);
            expect(project(await repository.findById(scenario.inspectedId))).toBe(scenario.initial);
            return;
          }

          // Exactly one before followed by exactly one after, with nothing recorded in between.
          expect(log.map((entry) => entry.event)).toEqual(["before", "after"]);
          // `after` observes the committed write already (or the untouched state when not applied).
          expect(project(await after!.state)).toBe(scenario.committed);
          // A throwing `after` does not undo the committed write.
          expect(project(await repository.findById(scenario.inspectedId))).toBe(scenario.committed);
        });
      }

      it("a call started right after a delayed after sees the committed write", async () => {
        const { repository, log, arm } = instrumented("delay-after", scenario.inspectedId);
        await scenario.setup(repository);
        arm();

        const first = scenario.run(repository, 0);
        // `first` is suspended inside its delayed `after`; start the second call right away.
        const second = scenario.run(repository, 1);

        // Sequence is strictly before/after of call 1, then before/after of call 2.
        expect(log.map((entry) => entry.event)).toEqual(["before", "after", "before", "after"]);
        expect(project(await log[2]!.state)).toBe(scenario.committed);

        const [firstResult, secondResult] = await Promise.all([first, second]);
        expect(firstResult.applied).toBe(scenario.applies);
        // Either the first call took the only slot, or nothing was applicable to begin with.
        expect(secondResult.applied).toBe(false);
      });
    });
  }
});
