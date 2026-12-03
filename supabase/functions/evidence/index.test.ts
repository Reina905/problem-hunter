import { EvidencePageSchema, ResultsEnvelopeSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import {
  asUser,
  describeResultsRoute,
  makeWorld,
  MARKUP_EXCERPT,
  MISSING_ID,
  PAGE_SIZE_MAX,
  requestFor,
} from "../_shared/results-route.test-support.ts";
import { makeEvidenceHandler } from "./index.ts";

describeResultsRoute({
  route: "evidence",
  build: (composition, options) => makeEvidenceHandler(composition, options),
  dataSchema: EvidencePageSchema,
  query: (seeded) => new URLSearchParams({ sessionId: seeded.sessionId }),
  missingResource: (owned, foreign) => [
    new URLSearchParams({ sessionId: owned.sessionId, claimId: foreign.claimId }),
    new URLSearchParams({ sessionId: owned.sessionId, painPointId: foreign.painPointId }),
    new URLSearchParams({ sessionId: owned.sessionId, opportunityId: foreign.opportunityId }),
    new URLSearchParams({ sessionId: owned.sessionId, claimId: MISSING_ID }),
    new URLSearchParams({ sessionId: owned.sessionId, painPointId: MISSING_ID }),
    new URLSearchParams({ sessionId: owned.sessionId, opportunityId: MISSING_ID }),
  ],
  malformed: (owned) => {
    const base = `sessionId=${owned.sessionId}`;
    return [
      // At most one scope per request.
      `${base}&claimId=${owned.claimId}&painPointId=${owned.painPointId}`,
      `${base}&painPointId=${owned.painPointId}&opportunityId=${owned.opportunityId}`,
      `${base}&claimId=${owned.claimId}&opportunityId=${owned.opportunityId}`,
      `${base}&claimId=${owned.claimId}&painPointId=${owned.painPointId}&opportunityId=${owned.opportunityId}`,
      // Limit bounds and format.
      `${base}&limit=0`,
      `${base}&limit=${PAGE_SIZE_MAX + 1}`,
      `${base}&limit=-1`,
      `${base}&limit=1.5`,
      `${base}&limit=abc`,
      `${base}&limit=`,
      `${base}&limit=9999999`,
      `${base}&limit=1&limit=2`,
      // Cursor and ids.
      `${base}&cursor=`,
      `${base}&cursor=${"x".repeat(101)}`,
      `${base}&cursor=%27%3B%20DROP%20TABLE%20evidence_records%3B--`,
      `${base}&claimId=nope`,
      `${base}&painPointId=nope`,
      `${base}&opportunityId=nope`,
    ];
  },
});

describe("evidence: scope, pagination, and plain-text excerpts", () => {
  async function setup() {
    const world = makeWorld();
    const seeded = await world.seedWorld();
    const handler = makeEvidenceHandler(world.composition, world.options);
    const get = (query: URLSearchParams) =>
      handler(requestFor("evidence", query.toString(), asUser()));
    return { seeded, get };
  }

  it.each(["claimId", "painPointId", "opportunityId"] as const)(
    "returns the evidence of one %s scope with every source reachable",
    async (scope) => {
      const { seeded, get } = await setup();
      const owned = seeded.owned;
      const response = await get(
        new URLSearchParams({ sessionId: owned.sessionId, [scope]: owned[scope] }),
      );
      expect(response.status).toBe(200);
      const parsed = ResultsEnvelopeSchema(EvidencePageSchema).parse(await response.json());
      expect(parsed.data.items.length).toBeGreaterThan(0);
      for (const item of parsed.data.items) expect(item.source.url).toMatch(/^https?:\/\//);
    },
  );

  it("pages within the limit and ends with a null cursor", async () => {
    const { seeded, get } = await setup();
    const sessionId = seeded.owned.sessionId;
    const first = ResultsEnvelopeSchema(EvidencePageSchema).parse(
      await (await get(new URLSearchParams({ sessionId, limit: String(PAGE_SIZE_MAX) }))).json(),
    );
    expect(first.data.items).toHaveLength(PAGE_SIZE_MAX);
    expect(first.data.nextCursor).not.toBeNull();
    const second = ResultsEnvelopeSchema(EvidencePageSchema).parse(
      await (
        await get(
          new URLSearchParams({
            sessionId,
            limit: String(PAGE_SIZE_MAX),
            cursor: first.data.nextCursor ?? "",
          }),
        )
      ).json(),
    );
    expect(second.data.items).toHaveLength(1);
    expect(second.data.nextCursor).toBeNull();
  });

  it("returns an excerpt containing markup verbatim as a JSON string", async () => {
    const { seeded, get } = await setup();
    const response = await get(new URLSearchParams({ sessionId: seeded.owned.sessionId }));
    expect(response.headers.get("content-type")).toBe("application/json");
    const parsed = ResultsEnvelopeSchema(EvidencePageSchema).parse(await response.json());
    expect(parsed.data.items.map((item) => item.excerpt)).toContain(MARKUP_EXCERPT);
  });

  it("does not return evidence of another session through an owned scope", async () => {
    const { seeded, get } = await setup();
    const response = await get(new URLSearchParams({ sessionId: seeded.owned.sessionId }));
    const body = JSON.stringify(await response.json());
    for (const foreign of [seeded.foreign, seeded.anonymous]) {
      expect(body).not.toContain(foreign.painPointId);
      expect(body).not.toContain(foreign.claimId);
    }
  });
});
