// Feature: application, Property 6: The Export_Limiter counts distinct operations, repeats for free, and stays atomic
// Feature: application, Property 13: The library reader orders and pages without gaps or repeats
import { restoreResearchSession } from "../../domain/research-session.ts";
import { InMemoryExportLimiter } from "../in-memory-export-limiter.ts";
import { InMemoryResearchLibraryReader } from "../in-memory-research-library-reader.ts";
import { VALID_CONFIGURATION } from "../test-harness.ts";
import { runExportLimiterContractSuite } from "./export-limiter.contract.ts";
import {
  type LibraryHarness,
  runResearchLibraryReaderContractSuite,
} from "./research-library-reader.contract.ts";

runExportLimiterContractSuite(() => new InMemoryExportLimiter());

runResearchLibraryReaderContractSuite((): LibraryHarness => {
  const reader = new InMemoryResearchLibraryReader();
  return {
    reader,
    seed: (seed) => {
      const owner =
        seed.userId !== undefined
          ? ({ kind: "user", userId: seed.userId } as const)
          : ({ kind: "anonymous", anonymousSessionId: seed.anonymousSessionId ?? "" } as const);
      reader.add(
        restoreResearchSession({
          id: seed.id,
          owner,
          configuration: VALID_CONFIGURATION,
          scope: "standard",
          status: "pending",
          failure: null,
          isSaved: seed.isSaved,
          createdAt: seed.createdAt,
          updatedAt: seed.createdAt,
        }),
      );
      return Promise.resolve();
    },
  };
});
