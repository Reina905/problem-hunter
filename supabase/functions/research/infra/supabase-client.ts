import { createClient } from "@supabase/supabase-js";

/** Failure surface of a database function call. Carries no message text from the driver. */
export interface RpcError {
  readonly code?: string;
}

/**
 * The only database surface the repositories use: named database functions with
 * parameterized arguments. No SQL text is ever built or sent by callers.
 */
export interface RpcClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ readonly data: unknown; readonly error: RpcError | null }>;
}

/**
 * Builds a service-role client. This is the only module that imports
 * `@supabase/supabase-js`. Sessions are not persisted: the client runs in a
 * server-side function with a privileged key and must not keep auth state.
 */
export function makeServiceRoleClient(url: string, serviceRoleKey: string): RpcClient {
  const client = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}

/**
 * Error raised for any failed database call. The message names only the
 * operation and an optional SQLSTATE; it never contains connection strings,
 * keys, SQL text, or row contents.
 */
export class DatabaseError extends Error {
  readonly operation: string;
  readonly code: string | null;

  constructor(operation: string, code: string | null) {
    super(`Database operation failed: ${operation}${code === null ? "" : ` (${code})`}`);
    this.name = "DatabaseError";
    this.operation = operation;
    this.code = code;
  }
}

const SQLSTATE_SHAPE = /^[0-9A-Z]{5}$/;

/** Calls a database function and returns its data, normalizing failures to DatabaseError. */
export async function callRpc(
  client: RpcClient,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  let result: Awaited<ReturnType<RpcClient["rpc"]>>;
  try {
    result = await client.rpc(name, args);
  } catch {
    throw new DatabaseError(name, null);
  }
  if (result.error !== null) {
    const code = result.error.code;
    throw new DatabaseError(name, code !== undefined && SQLSTATE_SHAPE.test(code) ? code : null);
  }
  return result.data;
}
