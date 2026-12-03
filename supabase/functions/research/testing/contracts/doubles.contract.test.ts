import { FixedClock } from "../fixed-clock.ts";
import { FixedCredentialGenerator } from "../fixed-credential-generator.ts";
import { InMemoryAnonymousSessionRepository } from "../in-memory-anonymous-session-repository.ts";
import { InMemoryResearchSessionRepository } from "../in-memory-research-session-repository.ts";
import { InMemoryStageScheduler } from "../in-memory-stage-scheduler.ts";
import { SequentialIdGenerator } from "../sequential-id-generator.ts";
import { StubCredentialHasher } from "../stub-credential-hasher.ts";
import { runAnonymousSessionRepositoryContractSuite } from "./anonymous-session-repository.contract.ts";
import { runClockContractSuite } from "./clock.contract.ts";
import { runCredentialGeneratorContractSuite } from "./credential-generator.contract.ts";
import { runCredentialHasherContractSuite } from "./credential-hasher.contract.ts";
import { runIdGeneratorContractSuite } from "./id-generator.contract.ts";
import { runResearchSessionRepositoryContractSuite } from "./research-session-repository.contract.ts";
import { runStageSchedulerContractSuite } from "./stage-scheduler.contract.ts";

// Each in-memory double must satisfy the same contract as its production port.
runResearchSessionRepositoryContractSuite(() => new InMemoryResearchSessionRepository());
runAnonymousSessionRepositoryContractSuite(() => new InMemoryAnonymousSessionRepository());
runStageSchedulerContractSuite(() => new InMemoryStageScheduler());
runClockContractSuite(() => new FixedClock());
runIdGeneratorContractSuite(() => new SequentialIdGenerator());
// The fixed generator is deterministic but still yields distinct, 43-character values.
runCredentialGeneratorContractSuite(() => new FixedCredentialGenerator());
runCredentialHasherContractSuite(() => new StubCredentialHasher());
