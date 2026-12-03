import { describe, expect, it } from "vitest";

import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";
import { classifyHttpFailure } from "./http-status-classifier.ts";

// Feature: provider-integration, Property 5: HTTP failure classification is total and matches the fixed table
// Fixed labeled list: no property-testing library is used.

interface Case {
  readonly label: string;
  readonly status: number;
  readonly retryAfter?: string;
  readonly code: ProviderErrorCode;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
}

const cases: readonly Case[] = [
  { label: "400", status: 400, code: "INVALID_REQUEST", retryable: false },
  { label: "401", status: 401, code: "AUTHENTICATION_FAILED", retryable: false },
  { label: "403", status: 403, code: "AUTHENTICATION_FAILED", retryable: false },
  { label: "404", status: 404, code: "INVALID_REQUEST", retryable: false },
  { label: "413", status: 413, code: "INVALID_REQUEST", retryable: false },
  { label: "422", status: 422, code: "INVALID_REQUEST", retryable: false },
  {
    label: "429 with valid Retry-After",
    status: 429,
    retryAfter: "30",
    code: "RATE_LIMITED",
    retryable: true,
    retryAfterSeconds: 30,
  },
  { label: "429 without Retry-After", status: 429, code: "RATE_LIMITED", retryable: true },
  {
    label: "429 with invalid Retry-After (text)",
    status: 429,
    retryAfter: "soon",
    code: "RATE_LIMITED",
    retryable: true,
  },
  {
    label: "429 with invalid Retry-After (negative)",
    status: 429,
    retryAfter: "-5",
    code: "RATE_LIMITED",
    retryable: true,
  },
  {
    label: "429 with invalid Retry-After (HTTP date)",
    status: 429,
    retryAfter: "Wed, 21 Oct 2026 07:28:00 GMT",
    code: "RATE_LIMITED",
    retryable: true,
  },
  { label: "432", status: 432, code: "QUOTA_EXCEEDED", retryable: false },
  { label: "433", status: 433, code: "QUOTA_EXCEEDED", retryable: false },
  { label: "500", status: 500, code: "UNAVAILABLE", retryable: true },
  { label: "503", status: 503, code: "UNAVAILABLE", retryable: true },
  { label: "unlisted 4xx 402", status: 402, code: "INVALID_REQUEST", retryable: false },
  { label: "unlisted 4xx 434", status: 434, code: "INVALID_REQUEST", retryable: false },
  { label: "unlisted 4xx 451", status: 451, code: "INVALID_REQUEST", retryable: false },
  { label: "unlisted 5xx 501", status: 501, code: "UNAVAILABLE", retryable: true },
];

describe("classifyHttpFailure", () => {
  it.each(cases)("$label", (testCase) => {
    const headers = new Headers();
    if (testCase.retryAfter !== undefined) headers.set("retry-after", testCase.retryAfter);

    const classified = classifyHttpFailure(testCase.status, headers);
    const error = new ProviderError({
      ...classified,
      provider: "tavily",
      operation: "search",
    });

    expect(error.code).toBe(testCase.code);
    expect(error.retryable).toBe(testCase.retryable);
    expect(error.retryAfterSeconds).toBe(testCase.retryAfterSeconds);
  });
});
