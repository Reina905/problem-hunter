import { describe, expect, it } from "vitest";

import { canonicalizeUrl } from "./url-canonicalizer.ts";

// Fixed fixtures, one or more per rule of Requirements 13.3-13.5.
const accepted: ReadonlyArray<readonly [rule: string, input: string, expected: string]> = [
  ["scheme and host case", "HTTPS://Example.COM/Path", "https://example.com/Path"],
  ["default port 80", "http://example.com:80/a", "http://example.com/a"],
  ["default port 443", "https://example.com:443/a", "https://example.com/a"],
  ["non-default port kept", "https://example.com:8443/a", "https://example.com:8443/a"],
  ["fragment removed", "https://example.com/a#section", "https://example.com/a"],
  ["empty query removed", "https://example.com/a?", "https://example.com/a"],
  [
    "query only tracking removed",
    "https://example.com/a?utm_source=x&fbclid=y",
    "https://example.com/a",
  ],
  [
    "utm_* and tracking removed, rest sorted",
    "https://example.com/a?utm_medium=m&b=2&a=1&gclid=z",
    "https://example.com/a?a=1&b=2",
  ],
  [
    "sorted by name then value",
    "https://example.com/a?k=2&k=1&j=0",
    "https://example.com/a?j=0&k=1&k=2",
  ],
  ["dot segments resolved", "https://example.com/a/./b/../c", "https://example.com/a/c"],
  ["trailing slash removed", "https://example.com/a/", "https://example.com/a"],
  ["multiple trailing slashes removed", "https://example.com/a///", "https://example.com/a"],
  ["root path kept", "https://example.com/", "https://example.com/"],
  ["empty path becomes root", "https://example.com", "https://example.com/"],
  [
    "path percent-encoding uppercased",
    "https://example.com/a%2fb%c3%a9",
    "https://example.com/a%2Fb%C3%A9",
  ],
  [
    "query percent-encoding uppercased",
    "https://example.com/?q=%e2%9c%93",
    "https://example.com/?q=%E2%9C%93",
  ],
  ["path case preserved", "https://example.com/CaseSensitive", "https://example.com/CaseSensitive"],
];

const rejected: ReadonlyArray<readonly [name: string, input: string, reason: string]> = [
  ["non-HTTP scheme", "ftp://example.com/file", "NOT_HTTP"],
  ["javascript scheme", "javascript:alert(1)", "NOT_HTTP"],
  ["not a URL", "not a url", "NOT_HTTP"],
  [
    "2049 characters",
    `https://example.com/${"a".repeat(2049 - "https://example.com/".length)}`,
    "TOO_LONG",
  ],
  ["embedded credentials", "https://user:secret@example.com/", "HAS_CREDENTIALS"],
  ["embedded username only", "https://user@example.com/", "HAS_CREDENTIALS"],
];

describe("canonicalizeUrl", () => {
  it.each(accepted)("applies rule: %s", (_rule, input, expected) => {
    expect(canonicalizeUrl(input)).toEqual({ ok: true, url: expected });
  });

  it.each(rejected)("rejects %s", (_name, input, reason) => {
    expect(canonicalizeUrl(input)).toEqual({ ok: false, reason });
  });

  it("accepts a URL of exactly 2048 characters", () => {
    const input = `https://example.com/${"a".repeat(2048 - "https://example.com/".length)}`;
    expect(input).toHaveLength(2048);
    expect(canonicalizeUrl(input).ok).toBe(true);
  });
});

// Feature: research-pipeline, Property 7: canonicalizeUrl is idempotent
// Validates: Requirements 13.3, 13.4, 13.5
describe("canonicalizeUrl idempotence", () => {
  it.each(accepted)(
    "canonicalize(canonicalize(x).url) equals the first result: %s",
    (_rule, input) => {
      const first = canonicalizeUrl(input);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(canonicalizeUrl(first.url)).toEqual(first);
    },
  );
});
