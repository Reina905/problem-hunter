import { AuditViewSchema } from "@problem-hunter/contracts";
import { describe } from "vitest";
import { describeResultsRoute, MISSING_ID } from "../_shared/results-route.test-support.ts";
import { makeOpportunityAuditHandler } from "./index.ts";

describe("opportunity-audit route", () => {
  describeResultsRoute({
    route: "opportunity-audit",
    build: (composition, options) => makeOpportunityAuditHandler(composition, options),
    dataSchema: AuditViewSchema,
    query: (seeded) =>
      new URLSearchParams({ sessionId: seeded.sessionId, opportunityId: seeded.opportunityId }),
    missingResource: (owned, foreign) => [
      new URLSearchParams({ sessionId: owned.sessionId, opportunityId: foreign.opportunityId }),
      new URLSearchParams({ sessionId: owned.sessionId, opportunityId: MISSING_ID }),
    ],
    malformed: (owned) => [
      `sessionId=${owned.sessionId}`,
      `sessionId=${owned.sessionId}&opportunityId=nope`,
      `sessionId=${owned.sessionId}&opportunityId=`,
    ],
  });
});
