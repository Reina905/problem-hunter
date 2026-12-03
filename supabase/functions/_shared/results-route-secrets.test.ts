import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEvidenceHandler } from "../evidence/index.ts";
import { makeMarketAnalysisHandler } from "../market-analysis/index.ts";
import { makeOpportunitiesHandler } from "../opportunities/index.ts";
import { makeOpportunityAuditHandler } from "../opportunity-audit/index.ts";
import { makeOpportunityDetailHandler } from "../opportunity-detail/index.ts";
import { makePainPointDetailHandler } from "../pain-point-detail/index.ts";
import { makePainPointsHandler } from "../pain-points/index.ts";
import { makeResearchResultsHandler } from "../research-results/index.ts";
import type { ResultsComposition } from "../research/infra/results-composition.ts";
import {
  asUser,
  makeWorld,
  MARKUP_EXCERPT,
  requestFor,
  type RouteHandler,
  type SeededSession,
} from "./results-route.test-support.ts";
import type { ResultsRouteOptions } from "./results-route.ts";

// Feature: evidence-and-opportunities, task 18.3 (secret exposure and log leak tests)
// **Validates: Requirements 21.6, 22.9, 26.6, 28.10**
// Every Results_Route runs on success and on failure with markers planted in the query string, the
// credentials, the stored excerpt, and the error a failing reader raises. The structured log, the
// console, and every response body are searched for those markers.

const READER_ERROR = "postgres://admin:hunter2-pw@db.internal.example.com/postgres SELECT * FROM x";
const QUERY_MARKER = "QUERYMARK-3f9a";
const TOKEN_MARKER = "TOKENMARK-77b1";
const CREDENTIAL_MARKER = "CREDMARK-12ee";

interface RouteCase {
  readonly route: string;
  readonly build: (composition: ResultsComposition, options: ResultsRouteOptions) => RouteHandler;
  readonly query: (seeded: SeededSession) => URLSearchParams;
}

const sessionOnly = (seeded: SeededSession) => new URLSearchParams({ sessionId: seeded.sessionId });
const withPainPoint = (seeded: SeededSession) =>
  new URLSearchParams({ sessionId: seeded.sessionId, painPointId: seeded.painPointId });
const withOpportunity = (seeded: SeededSession) =>
  new URLSearchParams({ sessionId: seeded.sessionId, opportunityId: seeded.opportunityId });

const ROUTES: readonly RouteCase[] = [
  { route: "research-results", build: makeResearchResultsHandler, query: sessionOnly },
  { route: "pain-points", build: makePainPointsHandler, query: sessionOnly },
  { route: "pain-point-detail", build: makePainPointDetailHandler, query: withPainPoint },
  { route: "market-analysis", build: makeMarketAnalysisHandler, query: sessionOnly },
  { route: "opportunities", build: makeOpportunitiesHandler, query: sessionOnly },
  { route: "opportunity-detail", build: makeOpportunityDetailHandler, query: withOpportunity },
  { route: "evidence", build: makeEvidenceHandler, query: sessionOnly },
  { route: "opportunity-audit", build: makeOpportunityAuditHandler, query: withOpportunity },
];

/** A results use case whose every read fails with a message full of secrets. */
function failingComposition(base: ResultsComposition): ResultsComposition {
  const readResults = new Proxy(
    {},
    { get: () => () => Promise.reject(new Error(READER_ERROR)) },
  ) as ResultsComposition["readResults"];
  return { ...base, readResults };
}

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

function captureConsole(): string[] {
  const lines: string[] = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => JSON.stringify(arg) ?? String(arg)).join(" "));
    });
  }
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(ROUTES)("secret and log leak checks for the $route route", (spec) => {
  async function setup() {
    const world = makeWorld();
    const seeded = await world.seedWorld();
    const consoleLines = captureConsole();
    return { world, seeded, consoleLines };
  }

  function forbiddenValues(
    seeded: Awaited<ReturnType<typeof setup>>["seeded"],
    hash: string,
  ): string[] {
    return [
      QUERY_MARKER,
      TOKEN_MARKER,
      CREDENTIAL_MARKER,
      READER_ERROR,
      "hunter2-pw",
      "SELECT",
      MARKUP_EXCERPT,
      "Reminder emails feel awkward",
      seeded.anonymous.credential,
      seeded.otherAnonymous.credential,
      hash,
      "token-1",
      "token-2",
      "user-1",
      "user-2",
      "sb_publishable",
    ];
  }

  it("logs only the fixed request fields and no query, credential, token, or content", async () => {
    const { world, seeded, consoleLines } = await setup();
    const hash = await world.harness.hasher.hash(seeded.anonymous.credential);
    const handler = spec.build(world.composition, world.options);
    const failing = spec.build(failingComposition(world.composition), world.options);
    const goodQuery = spec.query(seeded.owned).toString();

    const attempts: { handler: RouteHandler; query: string; headers: Record<string, string> }[] = [
      { handler, query: goodQuery, headers: asUser() },
      {
        handler,
        query: goodQuery,
        headers: {
          authorization: `Bearer ${world.options.projectKeys?.[0] ?? ""}`,
          "x-anonymous-credential": seeded.anonymous.credential,
        },
      },
      { handler: failing, query: goodQuery, headers: asUser() },
      { handler, query: `${goodQuery}&${QUERY_MARKER}=1`, headers: asUser() },
      { handler, query: goodQuery, headers: { authorization: `Bearer ${TOKEN_MARKER}` } },
      { handler, query: goodQuery, headers: { "x-anonymous-credential": CREDENTIAL_MARKER } },
      { handler, query: goodQuery, headers: asUser("token-2") },
    ];

    const bodies: string[] = [];
    const statuses: number[] = [];
    for (const attempt of attempts) {
      const response = await attempt.handler(
        requestFor(spec.route, attempt.query, attempt.headers),
      );
      statuses.push(response.status);
      bodies.push(await response.text());
    }
    expect(statuses[0]).toBe(200);
    expect(statuses[2]).toBe(500);

    // One structured entry per request, with the same fixed shape every time.
    expect(world.logs).toHaveLength(attempts.length);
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

    const logText = JSON.stringify(world.logs) + consoleLines.join("\n");
    for (const forbidden of forbiddenValues(seeded, hash)) {
      expect(logText, `log must not contain ${forbidden.slice(0, 30)}`).not.toContain(forbidden);
    }
    // The query string and the path never reach the log.
    expect(logText).not.toContain(seeded.owned.sessionId);
    expect(logText).not.toContain("?");

    // Error bodies carry a code and a fixed message, never a reader message or an echo.
    for (const [index, body] of bodies.entries()) {
      if (statuses[index] === 200) continue;
      const parsed = JSON.parse(body) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(["code", "message"]);
      for (const forbidden of forbiddenValues(seeded, hash)) {
        expect(body, `error body must not contain ${forbidden.slice(0, 30)}`).not.toContain(
          forbidden,
        );
      }
    }
  });

  it("returns no credential, hash, owner identifier, or prompt in a success body", async () => {
    const { world, seeded } = await setup();
    const hash = await world.harness.hasher.hash(seeded.anonymous.credential);
    const handler = spec.build(world.composition, world.options);
    const response = await handler(
      requestFor(spec.route, spec.query(seeded.anonymous).toString(), {
        authorization: `Bearer ${world.options.projectKeys?.[0] ?? ""}`,
        "x-anonymous-credential": seeded.anonymous.credential,
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    for (const secret of [
      seeded.anonymous.credential,
      seeded.anonymous.anonymousSessionId,
      hash,
      "user-1",
      "user-2",
      "service_role",
      "sb_publishable",
    ]) {
      expect(body).not.toContain(secret);
    }
    expect(body).not.toMatch(/credential|hash|prompt|checkpoint|stack|SELECT /i);
  });
});
