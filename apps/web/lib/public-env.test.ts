import { afterEach, describe, expect, it, vi } from "vitest";

async function loadWith(url: string | undefined, key: string | undefined) {
  vi.resetModules();
  vi.unstubAllEnvs();
  if (url !== undefined) vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  else vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
  if (key !== undefined) vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  else vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
  return (await import("./public-env.ts")).publicWebEnv;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("publicWebEnv", () => {
  it("is ok with a valid URL and key", async () => {
    const result = await loadWith("https://example.supabase.co", "anon-key");
    expect(result).toEqual({
      ok: true,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
      },
    });
  });

  it("names both variables when both are missing", async () => {
    const result = await loadWith(undefined, undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect([...result.invalidNames].sort()).toEqual([
        "NEXT_PUBLIC_SUPABASE_ANON_KEY",
        "NEXT_PUBLIC_SUPABASE_URL",
      ]);
    }
  });

  it("names the URL variable and never its value when the scheme is unsupported", async () => {
    const secretLooking = "ftp://user:hunter2@example.com";
    const result = await loadWith(secretLooking, "anon-key");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidNames).toEqual(["NEXT_PUBLIC_SUPABASE_URL"]);
      expect(JSON.stringify(result)).not.toContain("hunter2");
    }
  });

  it("names the key variable when the key is empty", async () => {
    const result = await loadWith("http://127.0.0.1:54321", "");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidNames).toEqual(["NEXT_PUBLIC_SUPABASE_ANON_KEY"]);
    }
  });
});
