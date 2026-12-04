import type { ProxyRouteName } from "../app/api/ph/_proxy/allow-list.ts";

export const CLIENT_ERROR_KINDS = [
  "validation",
  "authentication",
  "not_found",
  "limit_exceeded",
  "not_complete",
  "payload_too_large",
  "network",
  "timeout",
  "unexpected_response",
  "server",
] as const;
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

/** Name of an allow-listed Credential_Proxy route, for example `research-create`. */
export type ProxyRoute = ProxyRouteName;

export interface ClientError {
  readonly kind: ClientErrorKind;
  /** From CLIENT_ERROR_MESSAGES, never server text. */
  readonly message: string;
  /** Set only for 401 with the code ANONYMOUS_ACCESS_EXPIRED. */
  readonly anonymousAccessExpired?: true;
  /** Set only for 409 with the code ALREADY_SAVED from research-save. */
  readonly alreadySaved?: true;
  /** Set for a 429 from research-create. */
  readonly activeResearchLimit?: true;
  /** 1..604800, from a valid Retry-After on a 429 or 503 only. */
  readonly retryAfterSeconds?: number;
}

export const CLIENT_ERROR_MESSAGES: Readonly<Record<ClientErrorKind, string>> = {
  validation: "That request was not valid. Check what you entered and try again.",
  authentication: "You need to sign in, or your access has ended.",
  not_found: "We could not find that.",
  limit_exceeded: "A usage limit has been reached. Try again later.",
  not_complete: "This research is not finished yet.",
  payload_too_large: "That request was too large.",
  network: "We could not reach the service. Check your connection and try again.",
  timeout: "The request took too long. Try again.",
  unexpected_response: "The service returned something we could not read.",
  server: "Something went wrong on our side. Try again later.",
};

export const RETRY_AFTER_MAX_SECONDS = 604800;
const RETRY_AFTER_PATTERN = /^[1-9][0-9]{0,5}$/;

/** Accepts only a positive integer of seconds of at most 604800 (Requirement 10.6). */
export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !RETRY_AFTER_PATTERN.test(value)) {
    return undefined;
  }
  const seconds = Number(value);
  return seconds <= RETRY_AFTER_MAX_SECONDS ? seconds : undefined;
}

function kindForStatus(status: number, code: string | null): ClientErrorKind {
  switch (status) {
    case 400:
      return "validation";
    case 401:
      return "authentication";
    case 404:
      return "not_found";
    case 409:
      return code === "RESEARCH_NOT_COMPLETE" ? "not_complete" : "server";
    case 413:
      return "payload_too_large";
    case 429:
      return "limit_exceeded";
    case 504:
      return "network";
    default:
      return "server";
  }
}

/** Pure mapping of a failed proxy response to a Client_Error (Requirement 10.3). */
export function toClientError(
  status: number,
  code: string | null,
  retryAfter: string | null,
  route: ProxyRoute,
): ClientError {
  const kind = kindForStatus(status, code);
  const retryAfterSeconds =
    status === 429 || status === 503 ? parseRetryAfter(retryAfter) : undefined;
  return {
    kind,
    message: CLIENT_ERROR_MESSAGES[kind],
    ...(status === 401 && code === "ANONYMOUS_ACCESS_EXPIRED"
      ? { anonymousAccessExpired: true as const }
      : {}),
    ...(status === 409 && code === "ALREADY_SAVED" && route === "research-save"
      ? { alreadySaved: true as const }
      : {}),
    ...(status === 429 && route === "research-create"
      ? { activeResearchLimit: true as const }
      : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

/** Client_Error for a transport failure, with no request outcome. */
export function networkClientError(): ClientError {
  return { kind: "network", message: CLIENT_ERROR_MESSAGES.network };
}

/** Client_Error for an abort by the Api_Client timeout. */
export function timeoutClientError(): ClientError {
  return { kind: "timeout", message: CLIENT_ERROR_MESSAGES.timeout };
}

/** Client_Error for a 2xx body that failed schema validation. */
export function unexpectedResponseClientError(): ClientError {
  return { kind: "unexpected_response", message: CLIENT_ERROR_MESSAGES.unexpected_response };
}

/** Client_Error for a missing or invalid public configuration; no request is sent (Requirement 29.3). */
export function configurationClientError(): ClientError {
  return { kind: "server", message: CLIENT_ERROR_MESSAGES.server };
}
