import { describe, expect, it } from "vitest";

import { crc32 } from "./crc32.ts";
import { kiroArchiveEntries, writeStoreZip, ZipNameError } from "./zip-writer.ts";
import type { ZipEntry } from "./zip-writer.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface ReadEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly time: number;
  readonly date: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly extraLength: number;
  readonly content: Uint8Array;
}

/** Independent minimal reader: walks the end-of-central-directory record, then the central directory. */
function readZip(zip: Uint8Array): ReadEntry[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  expect(v.getUint16(eocd + 20, true)).toBe(0);
  const count = v.getUint16(eocd + 10, true);
  expect(v.getUint16(eocd + 8, true)).toBe(count);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  expect(cdOffset + cdSize).toBe(eocd);

  const result: ReadEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i += 1) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const localOffset = v.getUint32(p + 42, true);
    const size = v.getUint32(p + 24, true);
    const name = dec.decode(zip.subarray(p + 46, p + 46 + nameLen));
    expect(commentLen).toBe(0);
    // Local header must agree and data follows the name directly.
    expect(v.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = v.getUint16(localOffset + 26, true);
    expect(v.getUint16(localOffset + 28, true)).toBe(0);
    const dataStart = localOffset + 30 + localNameLen;
    expect(dec.decode(zip.subarray(localOffset + 30, dataStart))).toBe(name);
    result.push({
      name,
      flags: v.getUint16(p + 8, true),
      method: v.getUint16(p + 10, true),
      time: v.getUint16(p + 12, true),
      date: v.getUint16(p + 14, true),
      crc: v.getUint32(p + 16, true),
      compressedSize: v.getUint32(p + 20, true),
      size,
      extraLength: extraLen,
      content: zip.slice(dataStart, dataStart + size),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  expect(p).toBe(eocd);
  return result;
}

// Feature: application, Property 3: The ZIP writer is a correct, deterministic, store-only archive
describe("Property 3: ZIP writer (Validates: Requirements 26.12, 26.13, 26.16)", () => {
  it("computes the standard CRC-32 check value", () => {
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("round-trips names, sizes, CRC-32 values, and content through the independent reader", () => {
    const entries: ZipEntry[] = [
      { name: "a/b.txt", content: enc.encode("hello") },
      { name: "empty.md", content: new Uint8Array(0) },
      { name: "ünï/文件.md", content: enc.encode("héllo ✓ 世界") },
      { name: "bin", content: Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) % 256) },
    ];
    const read = readZip(writeStoreZip(entries));
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    read.forEach((e, i) => {
      const source = entries[i] as ZipEntry;
      expect(e.size).toBe(source.content.length);
      expect(e.compressedSize).toBe(source.content.length);
      expect(e.crc).toBe(crc32(source.content));
      expect(e.content).toEqual(source.content);
      expect(e.method).toBe(0);
      expect(e.flags).toBe(0x0800);
      expect(e.time).toBe(0);
      expect(e.date).toBe(0x0021);
      expect(e.extraLength).toBe(0);
    });
  });

  it("writes an empty archive as a lone end-of-central-directory record", () => {
    const zip = writeStoreZip([]);
    expect(zip.length).toBe(22);
    expect(readZip(zip)).toEqual([]);
  });

  it("produces byte-identical output for repeated calls", () => {
    const entries = kiroArchiveEntries("my-app", { requirements: "R", design: "D", tasks: "T" });
    expect(writeStoreZip(entries)).toEqual(writeStoreZip(entries));
  });

  it("orders the Kiro archive entries and keeps their content", () => {
    const entries = kiroArchiveEntries("my-app", { requirements: "R é", design: "D", tasks: "T" });
    expect(entries.map((e) => e.name)).toEqual([
      "my-app/.kiro/specs/my-app/requirements.md",
      "my-app/.kiro/specs/my-app/design.md",
      "my-app/.kiro/specs/my-app/tasks.md",
    ]);
    const read = readZip(writeStoreZip(entries));
    expect(read.map((e) => dec.decode(e.content))).toEqual(["R é", "D", "T"]);
  });

  it.each(["", "/abs.md", "../x", "a/../x", "a/..", "..", "a\\b", "a\u0000b", "C:evil", "c:/evil"])(
    "rejects the unsafe name %j",
    (name) => {
      expect(() => writeStoreZip([{ name, content: new Uint8Array(0) }])).toThrow(ZipNameError);
    },
  );

  it("accepts names that merely contain dots", () => {
    expect(() => writeStoreZip([{ name: "a/..b/c..d", content: new Uint8Array(0) }])).not.toThrow();
  });

  it.each(["", "../x", "a/b", "A", "a b", "a".repeat(49), "C:"])(
    "rejects the unsafe slug %j for the Kiro archive",
    (slug) => {
      expect(() => kiroArchiveEntries(slug, { requirements: "", design: "", tasks: "" })).toThrow(
        ZipNameError,
      );
    },
  );
});
