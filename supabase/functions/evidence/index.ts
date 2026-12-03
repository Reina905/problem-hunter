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
const ROUTE = "evidence";
const QUERY = z
  .object({
    sessionId: UuidParam,
    claimId: UuidParam.optional(),
    painPointId: UuidParam.optional(),
    opportunityId: UuidParam.optional(),
    // Digits only: limit is bounded by RESULTS_PAGE_SIZE_MAX inside the use case.
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,5}$/)
      .transform(Number)
      .optional(),
    cursor: z.string().min(1).max(100).optional(),
  })
  // At most one scope per request.
  .refine(
    (value) =>
      [value.claimId, value.painPointId, value.opportunityId].filter((id) => id !== undefined)
        .length <= 1,
  );
export type EvidenceOptions = ResultsRouteOptions;
export function makeEvidenceHandler(
  composition: Pick<ResultsComposition, "readResults">,
  options: EvidenceOptions,
): (req: Request) => Promise<Response> {
  return makeResultsRouteHandler(
    {
      route: ROUTE,
      query: QUERY,
      // Authorization happens inside the use case, before any read.
      read: (query, principal) =>
        composition.readResults.evidence(query.sessionId, principal, {
          claimId: query.claimId,
          painPointId: query.painPointId,
          opportunityId: query.opportunityId,
          limit: query.limit,
          cursor: query.cursor,
        }),
    },
    options,
  );
}
if (import.meta.main) {
  serveLazily(() => {
    const env = Deno.env.toObject();
    return makeEvidenceHandler(makeResultsComposition(env), {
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
