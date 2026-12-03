import { PainPointDetailSchema } from "@problem-hunter/contracts";
import { describe } from "vitest";
import { describeResultsRoute, MISSING_ID } from "../_shared/results-route.test-support.ts";
import { makePainPointDetailHandler } from "./index.ts";

describe("pain-point-detail route", () => {
  describeResultsRoute({
    route: "pain-point-detail",
    build: (composition, options) => makePainPointDetailHandler(composition, options),
    dataSchema: PainPointDetailSchema,
    query: (seeded) =>
      new URLSearchParams({ sessionId: seeded.sessionId, painPointId: seeded.painPointId }),
    missingResource: (owned, foreign) => [
      new URLSearchParams({ sessionId: owned.sessionId, painPointId: foreign.painPointId }),
      new URLSearchParams({ sessionId: owned.sessionId, painPointId: MISSING_ID }),
    ],
    malformed: (owned) => [
      `sessionId=${owned.sessionId}`,
      `sessionId=${owned.sessionId}&painPointId=nope`,
      `sessionId=${owned.sessionId}&painPointId=`,
    ],
  });
});
