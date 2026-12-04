import { describe, expect, it } from "vitest";

import { crc32 } from "../domain/export/crc32.ts";
import { decodeLibraryCursor, encodeLibraryCursor } from "./library-cursor.ts";

const position = {
  createdAt: "2026-03-04T05:06:07.123456Z",
  id: "0b6f1c2e-1111-4222-8333-444455556666",
};

const b64url = (text: string): string =>
  btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const crcHex = (text: string): string =>
  crc32(new TextEncoder().encode(text)).toString(16).padStart(8, "0");

// Validates: Requirements 24.5, 1.4, 1.5
describe("library cursor", () => {
  it("round trips a position with microseconds", () => {
    const cursor = encodeLibraryCursor(position);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursor.length).toBeLessThanOrEqual(200);
    expect(decodeLibraryCursor(cursor)).toEqual(position);
  });

  it("refuses to encode a position holding the separator", () => {
    expect(() => encodeLibraryCursor({ createdAt: position.createdAt, id: "a|b" })).toThrow();
  });

  it.each([
    ["empty", ""],
    ["not base64url", "abc$def"],
    ["padding characters", `${encodeLibraryCursor(position)}==`],
    ["plain text", "hello"],
    ["too few fields", b64url("v1|2026-03-04T05:06:07Z|abc")],
  ])("rejects a malformed cursor: %s", (_label, cursor) => {
    expect(decodeLibraryCursor(cursor)).toBeNull();
  });

  it("rejects an over-long cursor", () => {
    expect(decodeLibraryCursor("A".repeat(201))).toBeNull();
  });

  it("rejects a wrong version even with a valid checksum", () => {
    const body = `v2|${position.createdAt}|${position.id}`;
    expect(decodeLibraryCursor(b64url(`${body}|${crcHex(body)}`))).toBeNull();
  });

  it("rejects a tampered position and a tampered checksum", () => {
    const body = `v1|${position.createdAt}|${position.id}`;
    const crc = crcHex(body);
    expect(
      decodeLibraryCursor(b64url(`v1|2026-03-04T05:06:07.123457Z|${position.id}|${crc}`)),
    ).toBeNull();
    expect(decodeLibraryCursor(b64url(`v1|${position.createdAt}|other-id|${crc}`))).toBeNull();
    expect(decodeLibraryCursor(b64url(`${body}|00000000`))).toBeNull();
  });

  it("accepts a hand-built cursor with a correct checksum", () => {
    const body = `v1|${position.createdAt}|${position.id}`;
    expect(decodeLibraryCursor(b64url(`${body}|${crcHex(body)}`))).toEqual(position);
  });
});
