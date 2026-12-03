import type { HttpClient } from "../infra/providers/http-client.ts";

/**
 * Test-only HttpClient. Scripted steps are consumed in FIFO order, one per
 * request. A request with no scripted step is recorded and then rejected with
 * UnscriptedRequestError so a missing script never passes silently.
 * Not exported through mod.ts.
 */

interface ScriptedStepBase {
  /** Milliseconds to wait before answering. Rejects with AbortError if the request signal aborts first. */
  readonly delayMs?: number;
}

export interface ScriptedResponse extends ScriptedStepBase {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Serialized with JSON.stringify and sent with a JSON content type unless a content-type header is given. */
  readonly json?: unknown;
  /** Sent verbatim. Takes precedence over `json`. */
  readonly rawBody?: string;
}

export interface ScriptedNetworkFailure extends ScriptedStepBase {
  readonly networkFailure: unknown;
}

export interface ScriptedRedirect extends ScriptedStepBase {
  readonly redirectTo: string;
  /** Defaults to 302. */
  readonly status?: 301 | 302 | 303 | 307 | 308;
}

export type ScriptedStep = ScriptedResponse | ScriptedNetworkFailure | ScriptedRedirect;

export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  /** Lowercased header names. Values are deliberately not stored here. */
  readonly headerNames: readonly string[];
  readonly body: string | undefined;
}

export class UnscriptedRequestError extends Error {
  constructor(method: string, url: string) {
    super(`Fake_HTTP_Client received an unscripted request: ${method} ${url}`);
    this.name = "UnscriptedRequestError";
  }
}

export interface FakeHttpClient {
  readonly client: HttpClient;
  /** Appends steps to the script. */
  script(...steps: ScriptedStep[]): void;
  readonly requests: readonly RecordedRequest[];
  /** Requests that arrived with no scripted step left. */
  readonly unscriptedRequests: readonly RecordedRequest[];
  /**
   * Header value of a recorded request. Only for asserting credential
   * placement; never feed the result into logs or error construction.
   */
  headerValueForAssertion(requestIndex: number, headerName: string): string | undefined;
  /** Number of scripted steps not yet consumed. */
  remainingSteps(): number;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function wait(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function buildResponse(step: ScriptedResponse | ScriptedRedirect): Response {
  if ("redirectTo" in step) {
    return new Response(null, {
      status: step.status ?? 302,
      headers: { location: step.redirectTo },
    });
  }
  const status = step.status ?? 200;
  const headers = new Headers(step.headers);
  let body: string | null = null;
  if (step.rawBody !== undefined) {
    body = step.rawBody;
  } else if (step.json !== undefined) {
    body = JSON.stringify(step.json);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  if (NULL_BODY_STATUSES.has(status)) body = null;
  return new Response(body, { status, headers });
}

function recordedBody(body: RequestInit["body"]): string | undefined {
  if (body === undefined || body === null) return undefined;
  return typeof body === "string" ? body : String(body);
}

export function createFakeHttpClient(initialSteps: readonly ScriptedStep[] = []): FakeHttpClient {
  const queue: ScriptedStep[] = [...initialSteps];
  const requests: RecordedRequest[] = [];
  const unscriptedRequests: RecordedRequest[] = [];
  const headerSnapshots: Headers[] = [];

  const client: HttpClient = async (url, init) => {
    const headers = new Headers(init?.headers);
    const record: RecordedRequest = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headerNames: [...headers.keys()],
      body: recordedBody(init?.body),
    };
    requests.push(record);
    headerSnapshots.push(headers);

    const step = queue.shift();
    if (step === undefined) {
      unscriptedRequests.push(record);
      throw new UnscriptedRequestError(record.method, url);
    }
    if (step.delayMs !== undefined && step.delayMs > 0) {
      await wait(step.delayMs, init?.signal);
    } else if (init?.signal?.aborted) {
      throw abortError();
    }
    if ("networkFailure" in step) throw step.networkFailure;
    return buildResponse(step);
  };

  return {
    client,
    script: (...steps) => {
      queue.push(...steps);
    },
    requests,
    unscriptedRequests,
    headerValueForAssertion: (requestIndex, headerName) =>
      headerSnapshots[requestIndex]?.get(headerName) ?? undefined,
    remainingSteps: () => queue.length,
  };
}
