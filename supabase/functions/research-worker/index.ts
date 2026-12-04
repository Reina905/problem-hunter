import { STAGE_MESSAGE_SCHEMA_VERSION, StageMessageSchema } from "@problem-hunter/contracts";
import {
  isInternalSecretValid,
  makePipelineComposition,
  type PipelineComposition,
  type Principal,
  type RunStageJobResult,
} from "../research/mod.ts";

/** Counts only (Requirement 7.9): no session identifier, message body, or error text. */
export interface WorkerSummary {
  readonly read: number;
  readonly executed: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
}

/** Identifiers and kinds only; never a message body, a secret, or error text. */
export interface WorkerLogEntry {
  readonly event:
    | "message_archived_invalid"
    | "message_archive_failed"
    | "recovery_sweep_failed"
    | "message_failed";
  readonly messageId?: string;
  readonly reason?: "schema" | "schema_version" | "job_not_found" | "terminal_job";
}

/** The slice of the pipeline composition the worker uses. */
export type WorkerComposition = Pick<
  PipelineComposition,
  "settings" | "jobs" | "queue" | "runStageJob" | "runRecoverySweep"
> & { readonly useCases: Pick<PipelineComposition["useCases"], "failResearchSession"> };

export interface WorkerHandlerOptions {
  /** One distinct token per claim. Defaults to a random UUID. */
  readonly newLeaseOwner?: () => string;
  readonly log?: (entry: WorkerLogEntry) => void;
  readonly now?: () => Date;
}

/** The worker acts as the system; the Principal is never built from request data (21.5). */
const SYSTEM_PRINCIPAL: Principal = { kind: "system" };

const RESPONSE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

// No CORS header is ever sent: browsers are not callers of this route (21.7).
function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...RESPONSE_HEADERS, ...extra },
  });
}

function defaultLog(entry: WorkerLogEntry): void {
  console.error(JSON.stringify(entry));
}

type Outcome = keyof WorkerSummary;

function outcomeOf(result: RunStageJobResult): Outcome {
  switch (result) {
    case "executed":
      return "executed";
    case "failed":
      return "failed";
    case "retried":
    case "continued":
      return "retried";
    case "skipped":
      return "skipped";
  }
}

/** Runs `tasks` with at most `limit` in flight. */
async function runBounded<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await run(item as T);
    }
  });
  await Promise.all(lanes);
}

/**
 * Builds the research-worker request handler from an already-composed pipeline.
 * Tests pass a composition built from in-memory doubles.
 */
export function makeResearchWorkerHandler(
  composition: WorkerComposition,
  options: WorkerHandlerOptions = {},
): (req: Request) => Promise<Response> {
  const { settings, jobs, queue } = composition;
  const log = options.log ?? defaultLog;
  const newLeaseOwner = options.newLeaseOwner ?? (() => crypto.randomUUID());
  const now = options.now ?? (() => new Date());

  async function archive(messageId: string): Promise<void> {
    try {
      await queue.archiveMessage(messageId);
    } catch {
      // The next delivery is handled as a duplicate (7.8).
      log({ event: "message_archive_failed", messageId });
    }
  }

  async function archiveInvalid(
    messageId: string,
    reason: NonNullable<WorkerLogEntry["reason"]>,
  ): Promise<void> {
    log({ event: "message_archived_invalid", messageId, reason });
    await archive(messageId);
  }

  async function processMessage(
    message: { readonly messageId: string; readonly raw: unknown },
    abortSignal: AbortSignal,
  ): Promise<Outcome> {
    const parsed = StageMessageSchema.safeParse(message.raw);
    if (!parsed.success) {
      await archiveInvalid(message.messageId, "schema");
      return "skipped";
    }
    if (parsed.data.schemaVersion !== STAGE_MESSAGE_SCHEMA_VERSION) {
      await archiveInvalid(message.messageId, "schema_version");
      return "skipped";
    }
    const { sessionId, stage } = parsed.data;
    const leaseOwner = newLeaseOwner();
    const claim = await jobs.claimJob({
      sessionId,
      stage,
      leaseOwner,
      leaseSeconds: settings.job.leaseSeconds,
      maxAttempts: settings.job.maxAttempts,
      now: now(),
    });

    if (!claim.applied) {
      switch (claim.reason) {
        case "LEASE_HELD":
          // Visibility timeout governs redelivery (7.3).
          return "skipped";
        case "NOT_FOUND":
          await archiveInvalid(message.messageId, "job_not_found");
          return "skipped";
        case "TERMINAL":
          await archive(message.messageId);
          return "skipped";
        case "ATTEMPTS_EXHAUSTED": {
          if (claim.jobId !== null) {
            const written = await jobs.failJob({
              jobId: claim.jobId,
              leaseOwner: null,
              failureCode: "timeout",
              errorCode: "STAGE_TIMEOUT",
              now: now(),
            });
            if (written.applied) {
              await composition.useCases.failResearchSession(
                sessionId,
                "timeout",
                SYSTEM_PRINCIPAL,
              );
            }
          }
          await archive(message.messageId);
          return "failed";
        }
      }
    }

    const result = await composition.runStageJob({
      jobId: claim.job.id,
      sessionId,
      stage,
      messageId: message.messageId,
      leaseOwner,
      attempt: claim.job.attempts,
      abortSignal,
    });
    // Archive only after the job outcome is persisted (7.8). A failed job is terminal too.
    if (result === "executed" || result === "failed") await archive(message.messageId);
    return outcomeOf(result);
  }

  return async function handleWorkerRequest(req: Request): Promise<Response> {
    try {
      if (req.method !== "POST") {
        return json({ code: "METHOD_NOT_ALLOWED", message: "Only POST is supported." }, 405, {
          Allow: "POST",
        });
      }
      // Authorization precedes the body and every queue or table read (21.1).
      if (
        !isInternalSecretValid(req.headers.get("x-worker-secret"), settings.secrets.workerSecret)
      ) {
        return json({ code: "FORBIDDEN", message: "Forbidden." }, 403);
      }

      try {
        await composition.runRecoverySweep();
      } catch {
        // A failed sweep must not stop message processing; the next invocation retries it.
        log({ event: "recovery_sweep_failed" });
      }

      const messages = (
        await queue.readMessages(settings.job.workerBatchSize, settings.job.leaseSeconds)
      ).slice(0, settings.job.workerBatchSize);

      const counts: Record<Outcome, number> = {
        read: messages.length,
        executed: 0,
        retried: 0,
        failed: 0,
        skipped: 0,
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), settings.job.workerBudgetMs);
      try {
        await runBounded(messages, settings.job.workerBatchSize, async (message) => {
          try {
            counts[await processMessage(message, controller.signal)] += 1;
          } catch {
            // One message cannot block the others; its lease expiry lets recovery act.
            log({ event: "message_failed", messageId: message.messageId });
            counts.failed += 1;
          }
        });
      } finally {
        clearTimeout(timer);
      }
      const summary: WorkerSummary = counts;
      return json(summary, 200);
    } catch {
      return json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500);
    }
  };
}

/** Minimal ambient `Deno` so the Node-based typecheck (imported by security.test.ts) compiles; Deno provides the real one. */
declare const Deno: {
  serve(handler: (req: Request) => Promise<Response>): unknown;
  env: { toObject(): Record<string, string> };
};
if (import.meta.main) {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  Deno.serve((req) => {
    try {
      handler ??= makeResearchWorkerHandler(
        makePipelineComposition(Deno.env.toObject(), (url, init) => fetch(url, init), {
          withAgentHandlers: true,
        }),
      );
    } catch {
      // Misconfiguration is reported without detail; names are logged by the composition root.
      return Promise.resolve(
        json({ code: "INTERNAL_ERROR", message: "An internal error occurred." }, 500),
      );
    }
    return handler(req);
  });
}
