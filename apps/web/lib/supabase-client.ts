import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import type { PublicWebEnvResult } from "@problem-hunter/contracts";
import { publicWebEnv } from "./public-env.ts";

type SupabaseAuthClient = SupabaseClient["auth"];
export type RealtimeChannelLike = RealtimeChannel;

/**
 * The only Supabase surface the browser may use: Auth and Realtime.
 * It exposes no `from`, `rpc`, `storage`, or `functions` (Requirements 22.12, 29.3).
 */
export interface BrowserSupabase {
  readonly auth: Pick<
    SupabaseAuthClient,
    | "signUp"
    | "signInWithPassword"
    | "signOut"
    | "getSession"
    | "onAuthStateChange"
    | "resetPasswordForEmail"
    | "updateUser"
  >;
  readonly realtime: {
    setAuth(token: string | null): void;
    channel(topic: string): RealtimeChannelLike;
    removeChannel(channel: RealtimeChannelLike): void;
  };
}

export interface SupabaseClientFactoryOptions {
  readonly auth: {
    readonly persistSession: true;
    readonly autoRefreshToken: true;
    readonly detectSessionInUrl: true;
    readonly flowType: "pkce";
  };
}

/** The slice of the supabase-js client this module uses. */
export type SupabaseClientLike = Pick<SupabaseClient, "auth" | "channel" | "removeChannel"> & {
  readonly realtime: { setAuth(token?: string | null): unknown };
};

export type SupabaseClientFactory = (
  url: string,
  anonKey: string,
  options: SupabaseClientFactoryOptions,
) => SupabaseClientLike;

export interface BrowserSupabaseDeps {
  readonly env: PublicWebEnvResult;
  readonly factory: SupabaseClientFactory;
  readonly isServer: boolean;
}

const clientOptions: SupabaseClientFactoryOptions = {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: "pkce",
  },
};

/**
 * Builds the restricted facade. Returns `null` without calling the factory when
 * running on the server or when the public configuration is invalid.
 */
export function buildBrowserSupabase(deps: BrowserSupabaseDeps): BrowserSupabase | null {
  if (deps.isServer || !deps.env.ok) return null;
  const client = deps.factory(
    deps.env.env.NEXT_PUBLIC_SUPABASE_URL,
    deps.env.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    clientOptions,
  );
  return Object.freeze({
    auth: Object.freeze({
      signUp: client.auth.signUp.bind(client.auth),
      signInWithPassword: client.auth.signInWithPassword.bind(client.auth),
      signOut: client.auth.signOut.bind(client.auth),
      getSession: client.auth.getSession.bind(client.auth),
      onAuthStateChange: client.auth.onAuthStateChange.bind(client.auth),
      resetPasswordForEmail: client.auth.resetPasswordForEmail.bind(client.auth),
      updateUser: client.auth.updateUser.bind(client.auth),
    }),
    realtime: Object.freeze({
      setAuth: (token: string | null): void => {
        void client.realtime.setAuth(token);
      },
      channel: (topic: string): RealtimeChannelLike =>
        client.channel(topic, { config: { private: true } }),
      removeChannel: (channel: RealtimeChannelLike): void => {
        void client.removeChannel(channel);
      },
    }),
  });
}

let cached: BrowserSupabase | null | undefined;

/** The single browser client, created lazily on first use in the browser. */
export function getBrowserSupabase(): BrowserSupabase | null {
  if (cached !== undefined) return cached;
  const isServer = typeof window === "undefined";
  const built = buildBrowserSupabase({
    env: publicWebEnv,
    factory: (url, key, options) => createClient(url, key, options),
    isServer,
  });
  // Do not cache on the server, so a later browser call still builds the client.
  if (!isServer) cached = built;
  return built;
}
