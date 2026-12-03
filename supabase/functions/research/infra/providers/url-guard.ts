/**
 * URL_Guard: judges the literal form of a URL handed to the extraction provider.
 *
 * It performs no DNS resolution and no network call (Requirement 6.9). Extraction is
 * provider-managed (Decision D5), so the backend never connects to the target itself.
 * Any future direct fetch of external URLs needs resolved-IP validation, redirect
 * validation, and DNS rebinding protection (.kiro/steering/security.md section 8).
 */

const MAX_URL_LENGTH = 2048;

/**
 * The core tsconfig has no DOM or Deno lib (`types: []`), so the WHATWG `URL` global is
 * declared here with only the members used. Deno and Node provide it at runtime.
 */
interface ParsedUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
  readonly hostname: string;
}
declare const URL: new (input: string) => ParsedUrl;

type Ipv4Range = readonly [address: number, prefixLength: number];

function ipv4(a: number, b: number, c: number, d: number): number {
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

const REJECTED_IPV4_RANGES: readonly Ipv4Range[] = [
  [ipv4(0, 0, 0, 0), 8],
  [ipv4(10, 0, 0, 0), 8],
  [ipv4(100, 64, 0, 0), 10],
  [ipv4(127, 0, 0, 0), 8],
  [ipv4(169, 254, 0, 0), 16],
  [ipv4(172, 16, 0, 0), 12],
  [ipv4(192, 0, 0, 0), 24],
  [ipv4(192, 0, 2, 0), 24],
  [ipv4(192, 88, 99, 0), 24],
  [ipv4(192, 168, 0, 0), 16],
  [ipv4(198, 18, 0, 0), 15],
  [ipv4(198, 51, 100, 0), 24],
  [ipv4(203, 0, 113, 0), 24],
  [ipv4(224, 0, 0, 0), 4],
  [ipv4(240, 0, 0, 0), 4],
  [ipv4(255, 255, 255, 255), 32],
];

function isInIpv4Range(address: number, [base, prefixLength]: Ipv4Range): boolean {
  const mask = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  return (address & mask) >>> 0 === (base & mask) >>> 0;
}

function isRejectedIpv4(address: number): boolean {
  return REJECTED_IPV4_RANGES.some((range) => isInIpv4Range(address, range));
}

/** Parses canonical dotted-decimal IPv4 (no leading zeros). Returns null otherwise. */
function parseCanonicalIpv4(host: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (match === null) return null;
  const parts = match.slice(1).map((part) => {
    if (part.length > 1 && part.startsWith("0")) return Number.NaN;
    return Number(part);
  });
  if (parts.some((part) => Number.isNaN(part) || part > 255)) return null;
  return ipv4(parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0);
}

/** Parses an IPv6 literal (without brackets) into eight 16-bit groups, or null. */
function parseIpv6(host: string): number[] | null {
  let text = host;
  // Embedded dotted IPv4 tail, e.g. ::ffff:1.2.3.4
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail !== null) {
    const v4 = parseCanonicalIpv4(tail[1] ?? "");
    if (v4 === null) return null;
    text =
      text.slice(0, text.length - (tail[1] ?? "").length) +
      `${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const piece of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0] ?? "");
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toGroups(halves[1] ?? "");
  if (rest === null) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function isRejectedIpv6(host: string): boolean {
  const groups = parseIpv6(host);
  if (groups === null) return true; // fail closed
  const g = (index: number): number => groups[index] ?? 0;
  const first96BitsZero = groups.slice(0, 6).every((group) => group === 0);
  const embeddedV4 = ipv4(g(6) >> 8, g(6) & 0xff, g(7) >> 8, g(7) & 0xff);

  // ::/128 and ::1/128, plus the deprecated IPv4-compatible ::/96 (re-checked as IPv4).
  if (first96BitsZero) return true;
  // ::ffff:0:0/96 IPv4-mapped: re-check against the IPv4 table.
  if (groups.slice(0, 5).every((group) => group === 0) && g(5) === 0xffff) {
    return isRejectedIpv4(embeddedV4);
  }
  // 64:ff9b::/96 NAT64
  if (g(0) === 0x64 && g(1) === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) {
    return true;
  }
  // 100::/64 discard-only
  if (g(0) === 0x100 && groups.slice(1, 4).every((group) => group === 0)) return true;
  // 2001:db8::/32 documentation
  if (g(0) === 0x2001 && g(1) === 0xdb8) return true;
  // fc00::/7 unique local
  if ((g(0) & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((g(0) & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((g(0) & 0xff00) === 0xff00) return true;
  return false;
}

/** Host text of the raw URL (no user info, no port), exactly as written. */
function rawHostOf(rawUrl: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#\\]*)/i.exec(rawUrl);
  if (match === null) return null;
  let authority = match[1] ?? "";
  authority = authority.slice(authority.lastIndexOf("@") + 1);
  if (authority.startsWith("[")) return authority.slice(0, authority.indexOf("]") + 1);
  const colon = authority.indexOf(":");
  return (colon === -1 ? authority : authority.slice(0, colon)).toLowerCase();
}

export function isAcceptableExtractionUrl(rawUrl: string): boolean {
  if (rawUrl.length > MAX_URL_LENGTH) return false;
  let url: ParsedUrl;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  // `url.port` is empty exactly when the port is absent or the scheme default.
  if (url.port !== "") return false;

  const hostname = url.hostname.toLowerCase();

  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return !isRejectedIpv6(hostname.slice(1, -1));
  }

  // A single trailing dot names the same host; strip it so `localhost.` cannot slip by.
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (host === "" || !host.includes(".")) return false;
  if (host === "localhost" || /\.(localhost|local|internal|arpa)$/.test(host)) return false;

  // The URL parser normalizes decimal/octal/hex shorthand to dotted decimal, so compare
  // against the raw host: any IPv4 not written in canonical dotted-decimal is rejected.
  const address = parseCanonicalIpv4(host);
  if (address !== null) {
    if (rawHostOf(rawUrl) !== hostname) return false;
    return !isRejectedIpv4(address);
  }
  // Remaining all-numeric / 0x labelled hosts are shorthand or malformed IPv4 forms.
  if (/^(0x[0-9a-f]*|\d+)(\.(0x[0-9a-f]*|\d+))*$/i.test(host)) return false;
  return true;
}
