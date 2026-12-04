import { parseApplicationEnv } from "@problem-hunter/contracts";
import { z } from "zod";
import {
  toApplicationSettings,
  type ApplicationSettings,
} from "../application/application-settings.ts";
import { makeExportOwnerResolver } from "../application/export-owner.ts";
import type { Clock } from "../application/ports/clock.ts";
import {
  makeExportOpportunity,
  type ExportOpportunity,
} from "../application/use-cases/export-opportunity.ts";
import { makeDeleteResearchSession } from "../application/use-cases/delete-research-session.ts";
import { makeGetResearchStatus } from "../application/use-cases/get-research-status.ts";
import { makeListResearchLibrary } from "../application/use-cases/list-research-library.ts";
import { makeSaveResearchSession } from "../application/use-cases/save-research-session.ts";
import { subtleCredentialHasher } from "./subtle-credential-hasher.ts";
import { makeSupabaseAnonymousSessionRepository } from "./supabase-anonymous-session-repository.ts";
import { makeServiceRoleClient, type RpcClient } from "./supabase-client.ts";
import { makeSupabaseExportLimiter } from "./supabase-export-limiter.ts";
import { makeSupabaseResearchLibraryReader } from "./supabase-research-library-reader.ts";
import { makeSupabaseResearchSessionRepository } from "./supabase-research-session-repository.ts";
import { makeSupabaseResultsReader } from "./supabase-results-reader.ts";
import { systemClock } from "./system-clock.ts";
/** Overrides for tests and for roots that already own a client or a clock. */
export interface ApplicationCompositionOptions {
  /** Replaces the service-role client built from SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. */
  readonly client?: RpcClient;
  readonly clock?: Clock;
}
export interface ApplicationComposition {
  readonly saveResearchSession: ReturnType<typeof makeSaveResearchSession>;
  readonly deleteResearchSession: ReturnType<typeof makeDeleteResearchSession>;
  readonly listResearchLibrary: ReturnType<typeof makeListResearchLibrary>;
  readonly exportOpportunity: ExportOpportunity;
  readonly settings: ApplicationSettings;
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
 * Composition root of the four Application_Routes. `env` is the raw variable map,
 * validated once here. No provider variable is required (Requirement 29.8).
 *
 * Two lazy clients: the authorization client serves the session and anonymous
 * lookups and is built by the first of them; the data client serves the results
 * reader, the export limiter, and the library reader, and is built by the first
 * call of any of them. The use cases issue those calls only after authorization
 * succeeds (Requirement 28.10).
 */
export function makeApplicationComposition(
  env: Record<string, string | undefined>,
  options: ApplicationCompositionOptions = {},
): ApplicationComposition {
  const settings = toApplicationSettings(parseApplicationEnv(env));
  const supabase = options.client === undefined ? supabaseEnv(env) : null;
  const build = (): RpcClient =>
    options.client ??
    makeServiceRoleClient(
      (supabase as z.infer<typeof SupabaseEnvSchema>).SUPABASE_URL,
      (supabase as z.infer<typeof SupabaseEnvSchema>).SUPABASE_SERVICE_ROLE_KEY,
    );
  const authorizationClient = lazyClient(build);
  const dataClient = lazyClient(build);
  const clock = options.clock ?? systemClock;
  const repo = makeSupabaseResearchSessionRepository(authorizationClient);
  const anonymousRepo = makeSupabaseAnonymousSessionRepository(authorizationClient);
  const hasher = subtleCredentialHasher;
  const getResearchStatus = makeGetResearchStatus({ repo, anonymousRepo, clock, hasher });
  return {
    settings,
    saveResearchSession: makeSaveResearchSession({ repo, anonymousRepo, hasher, clock }),
    deleteResearchSession: makeDeleteResearchSession({ repo }),
    listResearchLibrary: makeListResearchLibrary({
      reader: makeSupabaseResearchLibraryReader(dataClient),
      settings,
    }),
    exportOpportunity: makeExportOpportunity({
      getResearchStatus,
      resolveOwner: makeExportOwnerResolver({ anonymousRepo, hasher, clock }),
      reader: makeSupabaseResultsReader(dataClient),
      limiter: makeSupabaseExportLimiter(dataClient),
      clock,
      settings,
    }),
  };
}
