import { OpportunityListSchema } from "@problem-hunter/contracts";
import { describe } from "vitest";
import { describeResultsRoute, MISSING_ID } from "../_shared/results-route.test-support.ts";
import { makeOpportunitiesHandler } from "./index.ts";

describe("opportunities route", () => {
  describeResultsRoute({
    route: "opportunities",
    build: (composition, options) => makeOpportunitiesHandler(composition, options),
    dataSchema: OpportunityListSchema,
    query: (seeded) => new URLSearchParams({ sessionId: seeded.sessionId }),
    // The optional painPointId filter names a Pain_Point of another session or none at all.
    missingResource: (owned, foreign) => [
      new URLSearchParams({ sessionId: owned.sessionId, painPointId: foreign.painPointId }),
      new URLSearchParams({ sessionId: owned.sessionId, painPointId: MISSING_ID }),
    ],
    malformed: (owned) => [`sessionId=${owned.sessionId}&painPointId=nope`],
  });
});
