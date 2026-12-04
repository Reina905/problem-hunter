import { describe, expect, it } from "vitest";
import {
  CLIENT_ERROR_KINDS,
  CLIENT_ERROR_MESSAGES,
  parseRetryAfter,
  toClientError,
  type ClientErrorKind,
} from "./client-error.ts";

describe("toClientError status and code mapping", () => {
  const cases: ReadonlyArray<[number, string | null, ClientErrorKind]> = [
    [400, "VALIDATION_FAILED", "validation"],
    [401, "AUTHENTICATION_REQUIRED", "authentication"],
    [404, "NOT_FOUND", "not_found"],
    [409, "RESEARCH_NOT_COMPLETE", "not_complete"],
    [409, "SOMETHING_ELSE", "server"],
    [409, null, "server"],
    [413, null, "payload_too_large"],
    [429, "LIMIT_EXCEEDED", "limit_exceeded"],
    [504, null, "network"],
    [403, null, "server"],
    [405, null, "server"],
    [415, null, "server"],
    [500, "INTERNAL_ERROR", "server"],
    [502, null, "server"],
    [503, null, "server"],
  ];

  it.each(cases)("maps %i with code %s to %s", (status, code, kind) => {
    const error = toClientError(status, code, null, "research-status");
    expect(error.kind).toBe(kind);
    expect(error.message).toBe(CLIENT_ERROR_MESSAGES[kind]);
  });

  it("has a fixed message for every kind and never echoes server text", () => {
    for (const kind of CLIENT_ERROR_KINDS) {
      expect(CLIENT_ERROR_MESSAGES[kind].length).toBeGreaterThan(0);
    }
    const error = toClientError(400, "server says: <script>", null, "research-status");
    expect(error.message).not.toContain("script");
  });
});

describe("flags", () => {
  it("sets alreadySaved only for 409 ALREADY_SAVED from research-save", () => {
    expect(toClientError(409, "ALREADY_SAVED", null, "research-save").alreadySaved).toBe(true);
    expect(
      toClientError(409, "ALREADY_SAVED", null, "research-delete").alreadySaved,
    ).toBeUndefined();
    expect(toClientError(409, "OTHER", null, "research-save").alreadySaved).toBeUndefined();
  });
  it("sets anonymousAccessExpired only for 401 ANONYMOUS_ACCESS_EXPIRED", () => {
    expect(
      toClientError(401, "ANONYMOUS_ACCESS_EXPIRED", null, "research-save").anonymousAccessExpired,
    ).toBe(true);
    expect(
      toClientError(401, "AUTHENTICATION_REQUIRED", null, "research-save").anonymousAccessExpired,
    ).toBeUndefined();
    expect(
      toClientError(404, "ANONYMOUS_ACCESS_EXPIRED", null, "research-save").anonymousAccessExpired,
    ).toBeUndefined();
  });

  it("sets activeResearchLimit only for 429 from research-create", () => {
    expect(toClientError(429, "LIMIT_EXCEEDED", null, "research-create").activeResearchLimit).toBe(
      true,
    );
    expect(
      toClientError(429, "LIMIT_EXCEEDED", null, "export-kiro-spec").activeResearchLimit,
    ).toBeUndefined();
    expect(
      toClientError(400, "VALIDATION_FAILED", null, "research-create").activeResearchLimit,
    ).toBeUndefined();
  });
});

describe("Retry-After", () => {
  const accepted: ReadonlyArray<[string, number]> = [
    ["1", 1],
    ["30", 30],
    ["604800", 604800],
  ];
  const rejected = [
    null,
    "",
    "0",
    "-5",
    "604801",
    "999999",
    "1000000",
    "1.5",
    "+5",
    " 5",
    "5 ",
    "05",
    "1e3",
    "abc",
    "Wed, 21 Oct 2026 07:28:00 GMT",
  ];

  it.each(accepted)("accepts %s", (value, seconds) => {
    expect(parseRetryAfter(value)).toBe(seconds);
    expect(toClientError(429, "LIMIT_EXCEEDED", value, "research-status").retryAfterSeconds).toBe(
      seconds,
    );
    expect(toClientError(503, null, value, "research-status").retryAfterSeconds).toBe(seconds);
  });

  it.each(rejected)("rejects %j", (value) => {
    expect(parseRetryAfter(value)).toBeUndefined();
    expect(
      toClientError(429, "LIMIT_EXCEEDED", value, "research-status").retryAfterSeconds,
    ).toBeUndefined();
  });

  it("ignores Retry-After on statuses other than 429 and 503", () => {
    for (const status of [400, 401, 404, 409, 413, 500, 502, 504]) {
      expect(
        toClientError(status, null, "10", "research-status").retryAfterSeconds,
      ).toBeUndefined();
    }
  });
});
