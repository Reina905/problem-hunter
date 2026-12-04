import { LIBRARY_PAGE_ITEMS_MAX, type ApplicationEnv } from "@problem-hunter/contracts";
import { describe, expect, it } from "vitest";

import { EXPORT_MAX_BYTES_CEILING, toApplicationSettings } from "./application-settings.ts";

const env: ApplicationEnv = {
  EXPORT_LIMIT_ANONYMOUS_PER_PERIOD: 10,
  EXPORT_LIMIT_USER_PER_PERIOD: 50,
  EXPORT_LIMIT_PERIOD_SECONDS: 86400,
  EXPORT_MAX_BYTES: 262144,
  LIBRARY_PAGE_SIZE_MAX: 50,
} as ApplicationEnv;

// Validates: Requirements 27.5, 29.8
describe("toApplicationSettings", () => {
  it("maps each variable to its setting", () => {
    expect(toApplicationSettings(env)).toEqual({
      exportLimitAnonymous: 10,
      exportLimitUser: 50,
      exportPeriodSeconds: 86400,
      exportMaxBytes: 262144,
      libraryPageSizeMax: 50,
    });
  });

  it("accepts both bounds exactly", () => {
    expect(
      toApplicationSettings({
        ...env,
        EXPORT_MAX_BYTES: EXPORT_MAX_BYTES_CEILING,
        LIBRARY_PAGE_SIZE_MAX: LIBRARY_PAGE_ITEMS_MAX,
      }).exportMaxBytes,
    ).toBe(1_900_000);
  });

  it("rejects EXPORT_MAX_BYTES above 1 900 000, naming the variable", () => {
    expect(() => toApplicationSettings({ ...env, EXPORT_MAX_BYTES: 1_900_001 })).toThrow(
      /EXPORT_MAX_BYTES/,
    );
  });

  it("rejects LIBRARY_PAGE_SIZE_MAX above 50, naming the variable", () => {
    expect(() => toApplicationSettings({ ...env, LIBRARY_PAGE_SIZE_MAX: 51 })).toThrow(
      /LIBRARY_PAGE_SIZE_MAX/,
    );
  });
});
