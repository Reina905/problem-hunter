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
import { makeResultsComposition } from "../research/infra/results-composition.ts";

const ROUTE = "market-analysis";
const QUERY = z.object({ sessionId: UuidParam, painPointId: UuidParam.optional() });

export function makeMarketAnalysisHandler(
  composition: ReturnType<typeof makeResultsComposition>,
  options: ResultsRouteOptions,
): (req: Request) => Promise<Response> {
  return makeResultsRouteHandler(
    {
      route: ROUTE,
      query: QUERY,
      read: (query, principal) =>
        composition.readResults.marketAnalysis(query.sessionId, principal, query.painPointId),
    },
    options,
  );
}

if (import.meta.main) {
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeMarketAnalysisHandler(makeResultsComposition(env), {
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
