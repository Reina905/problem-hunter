import {
  AuditViewSchema,
  EvidencePageSchema,
  KiroSpecExportSchema,
  LibraryPageSchema,
  MarketAnalysisViewSchema,
  OpportunityDetailSchema,
  OpportunityListSchema,
  PainPointDetailSchema,
  PainPointListSchema,
  ProductSpecificationSchema,
  ResearchCreateClientResponseSchema,
  ResearchCreateResponseSchema,
  ResearchSaveResponseSchema,
  ResultsEnvelopeSchema,
  ResultsOverviewSchema,
  SpecificationResponseSchema,
  type SessionView,
} from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";
import { checkOpportunityFile } from "../../supabase/functions/research/domain/export/opportunity-file.ts";
import {
  validateKiroExport,
  renderKiroExport,
} from "../../supabase/functions/research/domain/export/kiro-export.ts";
import { checkReferenceIntegrity } from "../../supabase/functions/research/domain/export/specification-composer.ts";
import {
  EVIDENCE,
  MARKET_ANALYSIS,
  OPPORTUNITY_AUDITS,
  OPPORTUNITY_CARDS,
  OPPORTUNITY_DETAILS,
  OPPORTUNITY_IDS,
  PAIN_POINTS,
  PAIN_POINT_IDS,
  UNAUDITED_OPPORTUNITY_ID,
  UNKNOWN_ID,
  evidencePage,
  kiroArchive,
  opportunityFile,
  painPointDetail,
  productSpecification,
  resultsOverview,
} from "./fixtures.ts";
import { createFakeBackend, type FakeBackend, type FakeRequest } from "./server.ts";
import { ANONYMOUS_CREDENTIAL_PREFIX } from "./scenario.ts";

// **Validates: Requirements 35.3, 35.8, 35.9**
const KEY = "e2e-anon-key";
const SESSION: SessionView = {
  id: "00000a00-0000-4000-8000-000000000001",
  status: "completed",
  configuration: { audience: "Freelance designers", region: "Brazil", languages: ["en"] },
  scope: "standard",
  isSaved: false,
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-01-10T12:00:00.000Z",
};
const CONFIG = { audience: "Freelance designers", region: "Brazil", languages: ["en"] };

describe("fixtures validate against the Contracts_Package schemas", () => {
  it("validates the pain points, opportunities, market analysis, and audits", () => {
    expect(PainPointListSchema.safeParse({ painPoints: PAIN_POINTS }).success).toBe(true);
    expect(OpportunityListSchema.safeParse({ opportunities: OPPORTUNITY_CARDS }).success).toBe(
      true,
    );
    expect(MarketAnalysisViewSchema.safeParse(MARKET_ANALYSIS).success).toBe(true);
    for (const detail of Object.values(OPPORTUNITY_DETAILS)) {
      expect(OpportunityDetailSchema.safeParse(detail).success).toBe(true);
    }
    for (const audit of Object.values(OPPORTUNITY_AUDITS)) {
      expect(AuditViewSchema.safeParse(audit).success).toBe(true);
    }
    for (const painPoint of PAIN_POINTS) {
      expect(PainPointDetailSchema.safeParse(painPointDetail(painPoint.painPointId)).success).toBe(
        true,
      );
    }
    expect(ResultsOverviewSchema.safeParse(resultsOverview(SESSION)).success).toBe(true);
  });

  it("validates every evidence page and keeps the cursor chain finite", () => {
    let cursor: string | undefined;
    let seen = 0;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = evidencePage({}, 3, cursor);
      expect(EvidencePageSchema.safeParse(page).success).toBe(true);
      seen += page.items.length;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(seen).toBe(EVIDENCE.length);
  });

  it("covers the states the journeys need", () => {
    const statuses = new Set(OPPORTUNITY_CARDS.map((card) => card.auditStatus));
    expect(statuses.size).toBeGreaterThanOrEqual(3);
    expect(OPPORTUNITY_AUDITS[UNAUDITED_OPPORTUNITY_ID]).toBeUndefined();
    expect(
      OPPORTUNITY_DETAILS[OPPORTUNITY_IDS.statusPage]?.scores.every((s) => s.value === null),
    ).toBe(true);
    expect(PAIN_POINTS.filter((p) => p.painPointId === PAIN_POINT_IDS.invoices)).toHaveLength(1);
    const withTwo = OPPORTUNITY_CARDS.filter(
      (card) => card.painPointId === PAIN_POINT_IDS.invoices,
    );
    expect(withTwo).toHaveLength(2);
  });

  it("builds specifications, files, and archives with the real domain functions", () => {
    for (const opportunityId of Object.values(OPPORTUNITY_IDS)) {
      const spec = productSpecification(opportunityId, SESSION);
      expect(spec).not.toBeNull();
      if (spec === null) continue;
      expect(ProductSpecificationSchema.safeParse(spec).success).toBe(true);
      expect(SpecificationResponseSchema.safeParse({ specification: spec }).success).toBe(true);
      const documents = renderKiroExport(spec);
      expect(validateKiroExport(documents, spec, 262_144).ok).toBe(true);
      const file = opportunityFile(opportunityId, SESSION);
      expect(file).not.toBeNull();
      expect(checkOpportunityFile(new TextDecoder().decode(file?.bytes), spec)).toBe(true);
      const archive = kiroArchive(opportunityId, SESSION);
      expect(archive?.contentType).toBe("application/zip");
      expect(archive?.filename).toMatch(/^[a-z0-9-]{1,48}\.zip$/);
      expect(
        KiroSpecExportSchema.safeParse({
          slug: archive?.filename.replace(/\.zip$/, ""),
          documents: [
            { name: "requirements.md", content: documents.requirements },
            { name: "design.md", content: documents.design },
            { name: "tasks.md", content: documents.tasks },
          ],
        }).success,
      ).toBe(true);
      // Local file headers: three stored entries, "PK\x03\x04".
      const bytes = archive?.bytes ?? new Uint8Array();
      expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
      expect(
        checkReferenceIntegrity(spec, {
          opportunityId,
          painPoint: { painPointId: spec.painPointId, title: "", description: "" },
          claims: spec.claims.map((claim) => ({ ...claim, statement: "" })),
          evidence: [],
          sources: spec.sources,
        }),
      ).toBe(true);
    }
    expect(productSpecification(UNKNOWN_ID, SESSION)).toBeNull();
  });
});

function call(
  backend: FakeBackend,
  method: string,
  path: string,
  options: { token?: string; credential?: string; body?: unknown } = {},
): { status: number; json: unknown; headers: Readonly<Record<string, string>>; body: unknown } {
  const headers: Record<string, string | undefined> = {
    apikey: KEY,
    authorization: `Bearer ${options.token ?? KEY}`,
    "content-type": "application/json",
  };
  if (options.credential !== undefined) headers["x-anonymous-credential"] = options.credential;
  const request: FakeRequest = {
    method,
    url: path,
    headers,
    body: options.body === undefined ? "" : JSON.stringify(options.body),
  };
  const result = backend.handle(request);
  const text = typeof result.body === "string" ? result.body : null;
  return {
    status: result.status,
    headers: result.headers,
    body: result.body,
    json: text === null ? null : JSON.parse(text),
  };
}

function finishResearch(backend: FakeBackend, sessionId: string, credential: string): void {
  for (let poll = 0; poll < 12; poll += 1) {
    const status = call(backend, "GET", `/functions/v1/research-status?id=${sessionId}`, {
      credential,
    });
    const parsed = ResearchCreateClientResponseSchema.parse(status.json);
    if (parsed.session.status === "completed") return;
  }
  throw new Error("research did not complete");
}

describe("Fake_Backend routes", () => {
  it("scripts eight stages, then completion, with schema-valid bodies", () => {
    const backend = createFakeBackend();
    const created = call(backend, "POST", "/functions/v1/research-create", { body: CONFIG });
    expect(created.status).toBe(201);
    const body = ResearchCreateResponseSchema.parse(created.json);
    const credential = body.anonymousCredential ?? "";
    expect(credential.startsWith(ANONYMOUS_CREDENTIAL_PREFIX)).toBe(true);
    const stages: (number | null)[] = [];
    for (let poll = 0; poll < 9; poll += 1) {
      const status = call(backend, "GET", `/functions/v1/research-status?id=${body.session.id}`, {
        credential,
      });
      const parsed = ResearchCreateClientResponseSchema.parse(status.json);
      stages.push(parsed.progress.currentStageIndex);
      expect(JSON.stringify(status.json)).not.toContain(credential);
    }
    expect(stages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, null]);
  });

  it("serves every Results_Route with a valid envelope and hides foreign sessions", () => {
    const backend = createFakeBackend();
    const created = ResearchCreateResponseSchema.parse(
      call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).json,
    );
    const credential = created.anonymousCredential ?? "";
    const sessionId = created.session.id;
    finishResearch(backend, sessionId, credential);
    const opportunityId = OPPORTUNITY_IDS.reminders;
    const reads: [string, string, Parameters<typeof ResultsEnvelopeSchema>[0]][] = [
      ["research-results", `sessionId=${sessionId}`, ResultsOverviewSchema],
      ["pain-points", `sessionId=${sessionId}`, PainPointListSchema],
      [
        "pain-point-detail",
        `sessionId=${sessionId}&painPointId=${PAIN_POINT_IDS.triage}`,
        PainPointDetailSchema,
      ],
      ["market-analysis", `sessionId=${sessionId}`, MarketAnalysisViewSchema],
      ["opportunities", `sessionId=${sessionId}`, OpportunityListSchema],
      [
        "opportunity-detail",
        `sessionId=${sessionId}&opportunityId=${opportunityId}`,
        OpportunityDetailSchema,
      ],
      ["evidence", `sessionId=${sessionId}&limit=3`, EvidencePageSchema],
      [
        "opportunity-audit",
        `sessionId=${sessionId}&opportunityId=${opportunityId}`,
        AuditViewSchema,
      ],
    ];
    for (const [route, query, schema] of reads) {
      const response = call(backend, "GET", `/functions/v1/${route}?${query}`, { credential });
      expect(response.status, route).toBe(200);
      expect(ResultsEnvelopeSchema(schema).safeParse(response.json).success, route).toBe(true);
    }
    const unaudited = call(
      backend,
      "GET",
      `/functions/v1/opportunity-audit?sessionId=${sessionId}&opportunityId=${UNAUDITED_OPPORTUNITY_ID}`,
      { credential },
    );
    expect(unaudited.status).toBe(404);
    // A second visitor sees the same 404 as for an unknown session.
    const other = ResearchCreateResponseSchema.parse(
      call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).json,
    );
    const foreign = call(backend, "GET", `/functions/v1/pain-points?sessionId=${sessionId}`, {
      credential: other.anonymousCredential ?? "",
    });
    const unknown = call(backend, "GET", `/functions/v1/pain-points?sessionId=${UNKNOWN_ID}`, {
      credential: other.anonymousCredential ?? "",
    });
    expect(foreign.status).toBe(404);
    expect(foreign.json).toEqual(unknown.json);
    expect(call(backend, "GET", `/functions/v1/pain-points?sessionId=${sessionId}`).status).toBe(
      401,
    );
  });

  it("delivers exports and enforces the export limit scenario", () => {
    const backend = createFakeBackend();
    const created = ResearchCreateResponseSchema.parse(
      call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).json,
    );
    const credential = created.anonymousCredential ?? "";
    const sessionId = created.session.id;
    const request = { sessionId, opportunityId: OPPORTUNITY_IDS.reminders };
    const early = call(backend, "POST", "/functions/v1/export-kiro-spec", {
      credential,
      body: request,
    });
    expect(early.status).toBe(409);
    finishResearch(backend, sessionId, credential);
    const json = call(backend, "POST", "/functions/v1/generate-specification", {
      credential,
      body: { ...request, format: "json" },
    });
    expect(SpecificationResponseSchema.safeParse(json.json).success).toBe(true);
    const markdown = call(backend, "POST", "/functions/v1/generate-specification", {
      credential,
      body: { ...request, format: "markdown" },
    });
    expect(markdown.status).toBe(200);
    expect(markdown.headers["Content-Type"]).toBe("text/markdown; charset=utf-8");
    const zip = call(backend, "POST", "/functions/v1/export-kiro-spec", {
      credential,
      body: request,
    });
    expect(zip.headers["Content-Type"]).toBe("application/zip");
    expect(zip.headers["Content-Disposition"]).toMatch(/filename="[a-z0-9-]+\.zip"/);
    call(backend, "POST", "/__control/scenario", { body: { name: "export_limit" } });
    const limited = call(backend, "POST", "/functions/v1/export-kiro-spec", {
      credential,
      body: request,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers["Retry-After"]).toBe("3600");
    const stillJson = call(backend, "POST", "/functions/v1/generate-specification", {
      credential,
      body: { ...request, format: "json" },
    });
    expect(stillJson.status).toBe(200);
  });

  it("registers, saves an anonymous session, and lists it in the library", () => {
    const backend = createFakeBackend();
    const created = ResearchCreateResponseSchema.parse(
      call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).json,
    );
    const credential = created.anonymousCredential ?? "";
    const signUp = backend.handle({
      method: "POST",
      url: "/auth/v1/signup",
      headers: { apikey: KEY },
      body: JSON.stringify({ email: "visitor@example.com", password: "secret-1" }),
    });
    expect(signUp.status).toBe(200);
    const token = (JSON.parse(signUp.body as string) as { access_token: string }).access_token;
    const wrongCredential = call(backend, "POST", "/functions/v1/research-save", {
      token,
      credential: "not-the-credential",
      body: { sessionId: created.session.id },
    });
    expect(wrongCredential.status).toBe(404);
    const saved = call(backend, "POST", "/functions/v1/research-save", {
      token,
      credential,
      body: { sessionId: created.session.id },
    });
    expect(ResearchSaveResponseSchema.safeParse(saved.json).success).toBe(true);
    const library = call(backend, "GET", "/functions/v1/research-library?limit=10&saved=true", {
      token,
    });
    expect(LibraryPageSchema.parse(library.json).items).toHaveLength(1);
    // The credential no longer opens the session; the account does.
    expect(
      call(backend, "GET", `/functions/v1/research-status?id=${created.session.id}`, { credential })
        .status,
    ).toBe(401);
    expect(
      call(backend, "GET", `/functions/v1/research-status?id=${created.session.id}`, { token })
        .status,
    ).toBe(200);
    expect(call(backend, "GET", "/functions/v1/research-library").status).toBe(401);
  });

  it("answers the Auth subset and rejects bad input", () => {
    const backend = createFakeBackend();
    const auth = (path: string, body: unknown, authorization?: string) =>
      backend.handle({
        method: "POST",
        url: path,
        headers: { apikey: KEY, ...(authorization === undefined ? {} : { authorization }) },
        body: JSON.stringify(body),
      });
    expect(auth("/auth/v1/signup", { email: "nope", password: "secret-1" }).status).toBe(422);
    expect(auth("/auth/v1/signup", { email: "a@example.com", password: "123" }).status).toBe(422);
    const ok = auth("/auth/v1/signup", { email: "a@example.com", password: "secret-1" });
    expect(ok.status).toBe(200);
    expect(auth("/auth/v1/signup", { email: "a@example.com", password: "secret-1" }).status).toBe(
      422,
    );
    expect(
      auth("/auth/v1/token?grant_type=password", { email: "a@example.com", password: "wrong-pw" })
        .status,
    ).toBe(400);
    const session = JSON.parse(
      auth("/auth/v1/token?grant_type=password", { email: "a@example.com", password: "secret-1" })
        .body as string,
    ) as {
      access_token: string;
      refresh_token: string;
    };
    expect(
      auth("/auth/v1/token?grant_type=refresh_token", { refresh_token: session.refresh_token })
        .status,
    ).toBe(200);
    const user = backend.handle({
      method: "GET",
      url: "/auth/v1/user",
      headers: { authorization: `Bearer ${session.access_token}` },
      body: "",
    });
    expect(user.status).toBe(200);
    expect(auth("/auth/v1/logout", {}, `Bearer ${session.access_token}`).status).toBe(204);
    const afterLogout = backend.handle({
      method: "GET",
      url: "/auth/v1/user",
      headers: { authorization: `Bearer ${session.access_token}` },
      body: "",
    });
    expect(afterLogout.status).toBe(401);
  });

  it("rejects invalid creation input and honors the create limit scenario", () => {
    const backend = createFakeBackend();
    expect(
      call(backend, "POST", "/functions/v1/research-create", { body: { audience: "x" } }).status,
    ).toBe(400);
    expect(
      call(backend, "POST", "/functions/v1/research-create", { body: { ...CONFIG, extra: 1 } })
        .status,
    ).toBe(400);
    call(backend, "POST", "/__control/scenario", { body: { name: "create_limit" } });
    expect(call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).status).toBe(
      429,
    );
    expect(call(backend, "GET", "/functions/v1/unknown-route").status).toBe(404);
  });

  it("ends the failed scenario in failed with a failure code", () => {
    const backend = createFakeBackend();
    call(backend, "POST", "/__control/scenario", { body: { name: "failed" } });
    const created = ResearchCreateResponseSchema.parse(
      call(backend, "POST", "/functions/v1/research-create", { body: CONFIG }).json,
    );
    const credential = created.anonymousCredential ?? "";
    let last = created.progress;
    for (let poll = 0; poll < 5; poll += 1) {
      last = ResearchCreateClientResponseSchema.parse(
        call(backend, "GET", `/functions/v1/research-status?id=${created.session.id}`, {
          credential,
        }).json,
      ).progress;
    }
    expect(last.status).toBe("failed");
    expect(last.failureCode).toBe("provider_error");
    expect(last.stages.map((stage) => stage.state)).toEqual([
      "completed",
      "completed",
      "failed",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });
});
