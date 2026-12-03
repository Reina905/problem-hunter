import { ResultsOverviewSchema } from "@problem-hunter/contracts";
import { describe } from "vitest";
import { describeResultsRoute } from "../_shared/results-route.test-support.ts";
import { makeResearchResultsHandler } from "./index.ts";

describe("research-results route", () => {
  describeResultsRoute({
    route: "research-results",
    build: (composition, options) => makeResearchResultsHandler(composition, options),
    dataSchema: ResultsOverviewSchema,
    query: (seeded) => new URLSearchParams({ sessionId: seeded.sessionId }),
    missingResource: () => [],
    malformed: () => [],
  });
});
