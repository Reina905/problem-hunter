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
const ROUTE = "opportunity-detail";
const QUERY = z.object({ sessionId: UuidParam, opportunityId: UuidParam });
export type OpportunityDetailOptions = ResultsRouteOptions;
export function makeOpportunityDetailHandler(
  composition: Pick<ResultsComposition, "readResults">,
  options: OpportunityDetailOptions,
): (req: Request) => Promise<Response> {
  return makeResultsRouteHandler(
    {
      route: ROUTE,
      query: QUERY,
      // Authorization happens inside the use case, before any read.
      read: (query, principal) =>
        composition.readResults.opportunityDetail(query.sessionId, principal, query.opportunityId),
    },
    options,
  );
}
if (import.meta.main) {
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeOpportunityDetailHandler(makeResultsComposition(env), {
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
