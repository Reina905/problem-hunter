import { describe, expect, it, vi } from "vitest";
import {
  buildBrowserSupabase,
  type SupabaseClientFactory,
  type SupabaseClientLike,
} from "./supabase-client.ts";

const validEnv = {
  ok: true,
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  },
} as const;

function fakeClient() {
  const channelObject = { topic: "t" };
  const raw = {
    auth: {
      signUp: vi.fn(),
      signInWithPassword: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      updateUser: vi.fn(),
      signOut: vi.fn(),
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      admin: {},
    },
    from: vi.fn(),
    rpc: vi.fn(),
    storage: {},
    functions: {},
    channel: vi.fn(() => channelObject),
    removeChannel: vi.fn(),
    realtime: { setAuth: vi.fn() },
  };
  return { raw, channelObject, client: raw as unknown as SupabaseClientLike };
}

describe("buildBrowserSupabase", () => {
  it("exposes only the allowed Auth and Realtime operations", () => {
    const { client } = fakeClient();
    const result = buildBrowserSupabase({
      env: validEnv,
      factory: () => client,
      isServer: false,
    });
    expect(result).not.toBeNull();
    expect(Object.keys(result ?? {}).sort()).toEqual(["auth", "realtime"]);
    expect(Object.keys(result?.auth ?? {}).sort()).toEqual([
      "getSession",
      "onAuthStateChange",
      "resetPasswordForEmail",
      "signInWithPassword",
      "signOut",
      "signUp",
      "updateUser",
    ]);
    expect(Object.keys(result?.realtime ?? {}).sort()).toEqual([
      "channel",
      "removeChannel",
      "setAuth",
    ]);
    for (const forbidden of ["from", "rpc", "storage", "functions"]) {
      expect(result).not.toHaveProperty(forbidden);
    }
  });

  it("creates the client with the public variables and the PKCE options", () => {
    const { client } = fakeClient();
    const factory = vi.fn<SupabaseClientFactory>(() => client);
    buildBrowserSupabase({ env: validEnv, factory, isServer: false });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith("https://example.supabase.co", "anon-key", {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: "pkce",
      },
    });
  });

  it("opens private channels and forwards token and removal calls", () => {
    const { raw, client, channelObject } = fakeClient();
    const result = buildBrowserSupabase({ env: validEnv, factory: () => client, isServer: false });
    const channel = result?.realtime.channel("research:abc");
    expect(raw.channel).toHaveBeenCalledWith("research:abc", { config: { private: true } });
    expect(channel).toBe(channelObject);
    result?.realtime.setAuth("jwt");
    expect(raw.realtime.setAuth).toHaveBeenCalledWith("jwt");
    if (channel) result?.realtime.removeChannel(channel);
    expect(raw.removeChannel).toHaveBeenCalledWith(channelObject);
  });

  it("creates no client when the public configuration is invalid", () => {
    const factory = vi.fn<SupabaseClientFactory>();
    const result = buildBrowserSupabase({
      env: { ok: false, missing: ["NEXT_PUBLIC_SUPABASE_URL"] } as never,
      factory,
      isServer: false,
    });
    expect(result).toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });

  it("creates no client on the server", () => {
    const factory = vi.fn<SupabaseClientFactory>();
    expect(buildBrowserSupabase({ env: validEnv, factory, isServer: true })).toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });
});
