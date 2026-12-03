import { FAILURE_CODES } from "@problem-hunter/contracts";
import type { ProgressView } from "@problem-hunter/contracts";
import { z } from "zod";
import type { JobSummary } from "../application/ports/job-repository.ts";
import type {
  ProgressPublisher,
  ProgressState,
  ProgressStateReader,
} from "../application/ports/progress-reporter.ts";
import type { ResearchSessionRepository } from "../application/ports/research-session-repository.ts";
import type { ResearchStage, StageAgentType } from "../application/ports/stage-scheduler.ts";
import { JOB_STATES } from "../domain/job-lifecycle.ts";
import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const JobRowSchema = z.object({
  id: z.string(),
  research_session_id: z.string(),
  stage: z.string().refine((value) => (RESEARCH_STAGES as readonly string[]).includes(value)),
  state: z.enum(JOB_STATES),
  attempts: z.number().int(),
  max_attempts: z.number().int(),
  lease_owner: z.string().nullable(),
  lease_expires_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  failure_code: z.enum(FAILURE_CODES).nullable(),
  message_id: z.union([z.number(), z.string()]).nullable(),
});

const ProgressStateRowSchema = z.object({
  jobs: z.array(JobRowSchema),
  sources_found: z.number().int().nonnegative(),
  sources_reused_from_cache: z.number().int().nonnegative(),
});

export interface SupabaseProgressStateReaderDeps {
  readonly client: RpcClient;
  readonly sessions: ResearchSessionRepository;
  /** The agent that executes each stage, from the HandlerRegistry. */
  readonly agentByStage: Readonly<Partial<Record<string, StageAgentType>>>;
}

/** ProgressStateReader over `find_session_by_id` and `read_progress_state`. */
export function makeSupabaseProgressStateReader(
  deps: SupabaseProgressStateReaderDeps,
): ProgressStateReader {
  return {
    async read(sessionId: string): Promise<ProgressState | null> {
      const session = await deps.sessions.findById(sessionId);
      if (session === null) return null;
      const data = await callRpc(deps.client, "read_progress_state", { p_session_id: sessionId });
      // A session deleted between the two reads reads as absent.
      if (data === null || data === undefined) return null;
      const parsed = ProgressStateRowSchema.safeParse(data);
      if (!parsed.success) throw new DatabaseError("read_progress_state", null);
      const jobs: JobSummary[] = parsed.data.jobs.map((row) => ({
        id: row.id,
        researchSessionId: row.research_session_id,
        stage: row.stage as ResearchStage,
        state: row.state,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at === null ? null : new Date(row.lease_expires_at),
        finishedAt: row.finished_at === null ? null : new Date(row.finished_at),
        failureCode: row.failure_code,
        messageId: row.message_id === null ? null : String(row.message_id),
      }));
      return {
        session,
        jobs,
        sourcesFound: parsed.data.sources_found,
        sourcesReusedFromCache: parsed.data.sources_reused_from_cache,
        agentByStage: deps.agentByStage,
      };
    },
  };
}

/** ProgressPublisher over `publish_progress_event` (a no-op in the database for anonymous owners). */
export function makeSupabaseProgressPublisher(client: RpcClient): ProgressPublisher {
  return {
    async publish(sessionId: string, view: ProgressView): Promise<void> {
      await callRpc(client, "publish_progress_event", {
        p_session_id: sessionId,
        p_payload: view,
      });
    },
  };
}
