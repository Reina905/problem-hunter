/**
 * URL_Canonicalizer (Requirement 13). Pure: no I/O, no redirects, no DNS (D18).
 * Conservative on purpose: a wrong merge hides a source, a missed merge only
 * costs one extra extraction. `www.` is kept, reserved characters stay encoded,
 * and path and query letter case is preserved.
 */

export type CanonicalizeResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: "NOT_HTTP" | "TOO_LONG" | "HAS_CREDENTIALS" };

/**
 * The core tsconfig has no DOM or Deno lib (`types: []`), so the WHATWG `URL` global
 * is declared here with only the members used. Deno and Node provide it at runtime.
 */
interface ParsedUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
}
declare const URL: new (input: string) => ParsedUrl;

const MAX_URL_LENGTH = 2048;
const TRACKING_PREFIXES = ["utm_"] as const;
const TRACKING_EXACT: ReadonlySet<string> = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref_src",
]);

/** Uppercases the hex digits of every `%xx` escape. Never decodes anything. */
function upperCasePercentEncoding(component: string): string {
  return component.replace(/%[0-9a-fA-F]{2}/g, (escape) => escape.toUpperCase());
}

/** Decodes a parameter name for the tracking check only; falls back to the raw name. */
function decodeName(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, " "));
  } catch {
    return name;
  }
}

function isTrackingParameter(name: string): boolean {
  const decoded = decodeName(name);
  return (
    TRACKING_EXACT.has(decoded) || TRACKING_PREFIXES.some((prefix) => decoded.startsWith(prefix))
  );
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

interface QueryParameter {
  readonly name: string;
  readonly value: string;
  readonly text: string;
}

function canonicalQuery(rawSearch: string): string {
  const parameters: QueryParameter[] = [];
  for (const segment of rawSearch.replace(/^\?/, "").split("&")) {
    if (segment === "") continue;
    const text = upperCasePercentEncoding(segment);
    const separator = text.indexOf("=");
    const name = separator === -1 ? text : text.slice(0, separator);
    const value = separator === -1 ? "" : text.slice(separator + 1);
    if (isTrackingParameter(name)) continue;
    parameters.push({ name, value, text });
  }
  parameters.sort(
    (a, b) =>
      compareCodeUnits(a.name, b.name) ||
      compareCodeUnits(a.value, b.value) ||
      compareCodeUnits(a.text, b.text),
  );
  return parameters.length === 0
    ? ""
    : `?${parameters.map((parameter) => parameter.text).join("&")}`;
}

/**
 * Returns the canonical form of an absolute http(s) URL, or the reason it was rejected.
 * The WHATWG parser lowercases scheme and host, drops default ports and fragments,
 * and resolves dot segments; the rest of the rules are applied explicitly.
 */
export function canonicalizeUrl(raw: string): CanonicalizeResult {
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: "TOO_LONG" };

  let parsed: ParsedUrl;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "NOT_HTTP" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return { ok: false, reason: "NOT_HTTP" };
  if (parsed.username !== "" || parsed.password !== "")
    return { ok: false, reason: "HAS_CREDENTIALS" };

  let path = upperCasePercentEncoding(parsed.pathname);
  // Strip every trailing slash so canonicalization is idempotent for any input.
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";

  const port = parsed.port === "" ? "" : `:${parsed.port}`;
  const url = `${parsed.protocol}//${parsed.hostname}${port}${path}${canonicalQuery(parsed.search)}`;
  return url.length > MAX_URL_LENGTH ? { ok: false, reason: "TOO_LONG" } : { ok: true, url };
}
