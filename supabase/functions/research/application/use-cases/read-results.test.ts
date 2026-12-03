import { ResultsOverviewSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryResultsReader } from "../../testing/in-memory-results-reader.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { ApplicationError, errorMapper } from "../errors.ts";
import type { StageCheckpoint } from "../ports/checkpoint-store.ts";
import type { OpportunityUnit, PainPointUnit } from "../ports/findings-store.ts";
import type { OverviewRows, ResultsReader } from "../ports/results-reader.ts";
import { makeReadResults, type ResultsReadSettings } from "./read-results.ts";

const SETTINGS: ResultsReadSettings = {
  painPointsMax: 10,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 2,
  evidenceExcerptMaxChars: 40,
  resultsPageSizeMax: 2,
};

const checkpoint = (sequence: number): StageCheckpoint => ({
  stage: "pain_discovery",
  version: 1,
  sequence,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 0,
  cursor: { batchIndex: 0 },
});

/** Share no 3-word shingle, so source independence depends only on content hashes. */
const DISTINCT_EXCERPTS = [
  "Waiting six weeks for payment from clients ruins my monthly budget",
  "Reminder emails feel awkward so I postpone collecting what I am owed",
  "Spreadsheets tracking unpaid bills quickly become stale and confusing",
];

const MISSING_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function painUnit(sourceIds: readonly string[]): PainPointUnit {
  return {
    title: "Invoice chasing",
    description: "Late payments",
    affectedAudience: "Freelancers",
    category: "finance",
    consequences: [],
    currentSolutions: [],
    evidence: sourceIds.map((sourceId, index) => ({
      sourceId,
      excerpt: DISTINCT_EXCERPTS[index] ?? `Unrelated remark ${index}`,
      excerptOrigin: "extracted_content" as const,
      evidenceClass: "direct" as const,
    })),
    claims: [
      {
        statement: "Freelancers lose hours chasing invoices",
        claimType: "fact" as const,
        minIndependentSources: 1,
        evidence: sourceIds.map((_, index) => index),
      },
    ],
  };
}

function opportunityUnit(painPointId: string, name: string): OpportunityUnit {
  const text = "Plain text";
  return {
    painPointId,
    name,
    shortDescription: "Short",
    description: text,
    targetCustomers: text,
    proposedSolution: text,
    valueProposition: text,
    mainFeatures: ["Reminders"],
    differentiation: text,
    businessModel: text,
    monetizationStrategy: text,
    pricingHypotheses: text,
    goToMarketStrategy: text,
    initialReleaseScope: text,
    preliminaryFeasibility: text,
    risksAndAssumptions: [],
    successMetrics: [],
    persona: null,
    marketGapIds: [],
    competitorIds: [],
    claimIds: [],
    hypotheses: [{ statement: "Customers pay monthly", claimType: "hypothesis" }],
  };
}

function setup(settings: ResultsReadSettings = SETTINGS) {
  const h = makeTestHarness();
  const data = new InMemoryEvidenceData();
  const findings = new InMemoryFindingsStore(data);
  const calls: string[] = [];
  const inner = new InMemoryResultsReader(data);
  const reader = new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function" || typeof prop !== "string") return value;
      return (...args: unknown[]) => {
        calls.push(prop);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const read = makeReadResults({
    getResearchStatus: h.getResearchStatus,
    reader,
    settings,
  });
  async function seedOwned(options: { userId?: string; status?: "pending" | "completed" } = {}) {
    const session = await h.seedSession({
      owner: { kind: "user", userId: options.userId ?? "user-1" },
      ...(options.status === undefined ? {} : { status: options.status }),
    });
    data.createSession(session.id);
    return session.id;
  }
  const source = (
    sessionId: string,
    url: string,
    extra: { contentHash?: string; sourceType?: "community" | "reviews" } = {},
  ) =>
    data.seedSource(sessionId, {
      sourceType: extra.sourceType ?? "community",
      url,
      title: "Thread",
      ...(extra.contentHash === undefined ? {} : { contentHash: extra.contentHash }),
    });
  return { h, data, findings, calls, read, seedOwned, source };
}

describe("ReadResults", () => {
  it("maps an owned session to schema-valid views with domain-computed values", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const sessionId = await seedOwned();
    const sources = [
      source(sessionId, "https://forum.example.com/a", { contentHash: "h1" }),
      source(sessionId, "https://reviews.example.com/b", {
        sourceType: "reviews",
        contentHash: "h2",
      }),
    ];
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      painUnit(sources),
      checkpoint(1),
    );
    await findings.persistOpportunityUnit(
      sessionId,
      opportunityUnit(painPointId, "Reminder app"),
      checkpoint(2),
    );

    const result = await read.overview(sessionId, h.userPrincipal());

    expect(ResultsOverviewSchema.parse(result.data)).toEqual(result.data);
    expect(result.sessionStatus).toBe("pending");
    expect(result.resultsComplete).toBe(false);
    const [entry] = result.data.painPoints;
    expect(entry?.painPoint).toMatchObject({
      independentSourceCount: 2,
      observedFrequency: "recurring",
      sourceTypes: ["community", "reviews"],
      confidence: { level: "medium", independentSourceCount: 2, sourceTypeCount: 2 },
    });
    expect(entry?.opportunities).toHaveLength(1);
    expect(entry?.opportunities[0]?.auditStatus).toBe("needs_review");
    expect(result.data.counts.opportunities).toBe(1);
  });

  it("counts sources with equal content as one independent source", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const sessionId = await seedOwned();
    const sources = [
      source(sessionId, "https://forum.example.com/a", { contentHash: "same" }),
      source(sessionId, "https://copy.example.com/a", { contentHash: "same" }),
    ];
    await findings.persistPainPointUnit(sessionId, painUnit(sources), checkpoint(1));

    const { data } = await read.painPoints(sessionId, h.userPrincipal());

    expect(data.painPoints[0]).toMatchObject({
      independentSourceCount: 1,
      observedFrequency: "isolated",
      confidence: { level: "low" },
    });
  });

  it("returns resultsComplete true only for a completed session", async () => {
    const { h, read, seedOwned } = setup();
    const done = await seedOwned({ status: "completed" });
    const pending = await seedOwned();

    expect((await read.painPoints(done, h.userPrincipal())).resultsComplete).toBe(true);
    expect((await read.painPoints(pending, h.userPrincipal())).resultsComplete).toBe(false);
  });

  it("answers a missing and a foreign session identically and reads nothing", async () => {
    const { h, calls, read, seedOwned } = setup();
    const sessionId = await seedOwned({ userId: "user-1" });
    const anon = await h.createAnonymousSession();

    const errors: ApplicationError[] = [];
    for (const attempt of [
      () => read.overview(sessionId, h.userPrincipal("user-2")),
      () => read.overview(sessionId, anon.principal),
      () => read.overview(MISSING_ID, h.userPrincipal("user-1")),
      () => read.opportunityDetail(sessionId, h.userPrincipal("user-2"), MISSING_ID),
      () => read.evidence(sessionId, h.userPrincipal("user-2"), {}),
    ]) {
      const error = await attempt().then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ApplicationError);
      errors.push(error as ApplicationError);
    }

    for (const error of errors) {
      expect(error.code).toBe("NOT_FOUND");
      expect(errorMapper(error)).toEqual(errorMapper(errors[0]));
    }
    expect(calls).toEqual([]);
  });

  it("rejects a bad credential and the system principal before any read", async () => {
    const { h, calls, read, seedOwned } = setup();
    const sessionId = await seedOwned();
    const anon = await h.createAnonymousSession();
    h.clock.advanceSeconds(h.settings.anonymousSessionTtlSeconds);

    await expect(read.overview(sessionId, anon.principal)).rejects.toMatchObject({
      code: "AUTHENTICATION_REQUIRED",
    });
    await expect(read.overview(sessionId, h.systemPrincipal())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(calls).toEqual([]);
  });

  it("answers an id from another session like an unknown id", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const mine = await seedOwned();
    const theirs = await seedOwned();
    const foreignPain = await findings.persistPainPointUnit(
      theirs,
      painUnit([source(theirs, "https://forum.example.com/x")]),
      checkpoint(1),
    );
    const foreignOpportunity = await findings.persistOpportunityUnit(
      theirs,
      opportunityUnit(foreignPain.painPointId, "Theirs"),
      checkpoint(2),
    );
    const principal = h.userPrincipal();

    const outcomes = await Promise.all(
      [
        () => read.painPointDetail(mine, principal, foreignPain.painPointId),
        () => read.painPointDetail(mine, principal, MISSING_ID),
        () => read.opportunityDetail(mine, principal, foreignOpportunity.opportunityId),
        () => read.opportunityAudit(mine, principal, foreignOpportunity.opportunityId),
        () => read.marketAnalysis(mine, principal, foreignPain.painPointId),
        () => read.opportunities(mine, principal, foreignPain.painPointId),
        () => read.evidence(mine, principal, { painPointId: foreignPain.painPointId }),
        () => read.evidence(mine, principal, { opportunityId: foreignOpportunity.opportunityId }),
        () => read.evidence(mine, principal, { claimId: MISSING_ID }),
      ].map((attempt) =>
        attempt().then(
          () => null,
          (caught: unknown) => errorMapper(caught),
        ),
      ),
    );

    for (const outcome of outcomes)
      expect(outcome).toEqual(errorMapper(new ApplicationError("NOT_FOUND")));
  });

  it("returns opportunity detail with labeled scores and withholds an invalid persona", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const sessionId = await seedOwned();
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      painUnit([source(sessionId, "https://forum.example.com/a")]),
      checkpoint(1),
    );
    const { opportunityId } = await findings.persistOpportunityUnit(
      sessionId,
      opportunityUnit(painPointId, "Reminder app"),
      checkpoint(2),
    );
    await findings.persistScoresUnit(
      sessionId,
      {
        opportunities: [
          {
            opportunityId,
            scores: [
              { dimension: "competition", value: 40, rationale: null },
              { dimension: "frequency", value: 20, rationale: "few sources" },
            ],
          },
        ],
      },
      checkpoint(3),
    );

    const { data } = await read.opportunityDetail(sessionId, h.userPrincipal(), opportunityId);

    expect(data.persona).toBeNull();
    expect(data.auditStatus).toBe("needs_review");
    expect(data.scores).toEqual([
      {
        dimension: "frequency",
        value: 20,
        direction: "higher_is_better",
        rationale: "few sources",
        label: "ai_estimate",
      },
      {
        dimension: "competition",
        value: 40,
        direction: "higher_is_worse",
        rationale: null,
        label: "ai_estimate",
      },
    ]);
  });

  it("bounds opportunity cards per pain point by the agent cap", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const sessionId = await seedOwned();
    const { painPointId } = await findings.persistPainPointUnit(
      sessionId,
      painUnit([source(sessionId, "https://forum.example.com/a")]),
      checkpoint(1),
    );
    for (const [index, name] of ["One", "Two", "Three"].entries()) {
      await findings.persistOpportunityUnit(
        sessionId,
        opportunityUnit(painPointId, name),
        checkpoint(2 + index),
      );
    }

    const { data } = await read.opportunities(sessionId, h.userPrincipal());

    expect(data.opportunities).toHaveLength(SETTINGS.opportunitiesPerPainPointMax);
  });

  it("pages evidence within the limit, truncates excerpts, and validates the query", async () => {
    const { h, findings, read, seedOwned, source } = setup();
    const sessionId = await seedOwned();
    const sources = ["a", "b", "c"].map((name) =>
      source(sessionId, `https://forum.example.com/${name}`),
    );
    await findings.persistPainPointUnit(sessionId, painUnit(sources), checkpoint(1));
    const principal = h.userPrincipal();

    const first = await read.evidence(sessionId, principal, { limit: 2 });
    expect(first.data.items).toHaveLength(2);
    expect(first.data.items[0]?.excerpt.length).toBeLessThanOrEqual(
      SETTINGS.evidenceExcerptMaxChars,
    );
    expect(first.data.nextCursor).not.toBeNull();
    const second = await read.evidence(sessionId, principal, {
      limit: 2,
      cursor: first.data.nextCursor,
    });
    expect(second.data.items).toHaveLength(1);
    expect(second.data.nextCursor).toBeNull();

    for (const query of [
      { limit: 3 },
      { limit: 0 },
      { cursor: "'; DROP TABLE evidence_records;--" },
      { claimId: MISSING_ID, painPointId: MISSING_ID },
      { painPointId: "not-a-uuid" },
    ]) {
      await expect(read.evidence(sessionId, principal, query)).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
      });
    }
  });

  it("returns INTERNAL_ERROR with no data when a view fails its schema", async () => {
    const h = makeTestHarness();
    const session = await h.seedSession();
    const unsafe = {
      sourceId: MISSING_ID,
      sourceType: "web" as const,
      url: "javascript:alert(1)",
      canonicalUrl: "javascript:alert(1)",
      title: null,
      publishedAt: null,
      collectedAt: "2025-01-01T00:00:00.000Z",
      accessibility: "unchecked" as const,
      contentHash: null,
      extractedContent: null,
      duplicateOfSourceId: null,
    };
    const rows: OverviewRows = {
      audienceProfile: null,
      painPoints: [
        {
          painPointId: MISSING_ID,
          title: "t",
          description: "d",
          category: "c",
          validationStatus: "candidate",
          observedFrequency: null,
          estimatedIntensity: null,
          claims: [],
          evidence: [
            {
              evidenceId: MISSING_ID,
              excerpt: "<script>alert(1)</script>",
              excerptOrigin: "extracted_content",
              evidenceClass: "direct",
              stance: null,
              source: unsafe,
            },
          ],
        },
      ],
      opportunities: [],
      limitations: [],
      competitorCount: 0,
      claimCountsByAuditStatus: {
        verified: 0,
        partially_supported: 0,
        unsupported: 0,
        contradicted: 0,
        needs_review: 0,
      },
    };
    const reader = { overview: () => Promise.resolve(rows) } as unknown as ResultsReader;
    const read = makeReadResults({
      getResearchStatus: h.getResearchStatus,
      reader,
      settings: SETTINGS,
    });
    const detailReader = {
      painPointDetail: () =>
        Promise.resolve({
          painPoint: rows.painPoints[0],
          competitors: [],
          marketGaps: [],
          opportunities: [],
        }),
    } as unknown as ResultsReader;
    const detail = makeReadResults({
      getResearchStatus: h.getResearchStatus,
      reader: detailReader,
      settings: SETTINGS,
    });

    // The overview carries no source link, so it is valid. The detail carries one and must fail.
    await expect(read.overview(session.id, h.userPrincipal())).resolves.toBeDefined();
    await expect(
      detail.painPointDetail(session.id, h.userPrincipal(), MISSING_ID),
    ).rejects.toMatchObject({
      code: "INTERNAL_ERROR",
    });
  });

  it("maps a reader failure to INTERNAL_ERROR without its message", async () => {
    const h = makeTestHarness();
    const session = await h.seedSession();
    const reader = {
      painPoints: () => Promise.reject(new Error("connection string postgres://secret")),
    } as unknown as ResultsReader;
    const read = makeReadResults({
      getResearchStatus: h.getResearchStatus,
      reader,
      settings: SETTINGS,
    });

    const error = await read.painPoints(session.id, h.userPrincipal()).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ApplicationError);
    expect(JSON.stringify(errorMapper(error))).not.toContain("secret");
    expect((error as ApplicationError).code).toBe("INTERNAL_ERROR");
  });
});
