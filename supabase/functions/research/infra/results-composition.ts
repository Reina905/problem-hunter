import { parseAgentEnv, EVIDENCE_EXCERPT_CEILING } from "@problem-hunter/contracts";
import { z } from "zod";
import type { Clock } from "../application/ports/clock.ts";
import { makeGetResearchStatus } from "../application/use-cases/get-research-status.ts";
import {
  makeReadResults,
  type ReadResults,
  type ResultsReadSettings,
} from "../application/use-cases/read-results.ts";
import { subtleCredentialHasher } from "./subtle-credential-hasher.ts";
import { makeSupabaseAnonymousSessionRepository } from "./supabase-anonymous-session-repository.ts";
import { makeServiceRoleClient, type RpcClient } from "./supabase-client.ts";
import { makeSupabaseResearchSessionRepository } from "./supabase-research-session-repository.ts";
import { makeSupabaseResultsReader } from "./supabase-results-reader.ts";
import { systemClock } from "./system-clock.ts";

/** Overrides for tests and for roots that already own a client or a clock. */
export interface ResultsCompositionOptions {
  /** Replaces the service-role client built from SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. */
  readonly client?: RpcClient;
  readonly clock?: Clock;
}

export interface ResultsComposition {
  readonly readResults: ReadResults;
  readonly settings: ResultsReadSettings;
}

const SupabaseEnvSchema = z.object({
  SUPABASE_URL: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

/** Names only: neither the attempted values nor any secret ever appear in the message. */
function supabaseEnv(raw: Record<string, string | undefined>): z.infer<typeof SupabaseEnvSchema> {
  const result = SupabaseEnvSchema.safeParse(raw);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Invalid Supabase environment configuration for: ${names.join(", ")}`);
  }
  return result.data;
}

/** A client that is built on its first call and not before. */
function lazyClient(build: () => RpcClient): RpcClient {
  let client: RpcClient | null = null;
  return {
    rpc(name, args) {
      client ??= build();
      return client.rpc(name, args);
    },
  };
}

/**
 * Composition root of the eight read-only Results_Routes. Reads no environment itself:
 * `env` is the raw variable map, validated once here.
 *
 * Two lazy clients keep the privileged connection out of reach until needed. The one used
 * for authorization is built by the session lookup. The one used for results is built by
 * the first read, which `makeReadResults` issues only after the owner-scoped lookup of
 * Spec 02 succeeds (Requirement 22.12).
 */
export function makeResultsComposition(
  env: Record<string, string | undefined>,
  options: ResultsCompositionOptions = {},
): ResultsComposition {
  const agentEnv = parseAgentEnv(env);
  if (agentEnv.EVIDENCE_EXCERPT_MAX_CHARS > EVIDENCE_EXCERPT_CEILING) {
    throw new Error(
      `Invalid agent configuration: EVIDENCE_EXCERPT_MAX_CHARS must not exceed ${EVIDENCE_EXCERPT_CEILING}`,
    );
  }
  const supabase = options.client === undefined ? supabaseEnv(env) : null;
  const build = (): RpcClient =>
    options.client ??
    makeServiceRoleClient(
      (supabase as z.infer<typeof SupabaseEnvSchema>).SUPABASE_URL,
      (supabase as z.infer<typeof SupabaseEnvSchema>).SUPABASE_SERVICE_ROLE_KEY,
    );

  const authorizationClient = lazyClient(build);
  const readerClient = lazyClient(build);
  const clock = options.clock ?? systemClock;

  const settings: ResultsReadSettings = {
    painPointsMax: agentEnv.PAIN_POINTS_MAX,
    competitorsPerPainPointMax: agentEnv.COMPETITORS_PER_PAIN_POINT_MAX,
    opportunitiesPerPainPointMax: agentEnv.OPPORTUNITIES_PER_PAIN_POINT_MAX,
    evidenceExcerptMaxChars: agentEnv.EVIDENCE_EXCERPT_MAX_CHARS,
    resultsPageSizeMax: agentEnv.RESULTS_PAGE_SIZE_MAX,
  };

  const getResearchStatus = makeGetResearchStatus({
    repo: makeSupabaseResearchSessionRepository(authorizationClient),
    anonymousRepo: makeSupabaseAnonymousSessionRepository(authorizationClient),
    clock,
    hasher: subtleCredentialHasher,
  });

  return {
    settings,
    readResults: makeReadResults({
      getResearchStatus,
      reader: makeSupabaseResultsReader(readerClient),
      settings,
    }),
  };
}
