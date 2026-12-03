import { describe, expect, it } from "vitest";
import { canonicalizeUrl } from "./url-canonicalizer.ts";

function canonical(raw: string): string {
  const result = canonicalizeUrl(raw);
  if (!result.ok) throw new Error(`expected ${raw} to canonicalize, got ${result.reason}`);
  return result.url;
}

// Feature: research-pipeline, Property 8: canonicalizeUrl maps every member of an equivalence class to the same canonical form
// **Validates: Requirements 13.6, 13.8**
describe("canonicalizeUrl equivalence classes", () => {
  const equivalentPairs: ReadonlyArray<readonly [string, string, string]> = [
    [
      "tracking params",
      "https://example.com/a?id=1&utm_source=x&fbclid=y",
      "https://example.com/a?id=1",
    ],
    ["fragment", "https://example.com/a?id=1#section", "https://example.com/a?id=1"],
    ["scheme and host case", "HTTPS://Example.COM/a", "https://example.com/a"],
    ["https default port", "https://example.com:443/a", "https://example.com/a"],
    ["http default port", "http://example.com:80/a", "http://example.com/a"],
    ["param order", "https://example.com/a?b=2&a=1", "https://example.com/a?a=1&b=2"],
  ];

  it.each(equivalentPairs)(
    "maps pairs differing only in %s to the same string",
    (_label, left, right) => {
      expect(canonical(left)).toBe(canonical(right));
    },
  );

  const distinctPairs: ReadonlyArray<readonly [string, string, string]> = [
    ["path", "https://example.com/a", "https://example.com/b"],
    ["non-default port", "https://example.com:8443/a", "https://example.com/a"],
    ["non-tracking param", "https://example.com/a?id=1", "https://example.com/a?id=2"],
    ["www. prefix", "https://www.example.com/a", "https://example.com/a"],
  ];

  it.each(distinctPairs)(
    "maps pairs differing in %s to different strings",
    (_label, left, right) => {
      expect(canonical(left)).not.toBe(canonical(right));
    },
  );
});
