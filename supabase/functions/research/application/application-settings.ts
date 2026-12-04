import { LIBRARY_PAGE_ITEMS_MAX, type ApplicationEnv } from "@problem-hunter/contracts";

/** Decision DD27: the proxy forwards at most 2 MiB, so a larger export could never reach the browser. */
export const EXPORT_MAX_BYTES_CEILING = 1_900_000;

export interface ApplicationSettings {
  readonly exportLimitAnonymous: number;
  readonly exportLimitUser: number;
  readonly exportPeriodSeconds: number;
  readonly exportMaxBytes: number;
  readonly libraryPageSizeMax: number;
}

/** Maps validated `ApplicationEnv` to settings. Throws an error naming the variable, never its value. */
export function toApplicationSettings(env: ApplicationEnv): ApplicationSettings {
  if (env.EXPORT_MAX_BYTES > EXPORT_MAX_BYTES_CEILING) {
    throw new Error(`EXPORT_MAX_BYTES must not exceed ${EXPORT_MAX_BYTES_CEILING}`);
  }
  if (env.LIBRARY_PAGE_SIZE_MAX > LIBRARY_PAGE_ITEMS_MAX) {
    throw new Error(`LIBRARY_PAGE_SIZE_MAX must not exceed ${LIBRARY_PAGE_ITEMS_MAX}`);
  }
  return {
    exportLimitAnonymous: env.EXPORT_LIMIT_ANONYMOUS_PER_PERIOD,
    exportLimitUser: env.EXPORT_LIMIT_USER_PER_PERIOD,
    exportPeriodSeconds: env.EXPORT_LIMIT_PERIOD_SECONDS,
    exportMaxBytes: env.EXPORT_MAX_BYTES,
    libraryPageSizeMax: env.LIBRARY_PAGE_SIZE_MAX,
  };
}
