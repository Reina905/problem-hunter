/**
 * Database_Target_Classifier.
 *
 * Database tests run only when the target is positively classified as
 * `local` or `isolated`. Anything else must be refused. Checks are ordered
 * conservatively: hosted Supabase hosts are matched first so a hostname that
 * merely contains "test" can never be treated as isolated.
 */
export type DbTarget = "local" | "isolated" | "hosted" | "unrecognized";

const SUPPORTED_PROTOCOLS = new Set(["postgres:", "postgresql:"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const ISOLATED_LABELS = new Set(["test", "isolated"]);

function isHostedHost(host: string): boolean {
  return (
    host === "supabase.co" ||
    host === "supabase.com" ||
    host.endsWith(".supabase.co") ||
    host.endsWith(".supabase.com")
  );
}

export function classifyDatabaseUrl(url: string | undefined): DbTarget {
  if (!url || url.trim() === "") return "unrecognized";

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "unrecognized";
  }

  if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) return "unrecognized";

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return "unrecognized";

  if (isHostedHost(host)) return "hosted";
  if (LOCAL_HOSTS.has(host)) return "local";

  // Explicit rule: a hostname label (split on "." or "-") equal to
  // "test" or "isolated", e.g. `db.test.internal` or `pg-test.internal`.
  const labels = host.split(/[.-]/);
  if (labels.some((label) => ISOLATED_LABELS.has(label))) return "isolated";

  return "unrecognized";
}
