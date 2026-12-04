import { crc32 } from "../domain/export/crc32.ts";
import type { LibraryPosition } from "./ports/research-library-reader.ts";

const VERSION = "v1";
const MAX_CURSOR_CHARS = 200;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CREATED_AT = /^[0-9TZ:.+ -]{1,40}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHECKSUM = /^[0-9a-f]{8}$/;

function checksum(createdAt: string, id: string): string {
  const bytes = new TextEncoder().encode(`${VERSION}|${createdAt}|${id}`);
  return crc32(bytes).toString(16).padStart(8, "0");
}

/** Opaque keyset cursor: `base64url("v1|<createdAt>|<id>|<crc32 hex>")` (Decision DD7). */
export function encodeLibraryCursor(position: LibraryPosition): string {
  if (!CREATED_AT.test(position.createdAt) || !ID.test(position.id)) {
    throw new Error("Invalid library position");
  }
  const text = `${VERSION}|${position.createdAt}|${position.id}|${checksum(position.createdAt, position.id)}`;
  const base64 = btoa(text);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns null for a malformed, over-long, wrong-version, or altered cursor. */
export function decodeLibraryCursor(cursor: string): LibraryPosition | null {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_CHARS || !BASE64URL.test(cursor)) {
    return null;
  }
  let text: string;
  try {
    const base64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    text = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  } catch {
    return null;
  }
  const parts = text.split("|");
  if (parts.length !== 4) return null;
  const [version, createdAt, id, crc] = parts as [string, string, string, string];
  if (version !== VERSION) return null;
  if (!CREATED_AT.test(createdAt) || !ID.test(id) || !CHECKSUM.test(crc)) return null;
  if (crc !== checksum(createdAt, id)) return null;
  return { createdAt, id };
}
