import {
  AuditViewSchema,
  EvidencePageSchema,
  LibraryPageSchema,
  MarketAnalysisViewSchema,
  OpportunityDetailSchema,
  OpportunityListSchema,
  PainPointDetailSchema,
  PainPointListSchema,
  ResearchCancelResponseSchema,
  ResearchCreateClientResponseSchema,
  ResearchDeleteResponseSchema,
  ResearchSaveResponseSchema,
  ResultsEnvelopeSchema,
  ResultsOverviewSchema,
  SpecificationResponseSchema,
  ApiErrorSchema,
  type AuditView,
  type ConfigurationInput,
  type EvidencePage,
  type LibraryPage,
  type MarketAnalysisView,
  type OpportunityDetail,
  type OpportunityList,
  type PainPointDetail,
  type PainPointList,
  type PublicWebEnvResult,
  type ResearchCancelResponse,
  type ResearchCreateClientResponse,
  type ResearchDeleteResponse,
  type ResearchSaveResponse,
  type ResultsOverview,
  type SessionStatus,
  type SpecificationResponse,
} from "@problem-hunter/contracts";
import type { ProxyRouteName } from "../app/api/ph/_proxy/allow-list.ts";
import {
  configurationClientError,
  networkClientError,
  timeoutClientError,
  toClientError,
  unexpectedResponseClientError,
  type ClientError,
} from "./client-error.ts";
import {
  filenameFromContentDisposition,
  hasContentType,
  safeDownloadFilename,
  type Download,
  type DownloadKind,
} from "./download.ts";
import { isUuid } from "./ids.ts";

export type { Download } from "./download.ts";

export type Identity = "user" | "anonymous";

export type ApiResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ClientError };

export interface ApiClientDeps {
  readonly fetch: typeof fetch;
  /** From the Supabase_Client_Module session; null when nobody is signed in. */
  readonly getAccessToken: () => Promise<string | null>;
  readonly env: PublicWebEnvResult;
  /** Replaceable for timeout tests. */
  readonly setTimer?: typeof setTimeout;
}

export interface ResultsEnvelope<T> {
  readonly sessionId: string;
  readonly sessionStatus: SessionStatus;
  readonly resultsComplete: boolean;
  readonly data: T;
}

/** The eight Results_Routes. */
export interface ResultsData {
  readonly "research-results": ResultsOverview;
  readonly "pain-points": PainPointList;
  readonly "pain-point-detail": PainPointDetail;
  readonly "market-analysis": MarketAnalysisView;
  readonly opportunities: OpportunityList;
  readonly "opportunity-detail": OpportunityDetail;
  readonly evidence: EvidencePage;
  readonly "opportunity-audit": AuditView;
}
export type ResultsRoute = keyof ResultsData;

export interface ResultsParams {
  readonly "research-results": { readonly sessionId: string };
  readonly "pain-points": { readonly sessionId: string };
  readonly "pain-point-detail": { readonly sessionId: string; readonly painPointId: string };
  readonly "market-analysis": { readonly sessionId: string; readonly painPointId?: string };
  readonly opportunities: { readonly sessionId: string; readonly painPointId?: string };
  readonly "opportunity-detail": { readonly sessionId: string; readonly opportunityId: string };
  readonly evidence: {
    readonly sessionId: string;
    readonly claimId?: string;
    readonly painPointId?: string;
    readonly opportunityId?: string;
    readonly limit?: number;
    readonly cursor?: string;
  };
  readonly "opportunity-audit": { readonly sessionId: string; readonly opportunityId: string };
}

export interface LibraryParams {
  readonly limit: number;
  readonly cursor?: string;
  readonly saved?: true;
}

export interface ApiClient {
  createResearch(
    body: ConfigurationInput,
    identity: Identity,
    signal?: AbortSignal,
  ): Promise<ApiResult<ResearchCreateClientResponse>>;
  getStatus(
    sessionId: string,
    identity: Identity,
    signal?: AbortSignal,
  ): Promise<ApiResult<ResearchCreateClientResponse>>;
  getResults<R extends ResultsRoute>(
    route: R,
    params: ResultsParams[R],
    identity: Identity,
    signal?: AbortSignal,
  ): Promise<ApiResult<ResultsEnvelope<ResultsData[R]>>>;
  saveResearch(sessionId: string, signal?: AbortSignal): Promise<ApiResult<ResearchSaveResponse>>;
  /** Stops a running research. Send only from a click handler; never retried. */
  cancelResearch(sessionId: string, identity: Identity): Promise<ApiResult<ResearchCancelResponse>>;
  /**
   * Permanently deletes one finished research of the signed-in user. Registered users only
   * (carries the token); send only from a click handler after confirmation; never retried.
   */
  deleteResearch(sessionId: string): Promise<ApiResult<ResearchDeleteResponse>>;
  listLibrary(params: LibraryParams, signal?: AbortSignal): Promise<ApiResult<LibraryPage>>;
  getSpecification(
    sessionId: string,
    opportunityId: string,
    identity: Identity,
    signal?: AbortSignal,
  ): Promise<ApiResult<SpecificationResponse>>;
  /** Export request: send only from a click handler. Never retried (Requirement 10.10). */
  downloadOpportunityFile(
    sessionId: string,
    opportunityId: string,
    identity: Identity,
  ): Promise<ApiResult<Download>>;
  /** Export request: send only from a click handler. Never retried (Requirement 10.10). */
  downloadKiroArchive(
    sessionId: string,
    opportunityId: string,
    identity: Identity,
  ): Promise<ApiResult<Download>>;
  clearCredential(): Promise<ApiResult<null>>;
}

export const JSON_TIMEOUT_MS = 15_000;
export const DOWNLOAD_TIMEOUT_MS = 30_000;
const CURSOR_MAX_LENGTH = 200;
const LIMIT_MAX = 100;

interface ParsedBody<T> {
  safeParse(
    value: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false };
}

const RESULTS_SCHEMAS: {
  readonly [R in ResultsRoute]: ParsedBody<ResultsEnvelope<ResultsData[R]>>;
} = {
  "research-results": ResultsEnvelopeSchema(ResultsOverviewSchema),
  "pain-points": ResultsEnvelopeSchema(PainPointListSchema),
  "pain-point-detail": ResultsEnvelopeSchema(PainPointDetailSchema),
  "market-analysis": ResultsEnvelopeSchema(MarketAnalysisViewSchema),
  opportunities: ResultsEnvelopeSchema(OpportunityListSchema),
  "opportunity-detail": ResultsEnvelopeSchema(OpportunityDetailSchema),
  evidence: ResultsEnvelopeSchema(EvidencePageSchema),
  "opportunity-audit": ResultsEnvelopeSchema(AuditViewSchema),
};

/** Query parameter names that are identifiers and must pass the UUID check. */
const UUID_PARAMS: ReadonlySet<string> = new Set([
  "id",
  "sessionId",
  "painPointId",
  "opportunityId",
  "claimId",
]);

type QueryValue = string | number | true | undefined;
type Query = Readonly<Record<string, QueryValue>>;

interface RequestSpec {
  readonly route: ProxyRouteName;
  readonly method: "GET" | "POST";
  readonly query?: Query;
  readonly body?: unknown;
  readonly identity: Identity;
  readonly bearer: boolean;
  readonly download?: DownloadKind;
  readonly signal?: AbortSignal;
}

function failure<T>(error: ClientError): ApiResult<T> {
  return { ok: false, error };
}

function notFound<T>(): ApiResult<T> {
  return failure(toClientError(404, null, null, "research-status"));
}

/** Builds the query string, or returns the Client_Error to answer without a request. */
function buildQuery(query: Query): { readonly search: string } | { readonly error: ClientError } {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) {
      continue;
    }
    if (UUID_PARAMS.has(name)) {
      if (!isUuid(value)) {
        return { error: toClientError(404, null, null, "research-status") };
      }
    } else if (name === "limit") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > LIMIT_MAX) {
        return { error: toClientError(400, null, null, "research-status") };
      }
    } else if (name === "cursor") {
      if (typeof value !== "string" || value.length < 1 || value.length > CURSOR_MAX_LENGTH) {
        return { error: toClientError(400, null, null, "research-status") };
      }
    } else if (name === "saved") {
      if (value !== true) {
        return { error: toClientError(400, null, null, "research-status") };
      }
    }
    search.append(name, String(value));
  }
  const text = search.toString();
  return { search: text === "" ? "" : `?${text}` };
}

export function makeApiClient(deps: ApiClientDeps): ApiClient {
  const timer = deps.setTimer ?? setTimeout;

  async function readAccessToken(): Promise<string | null> {
    try {
      return await deps.getAccessToken();
    } catch {
      return null;
    }
  }

  async function readErrorCode(response: Response): Promise<string | null> {
    try {
      const parsed = ApiErrorSchema.safeParse(JSON.parse(await response.text()));
      return parsed.success ? parsed.data.code : null;
    } catch {
      return null;
    }
  }

  /**
   * Sends one request and passes a 2xx response to `handle`. Failures become
   * Client_Errors that never carry server text. Nothing is logged and nothing
   * is retried (Requirements 10.7, 10.10).
   */
  async function run<T>(
    spec: RequestSpec,
    handle: (response: Response) => Promise<ApiResult<T>>,
  ): Promise<ApiResult<T>> {
    if (!deps.env.ok) {
      return failure(configurationClientError());
    }
    let search = "";
    if (spec.query !== undefined) {
      const built = buildQuery(spec.query);
      if ("error" in built) {
        return failure(built.error);
      }
      search = built.search;
    }
    if (spec.signal?.aborted === true) {
      return failure(networkClientError());
    }

    const headers: Record<string, string> = {
      "x-ph-identity": spec.identity,
      Accept: spec.download === undefined ? "application/json" : "text/markdown, application/zip",
    };
    if (spec.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (spec.bearer) {
      const token = await readAccessToken();
      if (token !== null && token !== "") {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = (): void => controller.abort();
    spec.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timeoutHandle = timer(
      () => {
        timedOut = true;
        controller.abort();
      },
      spec.download === undefined ? JSON_TIMEOUT_MS : DOWNLOAD_TIMEOUT_MS,
    );

    try {
      const response = await deps.fetch(`/api/ph/${spec.route}${search}`, {
        method: spec.method,
        headers,
        ...(spec.body !== undefined ? { body: JSON.stringify(spec.body) } : {}),
        signal: controller.signal,
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        const code = await readErrorCode(response);
        return failure(
          toClientError(response.status, code, response.headers.get("Retry-After"), spec.route),
        );
      }
      return await handle(response);
    } catch {
      return failure(timedOut ? timeoutClientError() : networkClientError());
    } finally {
      clearTimeout(timeoutHandle);
      spec.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  async function parseJson<T>(response: Response, schema: ParsedBody<T>): Promise<ApiResult<T>> {
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      // A read aborted by the timeout or the caller must stay a timeout or network error.
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      return failure(unexpectedResponseClientError());
    }
    const parsed = schema.safeParse(body);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : failure(unexpectedResponseClientError());
  }

  async function readDownload(
    response: Response,
    kind: DownloadKind,
  ): Promise<ApiResult<Download>> {
    if (!hasContentType(response.headers.get("Content-Type"), kind)) {
      return failure(unexpectedResponseClientError());
    }
    const blob = await response.blob();
    const filename = safeDownloadFilename(
      filenameFromContentDisposition(response.headers.get("Content-Disposition")),
      kind,
    );
    return { ok: true, value: { blob, filename } };
  }

  function requireUuids<T>(...ids: readonly string[]): ApiResult<T> | null {
    return ids.every(isUuid) ? null : notFound<T>();
  }

  return {
    createResearch(body, identity, signal) {
      return run(
        {
          route: "research-create",
          method: "POST",
          body,
          identity,
          bearer: identity === "user",
          signal,
        },
        (response) => parseJson(response, ResearchCreateClientResponseSchema),
      );
    },

    getStatus(sessionId, identity, signal) {
      return run(
        {
          route: "research-status",
          method: "GET",
          query: { id: sessionId },
          identity,
          bearer: identity === "user",
          signal,
        },
        (response) => parseJson(response, ResearchCreateClientResponseSchema),
      );
    },

    cancelResearch(sessionId, identity) {
      const invalid = requireUuids<ResearchCancelResponse>(sessionId);
      if (invalid !== null) return Promise.resolve(invalid);
      return run(
        {
          route: "research-cancel",
          method: "POST",
          body: { sessionId },
          identity,
          bearer: identity === "user",
        },
        (response) => parseJson(response, ResearchCancelResponseSchema),
      );
    },
    deleteResearch(sessionId) {
      const invalid = requireUuids<ResearchDeleteResponse>(sessionId);
      if (invalid !== null) return Promise.resolve(invalid);
      return run(
        {
          route: "research-delete",
          method: "POST",
          body: { sessionId },
          identity: "user",
          bearer: true,
        },
        (response) => parseJson(response, ResearchDeleteResponseSchema),
      );
    },
    getResults(route, params, identity, signal) {
      const schema = RESULTS_SCHEMAS[route] as ParsedBody<
        ResultsEnvelope<ResultsData[typeof route]>
      >;
      return run(
        {
          route,
          method: "GET",
          query: params as Query,
          identity,
          bearer: identity === "user",
          signal,
        },
        (response) => parseJson(response, schema),
      );
    },

    saveResearch(sessionId, signal) {
      const invalid = requireUuids<ResearchSaveResponse>(sessionId);
      if (invalid !== null) {
        return Promise.resolve(invalid);
      }
      // research-save always carries the token and, through the proxy, the cookie.
      return run(
        {
          route: "research-save",
          method: "POST",
          body: { sessionId },
          identity: "user",
          bearer: true,
          signal,
        },
        (response) => parseJson(response, ResearchSaveResponseSchema),
      );
    },

    listLibrary(params, signal) {
      return run(
        {
          route: "research-library",
          method: "GET",
          query: { limit: params.limit, cursor: params.cursor, saved: params.saved },
          identity: "user",
          bearer: true,
          signal,
        },
        (response) => parseJson(response, LibraryPageSchema),
      );
    },

    getSpecification(sessionId, opportunityId, identity, signal) {
      const invalid = requireUuids<SpecificationResponse>(sessionId, opportunityId);
      if (invalid !== null) {
        return Promise.resolve(invalid);
      }
      return run(
        {
          route: "generate-specification",
          method: "POST",
          body: { sessionId, opportunityId, format: "json" },
          identity,
          bearer: identity === "user",
          signal,
        },
        (response) => parseJson(response, SpecificationResponseSchema),
      );
    },

    downloadOpportunityFile(sessionId, opportunityId, identity) {
      const invalid = requireUuids<Download>(sessionId, opportunityId);
      if (invalid !== null) {
        return Promise.resolve(invalid);
      }
      return run(
        {
          route: "generate-specification",
          method: "POST",
          body: { sessionId, opportunityId, format: "markdown" },
          identity,
          bearer: identity === "user",
          download: "markdown",
        },
        (response) => readDownload(response, "markdown"),
      );
    },

    downloadKiroArchive(sessionId, opportunityId, identity) {
      const invalid = requireUuids<Download>(sessionId, opportunityId);
      if (invalid !== null) {
        return Promise.resolve(invalid);
      }
      return run(
        {
          route: "export-kiro-spec",
          method: "POST",
          body: { sessionId, opportunityId },
          identity,
          bearer: identity === "user",
          download: "zip",
        },
        (response) => readDownload(response, "zip"),
      );
    },

    clearCredential() {
      return run(
        {
          route: "credential-clear",
          method: "POST",
          body: {},
          identity: "anonymous",
          bearer: false,
        },
        () => Promise.resolve({ ok: true, value: null }),
      );
    },
  };
}
