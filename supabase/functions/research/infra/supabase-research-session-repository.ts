import { SessionStatusSchema } from "@problem-hunter/contracts";
import type { SessionStatus } from "@problem-hunter/contracts";
import { z } from "zod";
import type {
  ConditionalResult,
  DeleteSessionOutcome,
  ResearchSessionRepository,
} from "../application/ports/research-session-repository.ts";
import { FAILURE_CODES, type FailureRecord } from "../domain/failure.ts";
import type { Owner } from "../domain/owner.ts";
import {
  assertFailureInvariant,
  restoreResearchSession,
  type ResearchSession,
} from "../domain/research-session.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const FailedAtStatusSchema = SessionStatusSchema;

const SessionRowSchema = z.object({
  id: z.string(),
  user_id: z.string().nullable(),
  anonymous_session_id: z.string().nullable(),
  audience: z.string(),
  region: z.string(),
  industry: z.string().nullable(),
  languages: z.array(z.string()),
  status: SessionStatusSchema,
  failure_code: z.enum(FAILURE_CODES).nullable(),
  failed_at_status: FailedAtStatusSchema.nullable(),
  is_saved: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

const ConditionalPayloadSchema = z.object({
  applied: z.boolean(),
  session: SessionRowSchema.nullable(),
});

const DeleteOutcomeSchema = z.enum(["deleted", "not_found", "active"]);
function ownerArgs(owner: Owner): { kind: string; id: string } {
  return owner.kind === "user"
    ? { kind: "user", id: owner.userId }
    : { kind: "anonymous", id: owner.anonymousSessionId };
}

function parseRow(operation: string, value: unknown): ResearchSession {
  const parsed = SessionRowSchema.safeParse(value);
  // Issues are dropped on purpose: they could echo row contents.
  if (!parsed.success) throw new DatabaseError(operation, null);
  const row = parsed.data;
  let owner: Owner;
  if (row.user_id !== null && row.anonymous_session_id === null) {
    owner = { kind: "user", userId: row.user_id };
  } else if (row.anonymous_session_id !== null && row.user_id === null) {
    owner = { kind: "anonymous", anonymousSessionId: row.anonymous_session_id };
  } else {
    throw new DatabaseError(operation, null);
  }
  const failure: FailureRecord | null =
    row.failure_code !== null && row.failed_at_status !== null
      ? { code: row.failure_code, failedAtStatus: row.failed_at_status }
      : null;
  try {
    return restoreResearchSession({
      id: row.id,
      owner,
      configuration: {
        audience: row.audience,
        region: row.region,
        ...(row.industry === null ? {} : { industry: row.industry }),
        languages: row.languages,
      },
      scope: "standard",
      status: row.status,
      failure,
      isSaved: row.is_saved,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    });
  } catch {
    throw new DatabaseError(operation, null);
  }
}

function parseNullableRow(operation: string, value: unknown): ResearchSession | null {
  return value === null || value === undefined ? null : parseRow(operation, value);
}

function parseConditional(operation: string, value: unknown): ConditionalResult {
  const parsed = ConditionalPayloadSchema.safeParse(value);
  if (!parsed.success) throw new DatabaseError(operation, null);
  const session = parseNullableRow(operation, parsed.data.session);
  if (parsed.data.applied) {
    if (session === null) throw new DatabaseError(operation, null);
    return { applied: true, session };
  }
  return { applied: false, session };
}

/** ResearchSessionRepository over database functions called through `rpc` (parameterized only). */
export class SupabaseResearchSessionRepository implements ResearchSessionRepository {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async insertIfUnderActiveCap(
    session: ResearchSession,
    maxActiveForOwner: number,
  ): Promise<
    { readonly applied: true } | { readonly applied: false; readonly reason: "LIMIT_EXCEEDED" }
  > {
    assertFailureInvariant(session.status, session.failure);
    const owner = ownerArgs(session.owner);
    const data = await callRpc(this.#client, "insert_session_if_under_cap", {
      p_id: session.id,
      p_owner_kind: owner.kind,
      p_owner_id: owner.id,
      p_audience: session.configuration.audience,
      p_region: session.configuration.region,
      p_industry: session.configuration.industry ?? null,
      p_languages: session.configuration.languages,
      p_created_at: session.createdAt.toISOString(),
      // Postgres integer; clamp so "no cap" sentinels such as MAX_SAFE_INTEGER fit.
      p_max_active: Math.min(maxActiveForOwner, 2_147_483_647),
    });
    if (typeof data !== "boolean") throw new DatabaseError("insert_session_if_under_cap", null);
    return data ? { applied: true } : { applied: false, reason: "LIMIT_EXCEEDED" };
  }

  async findById(id: string): Promise<ResearchSession | null> {
    const data = await callRpc(this.#client, "find_session_by_id", { p_id: id });
    return parseNullableRow("find_session_by_id", data);
  }

  async countActiveForOwner(owner: Owner): Promise<number> {
    const args = ownerArgs(owner);
    const data = await callRpc(this.#client, "count_active_sessions_for_owner", {
      p_owner_kind: args.kind,
      p_owner_id: args.id,
    });
    if (typeof data !== "number") throw new DatabaseError("count_active_sessions_for_owner", null);
    return data;
  }

  async conditionalUpdateStatus(
    id: string,
    expectedStatus: SessionStatus,
    next: { readonly status: SessionStatus; readonly failure: FailureRecord | null },
    now: Date,
  ): Promise<ConditionalResult> {
    assertFailureInvariant(next.status, next.failure);
    const data = await callRpc(this.#client, "conditional_update_session_status", {
      p_id: id,
      p_expected_status: expectedStatus,
      p_next_status: next.status,
      p_failure_code: next.failure?.code ?? null,
      p_failed_at_status: next.failure?.failedAtStatus ?? null,
      p_now: now.toISOString(),
    });
    return parseConditional("conditional_update_session_status", data);
  }

  async conditionalChangeOwner(
    id: string,
    expectedOwner: Owner,
    nextOwner: Owner,
    now: Date,
  ): Promise<ConditionalResult> {
    const expected = ownerArgs(expectedOwner);
    const next = ownerArgs(nextOwner);
    const data = await callRpc(this.#client, "conditional_change_session_owner", {
      p_id: id,
      p_expected_kind: expected.kind,
      p_expected_id: expected.id,
      p_next_kind: next.kind,
      p_next_id: next.id,
      p_now: now.toISOString(),
    });
    return parseConditional("conditional_change_session_owner", data);
  }

  async setSaved(id: string, isSaved: boolean, now: Date): Promise<ResearchSession | null> {
    const data = await callRpc(this.#client, "set_session_saved", {
      p_id: id,
      p_is_saved: isSaved,
      p_now: now.toISOString(),
    });
    return parseNullableRow("set_session_saved", data);
  }
  async deleteTerminalForUser(id: string, userId: string): Promise<DeleteSessionOutcome> {
    const data = await callRpc(this.#client, "delete_user_research_session", {
      p_user_id: userId,
      p_session_id: id,
    });
    const parsed = DeleteOutcomeSchema.safeParse(data);
    // Issues are dropped on purpose: they could echo response contents.
    if (!parsed.success) throw new DatabaseError("delete_user_research_session", null);
    return parsed.data;
  }
}

/** Convenience factory: `makeSupabaseResearchSessionRepository(makeServiceRoleClient(url, key))`. */
export function makeSupabaseResearchSessionRepository(
  client: RpcClient,
): SupabaseResearchSessionRepository {
  return new SupabaseResearchSessionRepository(client);
}
/** Strict row parser reused by the library reader (Decision DD21). Additive export. */
export { parseRow as parseSessionRow };
