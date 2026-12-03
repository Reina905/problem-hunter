import type { SourceType } from "@problem-hunter/contracts";

/** Source types a search can target: every Source_Type except the World Bank-only one. */
export type SearchableSourceType = Exclude<SourceType, "official_statistics">;

export interface SourceCatalogEntry {
  readonly domains: readonly string[];
  readonly pathRule?: (url: URL) => boolean;
}

/** Req 2.10, 10.8: a GitHub URL qualifies only when its path has an /issues/ or /discussions/ segment. */
export function isGithubIssueOrDiscussionPath(url: URL): boolean {
  return /\/(issues|discussions)\//.test(url.pathname);
}

/** Frozen, read-only Source_Catalog. An empty domain list means no restriction (Req 2.3). */
export const SOURCE_CATALOG: Readonly<Record<SearchableSourceType, SourceCatalogEntry>> =
  Object.freeze({
    community: Object.freeze({
      domains: Object.freeze(["reddit.com", "quora.com", "indiehackers.com"]),
    }),
    tech_community: Object.freeze({
      domains: Object.freeze(["news.ycombinator.com", "lobste.rs", "stackoverflow.com"]),
    }),
    developer_issues: Object.freeze({
      domains: Object.freeze(["github.com"]),
      pathRule: isGithubIssueOrDiscussionPath,
    }),
    reviews: Object.freeze({
      domains: Object.freeze([
        "g2.com",
        "capterra.com",
        "producthunt.com",
        "trustpilot.com",
        "apps.apple.com",
        "play.google.com",
      ]),
    }),
    web: Object.freeze({ domains: Object.freeze([]) }),
  });

/**
 * Req 2.11, 2.12, D18: a host matches a catalog domain when it equals the domain or is a
 * true subdomain. Takes a hostname already parsed by `new URL(...)`, never a raw URL string,
 * so `reddit.com@evil.io` userinfo tricks, path text, and lookalikes such as `evilreddit.com`
 * or `reddit.com.evil.io` do not match. Fails closed: a trailing-period hostname never matches.
 */
export function hostMatchesDomain(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase();
  if (host.endsWith(".")) return false;
  return host === domain || host.endsWith(`.${domain}`);
}

/** True when the URL has an http(s) scheme, a matching host (if the list is non-empty), and passes the path rule (if any). */
export function isUrlInSourceType(url: URL, sourceType: SearchableSourceType): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const entry = SOURCE_CATALOG[sourceType];
  const hostAllowed =
    entry.domains.length === 0 ||
    entry.domains.some((domain) => hostMatchesDomain(url.hostname, domain));
  return hostAllowed && (entry.pathRule === undefined || entry.pathRule(url));
}
