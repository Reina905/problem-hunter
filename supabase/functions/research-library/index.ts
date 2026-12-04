import { z } from "zod";
import {
  defaultRouteLog,
  makeSupabaseAccessTokenVerifier,
  readAllowedOriginsFromEnv,
  readProjectKeysFromEnv,
} from "../_shared/route-http.ts";
import {
  makeResultsRouteHandler,
  type ResultsRouteOptions,
  serveLazily,
} from "../_shared/results-route.ts";
import { type ApplicationComposition, makeApplicationComposition } from "../research/mod.ts";

const ROUTE = "research-library";

/**
 * `limit` is required and `saved` may only be the value `true`. The upper bound of `limit`
 * (LIBRARY_PAGE_SIZE_MAX) and the cursor integrity are enforced by the use case, so a bad
 * value of either ends as VALIDATION_FAILED. The query is strict: an unknown or repeated
 * parameter is rejected by the shared parser (Requirement 24 criterion 1).
 */
const QUERY = z.object({
  limit: z
    .string()
    .regex(/^[0-9]{1,4}$/)
    .transform(Number),
  cursor: z.string().min(1).max(200).optional(),
  saved: z
    .literal("true")
    .transform(() => true as const)
    .optional(),
});

export function makeResearchLibraryHandler(
  composition: Pick<ApplicationComposition, "listResearchLibrary">,
  options: ResultsRouteOptions,
): (req: Request) => Promise<Response> {
  return makeResultsRouteHandler(
    {
      route: ROUTE,
      query: QUERY,
      // Only a user Principal is accepted; the use case refuses any other with 401 before it
      // reads, and selects rows by the verified user identifier alone.
      read: (query, principal) =>
        composition.listResearchLibrary(principal, {
          limit: query.limit,
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
          ...(query.saved === undefined ? {} : { saved: query.saved }),
        }),
    },
    options,
  );
}

if (import.meta.main) {
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeResearchLibraryHandler(makeApplicationComposition(env), {
      allowedOrigins: readAllowedOriginsFromEnv(),
      projectKeys: readProjectKeysFromEnv(env),
      verifyAccessToken: makeSupabaseAccessTokenVerifier({
        supabaseUrl: env.SUPABASE_URL ?? "",
        apiKey: env.SUPABASE_SERVICE_ROLE_KEY ?? "",
      }),
      log: defaultRouteLog,
      newRequestId: () => crypto.randomUUID(),
      now: () => Date.now(),
    });
  });
}
