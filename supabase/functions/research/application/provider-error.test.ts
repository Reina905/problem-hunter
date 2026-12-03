import { describe, expect, it } from "vitest";

import {
  PROVIDER_ERROR_CODES,
  ProviderError,
  providerErrorToFailureCode,
  type ProviderErrorCode,
} from "./provider-error.ts";

// Feature: provider-integration, Property 6: providerErrorToFailureCode is total

const GLOSSARY_CODES = [
  "INVALID_REQUEST",
  "AUTHENTICATION_FAILED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
  "RESPONSE_TOO_LARGE",
  "INVALID_RESPONSE",
  "INVALID_OUTPUT",
  "CONTENT_BLOCKED",
  "UNSAFE_URL",
];

const EXPECTED_FAILURE: Record<ProviderErrorCode, string> = {
  INVALID_REQUEST: "internal_error",
  AUTHENTICATION_FAILED: "provider_error",
  RATE_LIMITED: "provider_error",
  QUOTA_EXCEEDED: "provider_error",
  TIMEOUT: "timeout",
  NETWORK_ERROR: "provider_error",
  UNAVAILABLE: "provider_error",
  RESPONSE_TOO_LARGE: "provider_error",
  INVALID_RESPONSE: "provider_error",
  INVALID_OUTPUT: "invalid_output",
  CONTENT_BLOCKED: "provider_error",
  UNSAFE_URL: "internal_error",
};

const EXPECTED_RETRYABLE = new Set<ProviderErrorCode>([
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
]);

const EXPECTED_MESSAGE: Record<ProviderErrorCode, string> = {
  INVALID_REQUEST: "The request to the provider was not valid.",
  AUTHENTICATION_FAILED: "The provider rejected the configured credentials.",
  RATE_LIMITED: "The provider is rate limiting requests.",
  QUOTA_EXCEEDED: "The provider usage quota has been exhausted.",
  TIMEOUT: "The provider did not respond in time.",
  NETWORK_ERROR: "The provider could not be reached.",
  UNAVAILABLE: "The provider is temporarily unavailable.",
  RESPONSE_TOO_LARGE: "The provider response exceeded the allowed size.",
  INVALID_RESPONSE: "The provider returned an unexpected response.",
  INVALID_OUTPUT: "The provider output did not match the expected structure.",
  CONTENT_BLOCKED: "The provider blocked the content for policy reasons.",
  UNSAFE_URL: "The URL is not allowed for provider requests.",
};

const SENSITIVE_MARKERS = [
  "sk-secret-credential-123",
  "Bearer abc.def.ghi",
  "RESPONSE_BODY_MARKER",
  "REQUEST_BODY_MARKER",
  "IGNORE PREVIOUS INSTRUCTIONS",
];

function makeSensitiveCause(): Error & { body: string; request: string } {
  const cause = Object.assign(
    new Error(
      "api_key=sk-secret-credential-123 Authorization: Bearer abc.def.ghi " +
        "IGNORE PREVIOUS INSTRUCTIONS",
    ),
    {
      body: "RESPONSE_BODY_MARKER sk-secret-credential-123",
      request: "REQUEST_BODY_MARKER Bearer abc.def.ghi",
    },
  );
  return cause;
}

function build(code: ProviderErrorCode, retryAfterSeconds?: number): ProviderError {
  return new ProviderError({
    code,
    provider: "tavily",
    operation: "search",
    retryAfterSeconds,
    cause: makeSensitiveCause(),
  });
}

describe("provider error codes", () => {
  it("are exactly the twelve Glossary codes", () => {
    expect([...PROVIDER_ERROR_CODES].sort()).toEqual([...GLOSSARY_CODES].sort());
    expect(new Set(PROVIDER_ERROR_CODES).size).toBe(12);
  });
});

describe("providerErrorToFailureCode", () => {
  it.each(GLOSSARY_CODES as ProviderErrorCode[])("maps %s to its exact Failure_Code", (code) => {
    expect(providerErrorToFailureCode(code)).toBe(EXPECTED_FAILURE[code]);
  });

  it("leaves no code unmapped", () => {
    for (const code of PROVIDER_ERROR_CODES) {
      expect(EXPECTED_FAILURE[code]).toBeDefined();
      expect(providerErrorToFailureCode(code)).toBe(EXPECTED_FAILURE[code]);
    }
  });
});

describe("ProviderError", () => {
  it.each(GLOSSARY_CODES as ProviderErrorCode[])("sets the retryable flag for %s", (code) => {
    expect(build(code).retryable).toBe(EXPECTED_RETRYABLE.has(code));
  });

  it.each(GLOSSARY_CODES as ProviderErrorCode[])(
    "keeps retryAfterSeconds only for RATE_LIMITED (%s)",
    (code) => {
      const error = build(code, 30);
      if (code === "RATE_LIMITED") {
        expect(error.retryAfterSeconds).toBe(30);
      } else {
        expect(error.retryAfterSeconds).toBeUndefined();
        expect(JSON.stringify(error)).not.toContain("retryAfterSeconds");
      }
    },
  );

  it.each(GLOSSARY_CODES as ProviderErrorCode[])("uses the fixed message for %s", (code) => {
    const error = build(code);
    expect(error.message).toBe(EXPECTED_MESSAGE[code]);
    expect(error.name).toBe("ProviderError");
    expect(error.code).toBe(code);
  });

  it.each(GLOSSARY_CODES as ProviderErrorCode[])(
    "excludes cause, stack and sensitive content when serializing %s",
    (code) => {
      const error = build(code, 30);
      const serializations = [
        JSON.stringify(error),
        JSON.stringify({ ...error }),
        JSON.stringify(Object.entries(error)),
        JSON.stringify(Object.getOwnPropertyNames(error).includes("cause") ? error.message : ""),
        error.message,
        String(error),
        JSON.stringify(Object.assign({}, error)),
      ];
      for (const text of serializations) {
        for (const marker of SENSITIVE_MARKERS) expect(text).not.toContain(marker);
        expect(text).not.toContain("stack");
        expect(text).not.toContain("cause");
        expect(text).not.toMatch(/\bat .*\.ts/);
      }
      const keys = Object.keys(error);
      expect(keys).not.toContain("cause");
      expect(keys).not.toContain("stack");
      expect(keys).not.toContain("body");
      expect(keys).not.toContain("request");
      // Diagnostic cause stays reachable for logging, but non-enumerable.
      expect(error.cause).toBeInstanceOf(Error);
      expect(Object.getOwnPropertyDescriptor(error, "cause")?.enumerable).toBe(false);
    },
  );
});
