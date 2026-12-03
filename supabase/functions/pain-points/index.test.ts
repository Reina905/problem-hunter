import { PainPointListSchema } from "@problem-hunter/contracts";
import { describe } from "vitest";
import { describeResultsRoute } from "../_shared/results-route.test-support.ts";
import { makePainPointsHandler } from "./index.ts";

describe("pain-points route", () => {
  describeResultsRoute({
    route: "pain-points",
    build: (composition, options) => makePainPointsHandler(composition, options),
    dataSchema: PainPointListSchema,
    query: (seeded) => new URLSearchParams({ sessionId: seeded.sessionId }),
    missingResource: () => [],
    malformed: () => [],
  });
});
