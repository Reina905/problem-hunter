import { ApiErrorSchema } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { ApplicationError, ERROR_CODES, SAFE_MESSAGES, errorMapper } from "./errors.ts";

describe("errorMapper", () => {
  it.each(ERROR_CODES)("maps %s to the fixed safe message", (code) => {
    const secret = new Error("db password=hunter2 at /srv/app.ts:1");
    const mapped = errorMapper(new ApplicationError(code, secret));
    expect(ApiErrorSchema.safeParse(mapped).success).toBe(true);
    expect(mapped).toEqual({ code, message: SAFE_MESSAGES[code] });
    expect(JSON.stringify(mapped)).not.toContain("hunter2");
  });

  it.each([new Error("leak /etc/passwd"), "boom", null, undefined, 42, {}, { code: "FORBIDDEN" }])(
    "maps non-ApplicationError %o to INTERNAL_ERROR",
    (thrown) => {
      expect(errorMapper(thrown)).toEqual({
        code: "INTERNAL_ERROR",
        message: SAFE_MESSAGES.INTERNAL_ERROR,
      });
    },
  );

  it.each(ERROR_CODES)("%s result has exactly code and message keys", (code) => {
    const mapped = errorMapper(new ApplicationError(code));
    expect(Object.keys(mapped).sort()).toEqual(["code", "message"]);
    expect(mapped.code).toBe(code);
    expect(mapped.message).toBe(SAFE_MESSAGES[code]);
  });

  const sensitiveText = "SECRET-INPUT-TEXT token=abc123 at /srv/app/handler.ts:42:7";
  const errorWithSensitiveCause = new ApplicationError(
    "FORBIDDEN",
    Object.assign(new Error(sensitiveText), { detail: sensitiveText }),
  );
  const sensitiveInputs: ReadonlyArray<readonly [string, unknown]> = [
    ["plain Error", new Error(sensitiveText)],
    ["string", sensitiveText],
    ["null", null],
    ["undefined", undefined],
    ["object", { message: sensitiveText, stack: sensitiveText, cause: sensitiveText }],
    ["ApplicationError with sensitive cause", errorWithSensitiveCause],
  ];

  it.each(sensitiveInputs)("%s maps without stack, cause, or input text", (_label, thrown) => {
    const mapped = errorMapper(thrown);
    expect(ApiErrorSchema.safeParse(mapped).success).toBe(true);
    expect(mapped).not.toHaveProperty("stack");
    expect(mapped).not.toHaveProperty("cause");
    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain("SECRET-INPUT-TEXT");
    expect(serialized).not.toContain("abc123");
    expect(serialized).not.toContain("handler.ts");
    expect(serialized).not.toMatch(/\bat\s+\S+:\d+/);
  });

  it("keeps the cause out of serialization but available internally", () => {
    const cause = new Error("internal detail");
    const error = new ApplicationError("NOT_FOUND", cause);
    expect(error.cause).toBe(cause);
    expect(JSON.stringify(error)).not.toContain("internal detail");
  });
});
