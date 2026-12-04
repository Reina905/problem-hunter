/** Windows device names that must never be used as a file name. */
export const RESERVED_DEVICE_NAMES: ReadonlySet<string> = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

const MAX_SLUG_LENGTH = 48;

/** 32-bit FNV-1a, rendered as 8 hex characters. Deterministic and dependency-free. */
function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function fallbackSlug(name: string, opportunityId: string): string {
  const idHex = opportunityId.toLowerCase().replace(/[^0-9a-f]/g, "");
  // Ids are UUIDs, so the first 8 hex characters are normally available.
  // A non-hex id falls back to a deterministic hash of the name and id.
  const suffix = idHex.length >= 8 ? idHex.slice(0, 8) : fnv1aHex(`${name}\u0000${opportunityId}`);
  return `opportunity-${suffix}`;
}

/**
 * Builds a safe file-name slug from an opportunity name. The result always matches
 * `^[a-z0-9]+(-[a-z0-9]+)*$` and is at most 48 characters, so it cannot carry path
 * separators, `..`, control characters, or reserved device names.
 */
export function opportunitySlug(name: string, opportunityId: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");

  if (slug === "" || RESERVED_DEVICE_NAMES.has(slug)) {
    return fallbackSlug(name, opportunityId);
  }
  return slug;
}
