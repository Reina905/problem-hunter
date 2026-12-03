import { z } from "zod";

// Matches a URL scheme: `scheme://`, or a dangerous scheme used without slashes.
const URL_SCHEME_PATTERN =
  /(?:^|[^a-z0-9])(?:[a-z][a-z0-9+.-]*:\/\/|(?:javascript|vbscript|mailto|blob):|(?:data|file|about):\S)/i;

export function containsUrlScheme(value: string): boolean {
  return URL_SCHEME_PATTERN.test(value);
}

const NO_URL_MESSAGE = "must not contain a URL";

/** Refinement for string fields of Output_Schemas. The message never echoes the value. */
export function noUrl<S extends z.ZodString>(schema: S) {
  return schema.refine((value) => !containsUrlScheme(value), { message: NO_URL_MESSAGE });
}

function findUrlPath(value: unknown, path: (string | number)[]): (string | number)[] | null {
  if (typeof value === "string") return containsUrlScheme(value) ? path : null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findUrlPath(value[index], [...path, index]);
      if (found) return found;
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const found = findUrlPath(child, [...path, key]);
      if (found) return found;
    }
  }
  return null;
}

/** Whole-output guard: any string anywhere that matches a URL scheme fails the schema (Requirement 10.2). */
export function noUrlDeep<T extends z.ZodType>(schema: T) {
  return schema.superRefine((value, ctx) => {
    const path = findUrlPath(value, []);
    if (path) ctx.addIssue({ code: "custom", message: NO_URL_MESSAGE, path });
  });
}
