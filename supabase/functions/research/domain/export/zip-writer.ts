import { crc32 } from "./crc32.ts";

export interface ZipEntry {
  readonly name: string;
  readonly content: Uint8Array;
}

/** Structurally identical to `KiroDocuments` of `kiro-export.ts`. */
export interface KiroArchiveDocuments {
  readonly requirements: string;
  readonly design: string;
  readonly tasks: string;
}

export class ZipNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipNameError";
  }
}

const MAX_UINT32 = 0xffffffff;
const MAX_UINT16 = 0xffff;
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021; // 1980-01-01
const FLAG_UTF8 = 0x0800;
const VERSION = 20;
const SLUG_PATTERN = /^[a-z0-9-]{1,48}$/;

const encoder = new TextEncoder();

function assertSafeName(name: string): void {
  if (name.length === 0) throw new ZipNameError("empty entry name");
  if (name.startsWith("/")) throw new ZipNameError("absolute entry name");
  if (name.includes("\\")) throw new ZipNameError("backslash in entry name");
  if (name.includes("\u0000")) throw new ZipNameError("NUL in entry name");
  if (/^[A-Za-z]:/.test(name)) throw new ZipNameError("drive prefix in entry name");
  if (name.split("/").includes("..")) throw new ZipNameError("parent segment in entry name");
}

/** Writes a store-only (method 0) ZIP: no extra fields, no data descriptors, no ZIP64. */
export function writeStoreZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > MAX_UINT16) throw new RangeError("too many entries");

  const prepared = entries.map((entry) => {
    assertSafeName(entry.name);
    const nameBytes = encoder.encode(entry.name);
    if (nameBytes.length > MAX_UINT16) throw new ZipNameError("entry name too long");
    if (entry.content.length > MAX_UINT32) throw new RangeError("entry too large");
    return { nameBytes, content: entry.content, crc: crc32(entry.content), offset: 0 };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const item of prepared) {
    item.offset = localSize;
    localSize += 30 + item.nameBytes.length + item.content.length;
    centralSize += 46 + item.nameBytes.length;
  }
  const total = localSize + centralSize + 22;
  if (total > MAX_UINT32) throw new RangeError("archive too large");

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (value: number): void => {
    view.setUint16(pos, value, true);
    pos += 2;
  };
  const u32 = (value: number): void => {
    view.setUint32(pos, value, true);
    pos += 4;
  };
  const bytes = (value: Uint8Array): void => {
    out.set(value, pos);
    pos += value.length;
  };

  for (const item of prepared) {
    u32(0x04034b50);
    u16(VERSION);
    u16(FLAG_UTF8);
    u16(0);
    u16(DOS_TIME);
    u16(DOS_DATE);
    u32(item.crc);
    u32(item.content.length);
    u32(item.content.length);
    u16(item.nameBytes.length);
    u16(0);
    bytes(item.nameBytes);
    bytes(item.content);
  }

  const centralStart = pos;
  for (const item of prepared) {
    u32(0x02014b50);
    u16(VERSION);
    u16(VERSION);
    u16(FLAG_UTF8);
    u16(0);
    u16(DOS_TIME);
    u16(DOS_DATE);
    u32(item.crc);
    u32(item.content.length);
    u32(item.content.length);
    u16(item.nameBytes.length);
    u16(0); // extra length
    u16(0); // comment length
    u16(0); // disk number
    u16(0); // internal attributes
    u32(0); // external attributes
    u32(item.offset);
    bytes(item.nameBytes);
  }

  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(prepared.length);
  u16(prepared.length);
  u32(centralSize);
  u32(centralStart);
  u16(0);

  return out;
}

/** The three Kiro spec files in fixed order: requirements, design, tasks. */
export function kiroArchiveEntries(slug: string, documents: KiroArchiveDocuments): ZipEntry[] {
  if (!SLUG_PATTERN.test(slug)) throw new ZipNameError("invalid slug");
  const base = `${slug}/.kiro/specs/${slug}`;
  return [
    { name: `${base}/requirements.md`, content: encoder.encode(documents.requirements) },
    { name: `${base}/design.md`, content: encoder.encode(documents.design) },
    { name: `${base}/tasks.md`, content: encoder.encode(documents.tasks) },
  ];
}
