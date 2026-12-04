/**
 * Fake_Backend HTTP server (Decision D15, DD19).
 *
 * Implements the Existing_Routes (`research-create`, `research-status`, the eight Results_Routes)
 * and the Application_Routes (`research-save`, `research-library`, `generate-specification`,
 * `export-kiro-spec`) under `/functions/v1/`, plus the Auth subset under `/auth/v1/`, from the
 * validated fixtures. It has no WebSocket and no provider, credential, or database. It sits behind
 * the real Credential_Proxy, so it reads the same identity headers the Edge_Routes read.
 *
 * Test control (never used by the Web_App): `GET /__health`, `POST /__control/scenario`,
 * `POST /__control/reset`, `GET /__control/credentials`, `POST /__control/expire-credentials`,
 * `POST /__control/auth-confirmation` (`{ required }`), `POST /__control/confirm-email`
 * (`{ email }`, answers the code of the confirmation link).
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ConfigurationInputSchema,
  KiroExportRequestSchema,
  ResearchConfigurationSchema,
  ResearchDeleteRequestSchema,
  ResearchSaveRequestSchema,
  SpecificationRequestSchema,
  type LibraryPage,
  type ResearchCreateClientResponse,
  type ResearchCreateResponse,
} from "@problem-hunter/contracts";
import { createAuth, type Auth, type HttpResult } from "./auth.ts";
import {
  MARKET_ANALYSIS,
  OPPORTUNITY_AUDITS,
  OPPORTUNITY_CARDS,
  OPPORTUNITY_DETAILS,
  PAIN_POINTS,
  emptyResultsOverview,
  evidencePage,
  kiroArchive,
  opportunityFile,
  painPointDetail,
  productSpecification,
  resultsOverview,
  type ExportFile,
} from "./fixtures.ts";
import {
  SCENARIOS,
  SCENARIO_NAMES,
  advance,
  checkCredential,
  createSession,
  createState,
  isCompleted,
  issueCredential,
  resetState,
  statusOf,
  toProgressView,
  toSessionView,
  type FakeState,
  type Owner,
  type ScenarioName,
  type SessionRecord,
} from "./scenario.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 64 * 1024;
const LIBRARY_DEFAULT_LIMIT = 20;
const LIBRARY_MAX_LIMIT = 50;
const EVIDENCE_DEFAULT_LIMIT = 100;
const EXPORT_RETRY_AFTER_SECONDS = 3600;

const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  AUTHENTICATION_REQUIRED: 401,
  ANONYMOUS_ACCESS_EXPIRED: 401,
  ALREADY_SAVED: 409,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  RESEARCH_NOT_COMPLETE: 409,
  LIMIT_EXCEEDED: 429,
} as const;
type ErrorCode = keyof typeof ERROR_STATUS;

const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: "The request could not be validated.",
  AUTHENTICATION_REQUIRED: "Authentication is required for this action.",
  ANONYMOUS_ACCESS_EXPIRED: "Your temporary access has expired. Please sign in again.",
  ALREADY_SAVED: "This project was already saved.",
  NOT_FOUND: "The requested research session was not found.",
  METHOD_NOT_ALLOWED: "This method is not allowed for this endpoint.",
  RESEARCH_NOT_COMPLETE: "This research has not finished yet.",
  LIMIT_EXCEEDED: "You have reached the limit for this period. Please try again later.",
};

export interface FakeRequest {
  readonly method: string;
  /** Path and query, as received. */
  readonly url: string;
  /** Lower-case header names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string;
}

export interface FakeBackend {
  readonly state: FakeState;
  readonly auth: Auth;
  handle(request: FakeRequest): HttpResult;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResult {
  return {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(body),
  };
}

function apiError(code: ErrorCode, headers: Record<string, string> = {}): HttpResult {
  return json(ERROR_STATUS[code], { code, message: ERROR_MESSAGES[code] }, headers);
}

function download(file: ExportFile): HttpResult {
  return {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Content-Length": String(file.bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
    body: file.bytes,
  };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

type Identity =
  | { readonly kind: "user"; readonly userId: string }
  | { readonly kind: "anonymous"; readonly credential: string | null }
  | { readonly kind: "invalid" };

/** Reads the same headers the proxy builds: the project key as bearer means anonymous. */
function identify(request: FakeRequest, auth: Auth): Identity {
  const match = /^Bearer (\S{1,4096})$/.exec(request.headers.authorization ?? "");
  const token = match?.[1];
  if (token === undefined) return { kind: "invalid" };
  if (token === request.headers.apikey) {
    return { kind: "anonymous", credential: request.headers["x-anonymous-credential"] ?? null };
  }
  const user = auth.userFromToken(token);
  return user === null ? { kind: "invalid" } : { kind: "user", userId: user.id };
}

export function createFakeBackend(options: { readonly now?: () => number } = {}): FakeBackend {
  const now = options.now ?? ((): number => Date.now());
  const state = createState();
  const auth = createAuth(now);
  const nowIso = (): string => new Date(now()).toISOString();

  /** Missing, foreign, and unknown sessions all answer the same 404. */
  function ownedSession(
    sessionId: string | null | undefined,
    identity: Identity,
  ): SessionRecord | HttpResult {
    if (sessionId === null || sessionId === undefined || !UUID_PATTERN.test(sessionId)) {
      return apiError("VALIDATION_FAILED");
    }
    if (identity.kind === "invalid") return apiError("AUTHENTICATION_REQUIRED");
    if (identity.kind === "anonymous") {
      if (identity.credential === null) return apiError("AUTHENTICATION_REQUIRED");
      if (checkCredential(state, identity.credential, now()) !== "valid") {
        return apiError("AUTHENTICATION_REQUIRED");
      }
    }
    const record = state.sessions.get(sessionId);
    if (record === undefined) return apiError("NOT_FOUND");
    const owns =
      identity.kind === "user"
        ? record.owner.kind === "user" && record.owner.userId === identity.userId
        : record.owner.kind === "anonymous" && record.owner.credential === identity.credential;
    return owns ? record : apiError("NOT_FOUND");
  }

  function isResult(value: SessionRecord | HttpResult): value is HttpResult {
    return "status" in value;
  }

  function clientBody(record: SessionRecord): ResearchCreateClientResponse {
    return {
      session: toSessionView(record),
      progress: toProgressView(record),
      ...(record.owner.kind === "user" ? { progressTopic: `progress:${record.id}` } : {}),
    };
  }

  function researchCreate(request: FakeRequest): HttpResult {
    if (request.method !== "POST") return apiError("METHOD_NOT_ALLOWED", { Allow: "POST" });
    const identity = identify(request, auth);
    if (identity.kind === "invalid") return apiError("AUTHENTICATION_REQUIRED");
    const input = ConfigurationInputSchema.safeParse(parseJson(request.body));
    const configuration = input.success ? ResearchConfigurationSchema.safeParse(input.data) : null;
    if (configuration === null || !configuration.success) return apiError("VALIDATION_FAILED");
    if (state.scenario.createLimited) return apiError("LIMIT_EXCEEDED", { "Retry-After": "60" });
    if (identity.kind === "user") {
      const record = createSession(
        state,
        { kind: "user", userId: identity.userId },
        configuration.data,
        nowIso(),
      );
      return json(201, clientBody(record));
    }
    const issued = issueCredential(state, now());
    const owner: Owner = { kind: "anonymous", credential: issued.credential };
    const record = createSession(state, owner, configuration.data, nowIso());
    const body: ResearchCreateResponse = {
      ...clientBody(record),
      anonymousCredential: issued.credential,
      anonymousExpiresAt: new Date(issued.expiresAtMs).toISOString(),
    };
    return json(201, body);
  }

  function researchStatus(request: FakeRequest, query: URLSearchParams): HttpResult {
    if (request.method !== "GET") return apiError("METHOD_NOT_ALLOWED", { Allow: "GET" });
    const found = ownedSession(query.get("id"), identify(request, auth));
    if (isResult(found)) return found;
    advance(state, found, nowIso());
    return json(200, clientBody(found));
  }

  function envelope(record: SessionRecord, data: unknown): HttpResult {
    return json(200, {
      sessionId: record.id,
      sessionStatus: statusOf(record),
      resultsComplete: isCompleted(record),
      data,
    });
  }

  function uuidParam(query: URLSearchParams, name: string): string | null | "invalid" {
    const value = query.get(name);
    if (value === null) return null;
    return UUID_PATTERN.test(value) ? value : "invalid";
  }

  function results(route: string, request: FakeRequest, query: URLSearchParams): HttpResult {
    if (request.method !== "GET") return apiError("METHOD_NOT_ALLOWED", { Allow: "GET" });
    const found = ownedSession(query.get("sessionId"), identify(request, auth));
    if (isResult(found)) return found;
    const ready = isCompleted(found);
    const painPointId = uuidParam(query, "painPointId");
    const opportunityId = uuidParam(query, "opportunityId");
    const claimId = uuidParam(query, "claimId");
    if (painPointId === "invalid" || opportunityId === "invalid" || claimId === "invalid") {
      return apiError("VALIDATION_FAILED");
    }
    switch (route) {
      case "research-results":
        return envelope(
          found,
          ready
            ? resultsOverview(toSessionView(found))
            : emptyResultsOverview(toSessionView(found)),
        );
      case "pain-points":
        return envelope(found, { painPoints: ready ? PAIN_POINTS : [] });
      case "pain-point-detail": {
        const detail = ready && painPointId !== null ? painPointDetail(painPointId) : null;
        return detail === null ? apiError("NOT_FOUND") : envelope(found, detail);
      }
      case "market-analysis":
        return envelope(
          found,
          ready
            ? {
                analyses: MARKET_ANALYSIS.analyses.filter(
                  (row) => painPointId === null || row.painPointId === painPointId,
                ),
                marketContext: MARKET_ANALYSIS.marketContext,
              }
            : { analyses: [], marketContext: null },
        );
      case "opportunities":
        return envelope(found, {
          opportunities: ready
            ? OPPORTUNITY_CARDS.filter(
                (row) => painPointId === null || row.painPointId === painPointId,
              )
            : [],
        });
      case "opportunity-detail": {
        const detail =
          ready && opportunityId !== null ? OPPORTUNITY_DETAILS[opportunityId] : undefined;
        return detail === undefined ? apiError("NOT_FOUND") : envelope(found, detail);
      }
      case "evidence": {
        const rawLimit = query.get("limit");
        const limit = rawLimit === null ? EVIDENCE_DEFAULT_LIMIT : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > EVIDENCE_DEFAULT_LIMIT) {
          return apiError("VALIDATION_FAILED");
        }
        const filter = {
          ...(claimId === null ? {} : { claimId }),
          ...(painPointId === null ? {} : { painPointId }),
          ...(opportunityId === null ? {} : { opportunityId }),
        };
        return envelope(
          found,
          ready
            ? evidencePage(filter, limit, query.get("cursor") ?? undefined)
            : { items: [], nextCursor: null },
        );
      }
      default: {
        // opportunity-audit: a missing audit is the "not audited yet" state.
        const audit =
          ready && opportunityId !== null ? OPPORTUNITY_AUDITS[opportunityId] : undefined;
        return audit === undefined ? apiError("NOT_FOUND") : envelope(found, audit);
      }
    }
  }

  function researchSave(request: FakeRequest): HttpResult {
    if (request.method !== "POST") return apiError("METHOD_NOT_ALLOWED", { Allow: "POST" });
    const identity = identify(request, auth);
    if (identity.kind !== "user") return apiError("AUTHENTICATION_REQUIRED");
    const body = ResearchSaveRequestSchema.safeParse(parseJson(request.body));
    if (!body.success) return apiError("VALIDATION_FAILED");
    const record = state.sessions.get(body.data.sessionId);
    if (record === undefined) return apiError("NOT_FOUND");
    if (record.owner.kind === "user") {
      if (record.owner.userId !== identity.userId) return apiError("NOT_FOUND");
      if (record.isSaved) return apiError("ALREADY_SAVED");
    } else {
      // Ownership transfer needs the anonymous credential of that session (Requirement 23).
      const credential = request.headers["x-anonymous-credential"];
      if (credential === undefined || credential !== record.owner.credential) {
        return apiError("NOT_FOUND");
      }
      if (checkCredential(state, credential, now()) !== "valid") {
        return apiError("ANONYMOUS_ACCESS_EXPIRED");
      }
      state.credentials.delete(credential);
      record.owner = { kind: "user", userId: identity.userId };
    }
    record.isSaved = true;
    return json(200, { session: toSessionView(record) });
  }

  function researchDelete(request: FakeRequest): HttpResult {
    if (request.method !== "POST") return apiError("METHOD_NOT_ALLOWED", { Allow: "POST" });
    const identity = identify(request, auth);
    if (identity.kind !== "user") return apiError("AUTHENTICATION_REQUIRED");
    const body = ResearchDeleteRequestSchema.safeParse(parseJson(request.body));
    if (!body.success) return apiError("VALIDATION_FAILED");
    const record = state.sessions.get(body.data.sessionId);
    if (
      record === undefined ||
      record.owner.kind !== "user" ||
      record.owner.userId !== identity.userId
    ) {
      return apiError("NOT_FOUND");
    }
    if (record.step !== 9 && record.failedAtStage === null)
      return apiError("RESEARCH_NOT_COMPLETE");
    state.sessions.delete(record.id);
    return json(200, { deleted: true, sessionId: record.id });
  }

  function researchLibrary(request: FakeRequest, query: URLSearchParams): HttpResult {
    if (request.method !== "GET") return apiError("METHOD_NOT_ALLOWED", { Allow: "GET" });
    const identity = identify(request, auth);
    if (identity.kind !== "user") return apiError("AUTHENTICATION_REQUIRED");
    const rawLimit = query.get("limit");
    const limit = rawLimit === null ? LIBRARY_DEFAULT_LIMIT : Number(rawLimit);
    const cursor = query.get("cursor");
    const saved = query.get("saved");
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > LIBRARY_MAX_LIMIT ||
      (saved !== null && saved !== "true") ||
      (cursor !== null && !/^\d{1,6}$/.test(cursor))
    ) {
      return apiError("VALIDATION_FAILED");
    }
    const owned = [...state.sessions.values()]
      .filter(
        (record) =>
          record.owner.kind === "user" &&
          record.owner.userId === identity.userId &&
          (saved === null || record.isSaved),
      )
      .reverse();
    const offset = cursor === null ? 0 : Number(cursor);
    const page: LibraryPage = {
      items: owned.slice(offset, offset + limit).map(toSessionView),
      nextCursor: offset + limit < owned.length ? String(offset + limit) : null,
    };
    return json(200, page);
  }

  /** Common path of the three export-bearing routes. `kind` decides what is delivered. */
  function exportRoute(route: string, request: FakeRequest): HttpResult {
    if (request.method !== "POST") return apiError("METHOD_NOT_ALLOWED", { Allow: "POST" });
    const parsedBody = parseJson(request.body);
    const parsed =
      route === "export-kiro-spec"
        ? KiroExportRequestSchema.safeParse(parsedBody)
        : SpecificationRequestSchema.safeParse(parsedBody);
    if (!parsed.success) return apiError("VALIDATION_FAILED");
    const found = ownedSession(parsed.data.sessionId, identify(request, auth));
    if (isResult(found)) return found;
    if (!isCompleted(found)) return apiError("RESEARCH_NOT_COMPLETE");
    const session = toSessionView(found);
    const { opportunityId } = parsed.data;
    if (OPPORTUNITY_DETAILS[opportunityId] === undefined) return apiError("NOT_FOUND");
    if ("format" in parsed.data && parsed.data.format === "json") {
      const specification = productSpecification(opportunityId, session);
      return specification === null ? apiError("NOT_FOUND") : json(200, { specification });
    }
    // The JSON view records no usage; each delivered file does.
    if (state.exportsUsed >= state.scenario.exportsAllowed) {
      return apiError("LIMIT_EXCEEDED", { "Retry-After": String(EXPORT_RETRY_AFTER_SECONDS) });
    }
    const file =
      route === "export-kiro-spec"
        ? kiroArchive(opportunityId, session)
        : opportunityFile(opportunityId, session);
    if (file === null) return apiError("NOT_FOUND");
    state.exportsUsed += 1;
    return download(file);
  }

  function control(request: FakeRequest, path: string): HttpResult {
    if (path === "/__health") return json(200, { ok: true });
    if (path === "/__control/reset" && request.method === "POST") {
      resetState(state);
      auth.reset();
      return json(200, { ok: true });
    }
    if (path === "/__control/scenario" && request.method === "POST") {
      const body = parseJson(request.body);
      const name =
        typeof body === "object" && body !== null && "name" in body ? (body.name as unknown) : null;
      if (typeof name !== "string" || !(SCENARIO_NAMES as readonly string[]).includes(name)) {
        return apiError("VALIDATION_FAILED");
      }
      const base = SCENARIOS[name as ScenarioName];
      const allowed =
        typeof body === "object" && body !== null && "exportsAllowed" in body
          ? (body.exportsAllowed as unknown)
          : undefined;
      state.scenario =
        typeof allowed === "number" && Number.isInteger(allowed) && allowed >= 0
          ? { ...base, exportsAllowed: allowed }
          : base;
      state.exportsUsed = 0;
      return json(200, { scenario: state.scenario.name });
    }
    if (path === "/__control/auth-confirmation" && request.method === "POST") {
      const body = parseJson(request.body);
      const required =
        typeof body === "object" && body !== null && "required" in body ? body.required : null;
      if (typeof required !== "boolean") return apiError("VALIDATION_FAILED");
      auth.setConfirmationRequired(required);
      return json(200, { required });
    }
    if (path === "/__control/confirm-email" && request.method === "POST") {
      const body = parseJson(request.body);
      const email =
        typeof body === "object" && body !== null && "email" in body ? body.email : null;
      const code = typeof email === "string" ? auth.confirm(email) : null;
      return code === null ? apiError("NOT_FOUND") : json(200, { code });
    }
    if (path === "/__control/credentials" && request.method === "GET") {
      return json(200, { credentials: [...state.credentials.keys()] });
    }
    if (path === "/__control/expire-credentials" && request.method === "POST") {
      for (const record of state.credentials.values()) record.expired = true;
      return json(200, { ok: true });
    }
    return apiError("NOT_FOUND");
  }

  return {
    state,
    auth,
    handle(request) {
      const url = new URL(request.url, "http://fake-backend.invalid");
      const path = url.pathname;
      if (path.startsWith("/__")) return control(request, path);
      const authResult = auth.handle({
        method: request.method,
        path,
        query: url.searchParams,
        authorization: request.headers.authorization ?? null,
        body: request.body,
      });
      if (authResult !== null) return authResult;
      const match = /^\/functions\/v1\/([a-z-]{1,40})$/.exec(path);
      const route = match?.[1];
      if (route === undefined) return apiError("NOT_FOUND");
      switch (route) {
        case "research-create":
          return researchCreate(request);
        case "research-status":
          return researchStatus(request, url.searchParams);
        case "research-results":
        case "pain-points":
        case "pain-point-detail":
        case "market-analysis":
        case "opportunities":
        case "opportunity-detail":
        case "evidence":
        case "opportunity-audit":
          return results(route, request, url.searchParams);
        case "research-save":
          return researchSave(request);
        case "research-delete":
          return researchDelete(request);
        case "research-library":
          return researchLibrary(request, url.searchParams);
        case "generate-specification":
        case "export-kiro-spec":
          return exportRoute(route, request);
        default:
          return apiError("NOT_FOUND");
      }
    },
  };
}

function readBody(incoming: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    incoming.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        resolve(null);
        incoming.destroy();
        return;
      }
      chunks.push(chunk);
    });
    incoming.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    incoming.on("error", () => resolve(null));
  });
}

const CORS_ALLOWED_METHODS = "GET, POST, PUT, DELETE, OPTIONS";

/**
 * The browser calls only `/auth/v1/` directly, so only that path needs CORS. The origin is
 * echoed: this server is local test infrastructure and never receives a real credential.
 */
function corsHeaders(incoming: IncomingMessage): Record<string, string> {
  const origin = incoming.headers.origin;
  if (origin === undefined || !(incoming.url ?? "").startsWith("/auth/v1/")) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": CORS_ALLOWED_METHODS,
    "Access-Control-Allow-Headers":
      incoming.headers["access-control-request-headers"] ??
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Expose-Headers": "x-supabase-api-version",
    Vary: "Origin",
  };
}

export interface RunningFakeBackend {
  readonly url: string;
  readonly port: number;
  readonly backend: FakeBackend;
  close(): Promise<void>;
}

export async function startFakeBackend(options: {
  readonly port: number;
  readonly host?: string;
}): Promise<RunningFakeBackend> {
  const host = options.host ?? "127.0.0.1";
  const backend = createFakeBackend();
  const server: Server = createServer((incoming, outgoing) => {
    void (async () => {
      const cors = corsHeaders(incoming);
      if (incoming.method === "OPTIONS") {
        outgoing.writeHead(204, cors).end();
        return;
      }
      const body = await readBody(incoming);
      if (body === null) {
        outgoing
          .writeHead(413, { "Content-Type": "application/json", ...cors })
          .end(JSON.stringify({ code: "PAYLOAD_TOO_LARGE", message: "The request is too large." }));
        return;
      }
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(incoming.headers)) {
        headers[name] = Array.isArray(value) ? value.join(", ") : value;
      }
      const result = backend.handle({
        method: incoming.method ?? "GET",
        url: incoming.url ?? "/",
        headers,
        body,
      });
      outgoing.writeHead(result.status, { ...result.headers, ...cors });
      outgoing.end(result.body === null ? undefined : Buffer.from(result.body));
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500, { "Content-Type": "application/json" });
      outgoing.end(JSON.stringify({ code: "INTERNAL_ERROR", message: "Something went wrong." }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://${host}:${address.port}`,
    port: address.port,
    backend,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
