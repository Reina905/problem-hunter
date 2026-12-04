import { z } from "zod";
import type {
  ExportLimiter,
  ExportUsageDecision,
  ExportUsageRequest,
} from "../application/ports/export-limiter.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";
const OPERATION = "record_export_usage";
const Count = z.number().int().min(0);
const DecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("allowed"),
    repeat: z.boolean(),
    count: Count,
    limit: z.number().int().min(1),
  }),
  z.strictObject({
    decision: z.literal("denied"),
    repeat: z.literal(false),
    count: Count,
    limit: z.number().int().min(1),
  }),
]);
/** Postgres integer bound; a larger limit could not be passed to the function. */
const INTEGER_MAX = 2_147_483_647;
/**
 * ExportLimiter over `record_export_usage`: one atomic check-and-record per owner.
 * The owner comes from the verified Principal; the function never sees a client identifier.
 */
export function makeSupabaseExportLimiter(client: RpcClient): ExportLimiter {
  return {
    async record(request: ExportUsageRequest): Promise<ExportUsageDecision> {
      const { owner } = request;
      if (!Number.isInteger(request.limit) || request.limit < 1) {
        throw new DatabaseError(OPERATION, null);
      }
      const data = await callRpc(client, OPERATION, {
        p_owner_kind: owner.kind,
        p_owner_id: owner.kind === "user" ? owner.userId : owner.anonymousSessionId,
        p_period_start: request.periodStart.toISOString(),
        p_session_id: request.sessionId,
        p_opportunity_id: request.opportunityId,
        p_export_kind: request.kind,
        p_limit: Math.min(request.limit, INTEGER_MAX),
      });
      // Issues are dropped on purpose: they could echo response contents.
      const parsed = DecisionSchema.safeParse(data);
      if (!parsed.success) throw new DatabaseError(OPERATION, null);
      const value = parsed.data;
      return value.decision === "allowed"
        ? { decision: "allowed", repeat: value.repeat, count: value.count, limit: value.limit }
        : { decision: "denied", count: value.count, limit: value.limit };
    },
  };
}
