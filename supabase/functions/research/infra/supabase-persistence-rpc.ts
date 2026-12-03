import type { z } from "zod";
import {
  InvariantViolationError,
  PersistenceError,
} from "../application/agents/shared/checkpoint-schemas.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

/** SQLSTATE of a CHECK violation, raised by the database invariants (design DD8). */
const CHECK_VIOLATION = "23514";

/**
 * Calls a database function with parameters only and maps every failure to a
 * typed error that carries a short SQLSTATE at most: never SQL text, a
 * connection string, a key, or a row value (Requirements 21.6, 26.3).
 * A 23514 is an InvariantViolationError; every other failure (including
 * 23503 for a cross-session link and P0002 for a missing row) is a PersistenceError.
 */
export async function callPersistenceRpc(
  client: RpcClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await callRpc(client, name, args);
  } catch (error) {
    const code = error instanceof DatabaseError ? error.code : null;
    if (code === CHECK_VIOLATION) throw new InvariantViolationError(code);
    throw new PersistenceError(code ?? "unknown");
  }
}

/** Validates a database result; a mismatch is a PersistenceError that names no value. */
export function parseResult<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new PersistenceError("bad_result");
  return parsed.data;
}
