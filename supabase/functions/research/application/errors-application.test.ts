import { describe, expect, it } from "vitest";

import { ApplicationError, SAFE_MESSAGES, errorMapper, type ErrorCode } from "./errors.ts";

const NEW_CODES: readonly ErrorCode[] = [
  "RESEARCH_NOT_COMPLETE",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "METHOD_NOT_ALLOWED",
  "ANONYMOUS_ACCESS_EXPIRED",
  "ALREADY_SAVED",
];

describe("application error codes", () => {
  it.each(NEW_CODES)("%s maps to its fixed safe message and leaks nothing", (code) => {
    const cause = new Error('Bearer sk-secret-123 body={"q":"private"} at /srv/x.ts:9');
    const mapped = errorMapper(new ApplicationError(code, cause));
    expect(mapped).toEqual({ code, message: SAFE_MESSAGES[code] });
    const text = JSON.stringify(mapped);
    for (const leak of ["sk-secret-123", "private", "/srv/x.ts", "Bearer"]) {
      expect(text).not.toContain(leak);
    }
  });

  it("uses distinct, non-empty messages for the new codes", () => {
    const messages = NEW_CODES.map((code) => SAFE_MESSAGES[code]);
    expect(messages.every((m) => m.length > 0)).toBe(true);
    expect(new Set(messages).size).toBe(NEW_CODES.length);
  });
});
