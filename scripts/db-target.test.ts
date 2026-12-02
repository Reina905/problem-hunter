import { describe, expect, it } from "vitest";
import { classifyDatabaseUrl, type DbTarget } from "./db-target";

const ALLOWED: ReadonlySet<DbTarget> = new Set(["local", "isolated"]);
const isAllowed = (url: string | undefined): boolean => ALLOWED.has(classifyDatabaseUrl(url));

describe("classifyDatabaseUrl (Property 6)", () => {
  it.each([
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "postgresql://postgres:postgres@localhost:54322/postgres",
    "postgres://postgres:postgres@[::1]:5432/postgres",
  ])("classifies %s as local", (url) => {
    expect(classifyDatabaseUrl(url)).toBe("local");
  });

  it.each([
    "postgresql://u:p@db.test.internal:5432/app",
    "postgresql://u:p@pg-test.internal:5432/app",
    "postgresql://u:p@isolated.example.net:5432/app",
  ])("classifies %s as isolated", (url) => {
    expect(classifyDatabaseUrl(url)).toBe("isolated");
  });

  it.each([
    "postgresql://postgres:pw@db.abcdefghijklmnop.supabase.co:5432/postgres",
    "postgresql://postgres.abc:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
    // "test" in the name must not make a hosted database isolated
    "postgresql://postgres:pw@test.abcdefghijklmnop.supabase.co:5432/postgres",
  ])("classifies %s as hosted", (url) => {
    expect(classifyDatabaseUrl(url)).toBe("hosted");
  });

  it.each([
    "postgresql://u:p@db.example.com:5432/app",
    "postgresql://u:p@10.0.0.5:5432/app",
    "postgresql://u:p@contest.example.com:5432/app",
    "http://localhost:54322/postgres",
    "mysql://root@localhost/db",
  ])("classifies %s as unrecognized", (url) => {
    expect(classifyDatabaseUrl(url)).toBe("unrecognized");
  });

  it.each(["not a url", "postgresql://", "://localhost", "localhost:5432", "postgresql://[bad"])(
    "classifies malformed %j as unrecognized",
    (url) => {
      expect(classifyDatabaseUrl(url)).toBe("unrecognized");
    },
  );

  it.each([undefined, "", "   "])("classifies missing %j as unrecognized", (url) => {
    expect(classifyDatabaseUrl(url)).toBe("unrecognized");
  });

  it("allows only local and isolated targets", () => {
    expect(isAllowed("postgresql://u:p@localhost:5432/db")).toBe(true);
    expect(isAllowed("postgresql://u:p@db.test.internal/db")).toBe(true);
    expect(isAllowed("postgresql://u:p@db.x.supabase.co/db")).toBe(false);
    expect(isAllowed("postgresql://u:p@example.com/db")).toBe(false);
    expect(isAllowed("garbage")).toBe(false);
    expect(isAllowed(undefined)).toBe(false);
  });

  it("always returns exactly one known classification", () => {
    const known: DbTarget[] = ["local", "isolated", "hosted", "unrecognized"];
    for (const url of [
      undefined,
      "",
      "x",
      "postgresql://localhost",
      "postgresql://a.supabase.co",
    ]) {
      expect(known).toContain(classifyDatabaseUrl(url));
    }
  });
});
