import { describe, expect, it } from "vitest";
import {
  ANONYMOUS_COOKIE_NAME,
  clearCookieHeader,
  readAnonymousCookie,
  setCookieHeader,
} from "./anonymous-cookie.ts";

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const requestWithCookie = (cookie: string): Request =>
  new Request("https://app.example/api/ph/x", { headers: { cookie } });

describe("setCookieHeader", () => {
  it("sets exact attributes with Max-Age derived from the expiry", () => {
    const expiresAt = new Date(NOW + 3_600_000);
    const header = setCookieHeader("abc_DEF-123", expiresAt, NOW);
    expect(header).toBe(
      `ph_anon=abc_DEF-123; Path=/api/ph; Expires=${expiresAt.toUTCString()}; Max-Age=3600; HttpOnly; Secure; SameSite=Strict`,
    );
    expect(header).not.toMatch(/Domain/i);
  });

  it("gives no cookie for an expired or just-expiring credential", () => {
    expect(setCookieHeader("abc", new Date(NOW - 1000), NOW)).toBeNull();
    expect(setCookieHeader("abc", new Date(NOW), NOW)).toBeNull();
    expect(setCookieHeader("abc", new Date(NOW + 999), NOW)).toBeNull();
  });

  it("gives no cookie for an invalid date or a malformed credential", () => {
    const future = new Date(NOW + 60_000);
    expect(setCookieHeader("abc", new Date(Number.NaN), NOW)).toBeNull();
    expect(setCookieHeader("", future, NOW)).toBeNull();
    expect(setCookieHeader("a;b", future, NOW)).toBeNull();
    expect(setCookieHeader("a b", future, NOW)).toBeNull();
    expect(setCookieHeader("a\r\nSet-Cookie: x=1", future, NOW)).toBeNull();
    expect(setCookieHeader("a".repeat(257), future, NOW)).toBeNull();
  });
});

describe("clearCookieHeader", () => {
  it("expires the cookie with the same Path, Secure, HttpOnly, and SameSite", () => {
    expect(clearCookieHeader()).toBe(
      "ph_anon=; Path=/api/ph; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; Secure; SameSite=Strict",
    );
  });
});

describe("readAnonymousCookie", () => {
  it("reads the credential by exact name among other cookies", () => {
    expect(readAnonymousCookie(requestWithCookie("a=1; ph_anon=tok-en_1; b=2"))).toBe("tok-en_1");
  });

  it("returns null when absent, similarly named, empty, or malformed", () => {
    expect(readAnonymousCookie(new Request("https://app.example/"))).toBeNull();
    expect(readAnonymousCookie(requestWithCookie("xph_anon=abc"))).toBeNull();
    expect(readAnonymousCookie(requestWithCookie("ph_anon_x=abc"))).toBeNull();
    expect(readAnonymousCookie(requestWithCookie("ph_anon="))).toBeNull();
    expect(readAnonymousCookie(requestWithCookie("ph_anon=a b"))).toBeNull();
    expect(readAnonymousCookie(requestWithCookie(`ph_anon=${"a".repeat(257)}`))).toBeNull();
  });

  it("uses the exported cookie name", () => {
    expect(ANONYMOUS_COOKIE_NAME).toBe("ph_anon");
  });
});
