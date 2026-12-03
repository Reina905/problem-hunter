import { runClockContractSuite } from "../testing/contracts/clock.contract.ts";
import { runCredentialGeneratorContractSuite } from "../testing/contracts/credential-generator.contract.ts";
import { runCredentialHasherContractSuite } from "../testing/contracts/credential-hasher.contract.ts";
import { runIdGeneratorContractSuite } from "../testing/contracts/id-generator.contract.ts";
import { cryptoCredentialGenerator } from "./crypto-credential-generator.ts";
import { cryptoIdGenerator } from "./crypto-id-generator.ts";
import { subtleCredentialHasher } from "./subtle-credential-hasher.ts";
import { systemClock } from "./system-clock.ts";

// The production defaults must satisfy the same contracts as the test doubles.
runClockContractSuite(() => systemClock);
runIdGeneratorContractSuite(() => cryptoIdGenerator);
runCredentialGeneratorContractSuite(() => cryptoCredentialGenerator);
runCredentialHasherContractSuite(() => subtleCredentialHasher);
