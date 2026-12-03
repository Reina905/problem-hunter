import pg from "pg";

import type { RpcClient } from "../../functions/research/infra/supabase-client.ts";

interface FunctionShape {
  readonly returnsSet: boolean;
  readonly returnType: string;
  readonly argNames: readonly string[];
  readonly argTypes: readonly string[];
}

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * An RpcClient that calls the public database functions over a direct connection,
 * as `service_role`, the role the Edge Functions use. It reproduces what PostgREST
 * returns for `rpc`: JSON values, an array for set-returning functions, a bare value
 * for scalars, and `{ error: { code } }` carrying the SQLSTATE on failure.
 *
 * Arguments are always bound as parameters; only function and argument names, taken
 * from the catalog after an identifier check, are interpolated.
 */
export class PgRpcClient implements RpcClient {
  readonly #pool: pg.Pool;
  readonly #shapes = new Map<string, FunctionShape>();

  constructor(connectionString: string) {
    // `role` as a startup option avoids a SET ROLE round trip on every new connection.
    this.#pool = new pg.Pool({ connectionString, max: 12, options: "-c role=service_role" });
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }

  async rpc(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { code?: string } | null }> {
    try {
      if (!IDENTIFIER.test(name)) throw new Error(`Invalid function name: ${name}`);
      const shape = await this.#shape(name);
      const names = Object.keys(args);
      const values: unknown[] = [];
      const placeholders = names.map((argName, index) => {
        if (!IDENTIFIER.test(argName)) throw new Error(`Invalid argument name: ${argName}`);
        const position = shape.argNames.indexOf(argName);
        const type = shape.argTypes[position];
        if (position < 0 || type === undefined) throw new Error(`Unknown argument: ${argName}`);
        const value = args[argName];
        values.push(type === "jsonb" || type === "json" ? JSON.stringify(value) : value);
        return `${argName} => $${index + 1}::${type}`;
      });
      const call = `public.${name}(${placeholders.join(", ")})`;
      let sql: string;
      if (shape.returnType === "void") sql = `SELECT ${call}, NULL AS r`;
      else if (shape.returnsSet) sql = `SELECT to_jsonb(t) AS r FROM ${call} AS t`;
      else sql = `SELECT to_jsonb(${call}) AS r`;
      const result = await this.#pool.query(sql, values);
      if (shape.returnsSet) return { data: result.rows.map((row) => row.r), error: null };
      return { data: result.rows[0]?.r ?? null, error: null };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      return { data: null, error: typeof code === "string" ? { code } : {} };
    }
  }

  async #shape(name: string): Promise<FunctionShape> {
    const cached = this.#shapes.get(name);
    if (cached) return cached;
    const { rows } = await this.#pool.query<{
      proretset: boolean;
      ret: string;
      proargnames: string[] | null;
      argtypes: string[] | null;
    }>(
      `SELECT p.proretset, p.prorettype::regtype::text AS ret, p.proargnames,
              (SELECT array_agg(u.t::regtype::text ORDER BY u.ord)
                 FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS u(t, ord)) AS argtypes
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1`,
      [name],
    );
    if (rows.length !== 1 || rows[0] === undefined) {
      throw new Error(`Expected exactly one function named ${name}`);
    }
    const row = rows[0];
    const argTypes = row.argtypes ?? [];
    const shape: FunctionShape = {
      returnsSet: row.proretset,
      returnType: row.ret,
      argNames: (row.proargnames ?? []).slice(0, argTypes.length),
      argTypes,
    };
    this.#shapes.set(name, shape);
    return shape;
  }
}
