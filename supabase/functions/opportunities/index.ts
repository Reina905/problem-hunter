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
  UuidParam,
} from "../_shared/results-route.ts";
import { makeResultsComposition, type ResultsComposition } from "../research/mod.ts";
const ROUTE = "opportunities";
const QUERY = z.object({ sessionId: UuidParam, painPointId: UuidParam.optional() });
export type OpportunitiesOptions = ResultsRouteOptions;
export function makeOpportunitiesHandler(
  composition: Pick<ResultsComposition, "readResults">,
  options: OpportunitiesOptions,
): (req: Request) => Promise<Response> {
  return makeResultsRouteHandler(
    {
      route: ROUTE,
      query: QUERY,
      // Authorization happens inside the use case, before any read.
      read: (query, principal) =>
        composition.readResults.opportunities(query.sessionId, principal, query.painPointId),
    },
    options,
  );
}
if (import.meta.main) {
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeOpportunitiesHandler(makeResultsComposition(env), {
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
