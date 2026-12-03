import { ResultsEnvelopeSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { StageCheckpoint } from "../research/application/ports/checkpoint-store.ts";
import type {
  OpportunityUnit,
  PainPointUnit,
} from "../research/application/ports/findings-store.ts";
import {
  makeReadResults,
  type ResultsReadSettings,
} from "../research/application/use-cases/read-results.ts";
import type { ResultsComposition } from "../research/infra/results-composition.ts";
import { InMemoryEvidenceData } from "../research/testing/in-memory-evidence-data.ts";
import { InMemoryFindingsStore } from "../research/testing/in-memory-findings-store.ts";
import { InMemoryResultsReader } from "../research/testing/in-memory-results-reader.ts";
import { makeTestHarness } from "../research/testing/test-harness.ts";
import type { ResultsRouteOptions } from "./results-route.ts";
import type { RouteLogEntry } from "./route-http.ts";

/**
 * Test support shared by the eight Results_Route tests. Everything is in memory: the
 * Spec 02 session doubles, the evidence tables, and a fake Auth verifier. No network.
 * Every id is an RFC 4122 UUID (version 4, variant 8).
 */
export const ORIGIN = "https://app.example.com";
export const ANON_KEY = "sb_publishable_test_key_0123456789";
export const TOKENS: Readonly<Record<string, string>> = {
  "token-1": "user-1",
  "token-2": "user-2",
};
export const MISSING_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
export const PAGE_SIZE_MAX = 2;
/** An excerpt that would be executable if rendered as markup. It must come back as plain text. */
export const MARKUP_EXCERPT =
  "<script>alert(1)</script> Waiting six weeks for payment ruins budgets";

const SETTINGS: ResultsReadSettings = {
  painPointsMax: 10,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 5,
  evidenceExcerptMaxChars: 300,
  resultsPageSizeMax: PAGE_SIZE_MAX,
};

const EXCERPTS = [
  MARKUP_EXCERPT,
  "Reminder emails feel awkward so I postpone collecting what I am owed",
  "Spreadsheets tracking unpaid bills quickly become stale and confusing",
];

const checkpoint = (sequence: number): StageCheckpoint => ({
  stage: "pain_discovery",
  version: 1,
  sequence,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 0,
  cursor: { batchIndex: 0 },
});

const text = "Plain text";

/** Ids of the resources seeded inside one session. */
export interface SeededSession {
  readonly sessionId: string;
  readonly painPointId: string;
  readonly opportunityId: string;
  readonly claimId: string;
}

export interface AnonymousSeeded extends SeededSession {
  readonly credential: string;
  readonly anonymousSessionId: string;
}

export function makeWorld() {
  const harness = makeTestHarness();
  const data = new InMemoryEvidenceData();
  const findings = new InMemoryFindingsStore(data);
  const readResults = makeReadResults({
    getResearchStatus: harness.getResearchStatus,
    reader: new InMemoryResultsReader(data),
    settings: SETTINGS,
  });
  const composition: ResultsComposition = { readResults, settings: SETTINGS };
  const logs: RouteLogEntry[] = [];
  const options: ResultsRouteOptions = {
    allowedOrigins: [ORIGIN],
    projectKeys: [ANON_KEY],
    verifyAccessToken: (token) => Promise.resolve(TOKENS[token] ?? null),
    log: (entry) => logs.push(entry),
    newRequestId: () => "req-1",
    now: () => 0,
  };

  /** One Pain_Point with three sources, one Claim, one Opportunity, and its audit. */
  async function seedContent(sessionId: string): Promise<SeededSession> {
    data.createSession(sessionId);
    const sourceIds = [
      data.seedSource(sessionId, {
        sourceType: "community",
        url: "https://forum.example.com/a",
        title: "Thread",
        contentHash: `${sessionId}-h1`,
      }),
      data.seedSource(sessionId, {
        sourceType: "reviews",
        url: "http://reviews.example.com/b",
        title: "Review",
        contentHash: `${sessionId}-h2`,
      }),
      data.seedSource(sessionId, {
        sourceType: "community",
        url: "https://forum.example.com/c",
        title: "Another thread",
        contentHash: `${sessionId}-h3`,
      }),
    ];
    const painUnit: PainPointUnit = {
      title: "Invoice chasing",
      description: "Late payments",
      affectedAudience: "Freelancers",
      category: "finance",
      consequences: [],
      currentSolutions: [],
      evidence: sourceIds.map((sourceId, index) => ({
        sourceId,
        excerpt: EXCERPTS[index] ?? `Unrelated remark ${index}`,
        excerptOrigin: "extracted_content" as const,
        evidenceClass: "direct" as const,
      })),
      claims: [
        {
          statement: "Freelancers lose hours chasing invoices",
          claimType: "fact" as const,
          minIndependentSources: 1,
          evidence: [0, 1, 2],
        },
      ],
    };
    const { painPointId } = await findings.persistPainPointUnit(sessionId, painUnit, checkpoint(1));
    const claim = [...data.tables.claims.values()].find((row) => row.sessionId === sessionId);
    if (claim === undefined) throw new Error("fixture: claim missing");
    const opportunityUnit: OpportunityUnit = {
      painPointId,
      name: "Reminder app",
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
      claimIds: [claim.id],
      hypotheses: [{ statement: "Customers pay monthly", claimType: "hypothesis" }],
    };
    const { opportunityId } = await findings.persistOpportunityUnit(
      sessionId,
      opportunityUnit,
      checkpoint(2),
    );
    await findings.persistOpportunityAudit(
      sessionId,
      {
        audits: [
          {
            opportunityId,
            auditStatus: "needs_review",
            confidenceLevel: "low",
            findingCodes: [],
            summary: "Automated check of the supporting evidence. It is not a guarantee.",
          },
        ],
        painPointConfidence: [{ painPointId, confidenceLevel: "low" }],
      },
      checkpoint(3),
    );
    return { sessionId, painPointId, opportunityId, claimId: claim.id };
  }

  async function seedWorld() {
    const ownedSession = await harness.seedSession({ owner: { kind: "user", userId: "user-1" } });
    const foreignSession = await harness.seedSession({ owner: { kind: "user", userId: "user-2" } });
    const mine = await harness.createAnonymousSession();
    const other = await harness.createAnonymousSession();
    const owned = await seedContent(ownedSession.id);
    const foreign = await seedContent(foreignSession.id);
    return {
      owned,
      foreign,
      anonymous: {
        ...(await seedContent(mine.sessionId)),
        credential: mine.credential,
        anonymousSessionId: mine.anonymousSessionId,
      } satisfies AnonymousSeeded,
      otherAnonymous: {
        ...(await seedContent(other.sessionId)),
        credential: other.credential,
        anonymousSessionId: other.anonymousSessionId,
      } satisfies AnonymousSeeded,
    };
  }

  return { harness, data, findings, composition, options, logs, seedWorld };
}

export type World = ReturnType<typeof makeWorld>;
export type SeededWorld = Awaited<ReturnType<World["seedWorld"]>>;
export type RouteHandler = (req: Request) => Promise<Response>;

export function requestFor(
  route: string,
  query: string,
  headers: Record<string, string> = {},
  method = "GET",
): Request {
  const suffix = query === "" ? "" : `?${query}`;
  return new Request(`https://example.test/functions/v1/${route}${suffix}`, { method, headers });
}

export const asUser = (token = "token-1"): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

/** Every `url` and `websiteUrl` in a body must be an http(s) URL. */
export function collectUrls(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectUrls(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if ((key === "url" || key === "websiteUrl") && typeof item === "string") found.push(item);
      else collectUrls(item, found);
    }
  }
  return found;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function collectKeys(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      found.push(key);
      collectKeys(item, found);
    }
  }
  return found;
}

export interface RouteSpec {
  readonly route: string;
  readonly build: (composition: ResultsComposition, options: ResultsRouteOptions) => RouteHandler;
  /** The `data` schema of the response envelope. */
  readonly dataSchema: z.ZodType;
  /** Valid query for a seeded session. */
  readonly query: (seeded: SeededSession) => URLSearchParams;
  /** Queries naming a resource that belongs to the foreign session or does not exist. */
  readonly missingResource: (owned: SeededSession, foreign: SeededSession) => URLSearchParams[];
  /** Route-specific malformed values, added to the common ones. */
  readonly malformed: (owned: SeededSession) => string[];
}

const FORBIDDEN_FRAGMENTS = [
  "checkpoint",
  "prompt",
  "stack",
  "node_modules",
  "SELECT ",
  "INSERT ",
  "password",
  "hunter2",
  "service_role",
];

/** The fixed matrix of Property 13, run against one route over the in-memory composition. */
export function describeResultsRoute(spec: RouteSpec): void {
  async function setup() {
    const world = makeWorld();
    const seeded = await world.seedWorld();
    const handler = spec.build(world.composition, world.options);
    const call = (
      query: URLSearchParams | string,
      headers: Record<string, string> = {},
      method = "GET",
    ) => handler(requestFor(spec.route, query.toString(), headers, method));
    return { world, seeded, handler, call };
  }

  describe(`${spec.route}: Results_Route request matrix`, () => {
    describe("owner", () => {
      it("returns a schema-valid body to the registered owner", async () => {
        const { seeded, call } = await setup();
        const response = await call(spec.query(seeded.owned), asUser());
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        const body: unknown = await response.json();
        const parsed = ResultsEnvelopeSchema(spec.dataSchema).parse(body);
        expect(parsed.sessionId).toBe(seeded.owned.sessionId);
        expect(parsed.resultsComplete).toBe(false);
        for (const url of collectUrls(body)) expect(url).toMatch(/^https?:\/\//);
        expect(JSON.stringify(body)).not.toContain("user-1");
      });

      it("returns a schema-valid body to the anonymous owner holding the project key", async () => {
        const { seeded, call } = await setup();
        const response = await call(spec.query(seeded.anonymous), {
          authorization: `Bearer ${ANON_KEY}`,
          "x-anonymous-credential": seeded.anonymous.credential,
        });
        expect(response.status).toBe(200);
        const body: unknown = await response.json();
        ResultsEnvelopeSchema(spec.dataSchema).parse(body);
        const everything = JSON.stringify(body);
        expect(everything).not.toContain(seeded.anonymous.credential);
        expect(everything).not.toContain(seeded.anonymous.anonymousSessionId);
      });

      it("serves JSON that browsers must not sniff, so an excerpt stays plain text", async () => {
        const { seeded, call } = await setup();
        const response = await call(spec.query(seeded.owned), asUser());
        expect(response.headers.get("content-type")).toBe("application/json");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        const raw = await response.text();
        // Routes that carry the excerpt return it verbatim as a JSON string, never rewritten.
        if (raw.includes("alert(1)")) expect(raw).toContain(MARKUP_EXCERPT);
      });
    });

    describe("authorization", () => {
      it("answers a foreign user, another anonymous session, and a missing session with one 404", async () => {
        const { seeded, call } = await setup();
        const attempts: [URLSearchParams, Record<string, string>][] = [
          [spec.query(seeded.owned), asUser("token-2")],
          [spec.query(seeded.owned), { "x-anonymous-credential": seeded.anonymous.credential }],
          [
            spec.query(seeded.anonymous),
            { "x-anonymous-credential": seeded.otherAnonymous.credential },
          ],
          [spec.query(seeded.anonymous), asUser("token-1")],
          [spec.query({ ...seeded.owned, sessionId: MISSING_ID }), asUser("token-1")],
        ];
        const bodies: string[] = [];
        for (const [query, headers] of attempts) {
          const response = await call(query, headers);
          expect(response.status).toBe(404);
          expect(response.headers.get("cache-control")).toBe("no-store");
          bodies.push(await response.text());
        }
        expect(new Set(bodies).size).toBe(1);
        expect(JSON.parse(bodies[0] ?? "")).toMatchObject({ code: "NOT_FOUND" });
      });

      it("answers a resource of another session and an unknown resource like a missing one", async () => {
        const { seeded, call } = await setup();
        const missingSession = await (
          await call(spec.query({ ...seeded.owned, sessionId: MISSING_ID }), asUser())
        ).text();
        const queries = spec.missingResource(seeded.owned, seeded.foreign);
        if (queries.length === 0) return;
        for (const query of queries) {
          const response = await call(query, asUser());
          expect(response.status).toBe(404);
          expect(await response.text()).toBe(missingSession);
        }
      });

      it("rejects a missing, unknown, or expired credential with 401, never as anonymous", async () => {
        const { world, seeded, call } = await setup();
        const query = spec.query(seeded.anonymous);
        const noCredential = await call(query);
        const projectKeyOnly = await call(query, { authorization: `Bearer ${ANON_KEY}` });
        const unknown = await call(query, { "x-anonymous-credential": "guess" });
        const emptyCredential = await call(query, { "x-anonymous-credential": "" });
        const forgedToken = await call(query, {
          authorization: "Bearer forged",
          "x-anonymous-credential": seeded.anonymous.credential,
        });
        const malformedAuthorization = await call(query, {
          authorization: "Basic abc",
          "x-anonymous-credential": seeded.anonymous.credential,
        });
        world.harness.clock.advanceSeconds(world.harness.settings.anonymousSessionTtlSeconds + 1);
        const expired = await call(query, {
          "x-anonymous-credential": seeded.anonymous.credential,
        });
        const responses = [
          noCredential,
          projectKeyOnly,
          unknown,
          emptyCredential,
          forgedToken,
          malformedAuthorization,
          expired,
        ];
        for (const response of responses) {
          expect(response.status).toBe(401);
          expect(response.headers.get("cache-control")).toBe("no-store");
        }
        expect(await noCredential.json()).toMatchObject({ code: "AUTHENTICATION_REQUIRED" });
      });

      it("never reads a credential from the URL", async () => {
        const { seeded, call } = await setup();
        const query = spec.query(seeded.anonymous);
        query.set("credential", seeded.anonymous.credential);
        const response = await call(query);
        // The extra parameter is rejected as unknown before any credential is considered.
        expect(response.status).toBe(400);
        const clean = await call(spec.query(seeded.anonymous));
        expect(clean.status).toBe(401);
      });
    });

    describe("query validation", () => {
      it("rejects unknown, repeated, and malformed parameters with 400 VALIDATION_FAILED", async () => {
        const { seeded, call } = await setup();
        const base = spec.query(seeded.owned).toString();
        const queries = [
          "",
          `${base}&unexpected=1`,
          `${base}&sessionId=${seeded.owned.sessionId}`,
          `${base}&__proto__=x`,
          `${base}&sessionId[]=${seeded.owned.sessionId}`,
          "sessionId=not-a-uuid",
          "sessionId=1%27%20OR%20%271%27%3D%271",
          "sessionId=..%2F..%2Fetc%2Fpasswd",
          `sessionId=${"a".repeat(3000)}`,
          ...spec.malformed(seeded.owned),
        ];
        for (const query of queries) {
          const response = await call(query, asUser());
          expect(response.status, query.slice(0, 80)).toBe(400);
          const body: unknown = await response.json();
          expect(Object.keys(body as object).sort()).toEqual(["code", "message"]);
          expect(body).toMatchObject({ code: "VALIDATION_FAILED" });
        }
      });

      it("rejects a repeated parameter even for an unauthenticated caller", async () => {
        const { seeded, call } = await setup();
        const base = spec.query(seeded.owned).toString();
        expect((await call(`${base}&${base}`)).status).toBe(400);
      });
    });

    describe("methods", () => {
      it.each(["POST", "PUT", "PATCH", "DELETE"])(
        "rejects %s with 405 and Allow",
        async (method) => {
          const { seeded, call } = await setup();
          const response = await call(spec.query(seeded.owned), asUser(), method);
          expect(response.status).toBe(405);
          expect(response.headers.get("allow")).toBe("GET, OPTIONS");
          expect(response.headers.get("cache-control")).toBe("no-store");
        },
      );

      it("answers preflight for allowed origins only", async () => {
        const { call } = await setup();
        const ok = await call("", { origin: ORIGIN }, "OPTIONS");
        expect(ok.status).toBe(204);
        expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
        expect(ok.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
        const denied = await call("", { origin: "https://evil.example" }, "OPTIONS");
        expect(denied.headers.get("access-control-allow-origin")).toBeNull();
      });

      it("never echoes a wildcard origin", async () => {
        const { seeded, call } = await setup();
        const response = await call(spec.query(seeded.owned), {
          ...asUser(),
          origin: "https://evil.example",
        });
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
      });
    });

    describe("secrecy", () => {
      it("leaks no credential, hash, owner id, internal state, or stack trace in any body or log", async () => {
        const { world, seeded, call } = await setup();
        const hash = await world.harness.hasher.hash(seeded.anonymous.credential);
        const requests: [URLSearchParams | string, Record<string, string>][] = [
          [spec.query(seeded.owned), asUser()],
          [spec.query(seeded.anonymous), { "x-anonymous-credential": seeded.anonymous.credential }],
          [spec.query(seeded.owned), asUser("token-2")],
          [spec.query(seeded.owned), { "x-anonymous-credential": "guess" }],
          [spec.query(seeded.owned), {}],
          ["sessionId=bad", asUser()],
        ];
        const texts: string[] = [];
        for (const [query, headers] of requests) {
          const response = await call(query, headers);
          texts.push(await response.text());
        }
        const everything = texts.join("\n") + JSON.stringify(world.logs);
        for (const secret of [
          seeded.anonymous.credential,
          seeded.otherAnonymous.credential,
          hash,
          "token-1",
          "token-2",
          "user-2",
        ]) {
          expect(everything).not.toContain(secret);
        }
        // Ids of the doubles are sequential, so a value can collide by chance. Keys cannot.
        for (const text of texts) {
          for (const key of collectKeys(safeParse(text))) {
            expect(key).not.toMatch(/owner|credential|hash|anonymous|token|checkpoint/i);
          }
        }
        // The owner's own id may not be echoed either.
        expect(texts[0]).not.toContain("user-1");
        for (const fragment of FORBIDDEN_FRAGMENTS) {
          expect(everything.toLowerCase()).not.toContain(fragment.toLowerCase());
        }
        expect(everything).not.toMatch(/\.ts:\d+/);
        expect(world.logs).toHaveLength(requests.length);
        for (const entry of world.logs) {
          expect(Object.keys(entry).sort()).toEqual([
            "durationMs",
            "event",
            "requestId",
            "route",
            "status",
          ]);
          expect(entry.route).toBe(spec.route);
        }
      });

      it("shows no data in the error responses", async () => {
        const { seeded, call } = await setup();
        for (const response of [
          await call(spec.query(seeded.owned), asUser("token-2")),
          await call(spec.query(seeded.owned)),
          await call("sessionId=bad", asUser()),
        ]) {
          expect(response.status).toBeGreaterThanOrEqual(400);
          const body = (await response.json()) as Record<string, unknown>;
          expect(Object.keys(body).sort()).toEqual(["code", "message"]);
        }
      });
    });
  });
}
