import { describe, expect, it } from "vitest";
import {
  SOURCE_CATALOG,
  hostMatchesDomain,
  isGithubIssueOrDiscussionPath,
  isUrlInSourceType,
  type SearchableSourceType,
} from "./source-catalog.ts";

const ISSUE_PATH = "/o/r/issues/1";

const restricted = (Object.keys(SOURCE_CATALOG) as SearchableSourceType[]).filter(
  (type) => SOURCE_CATALOG[type].domains.length > 0,
);

/** Path that lets only the host decide: an issue path satisfies developer_issues' path rule. */
const pathFor = (type: SearchableSourceType): string =>
  type === "developer_issues" ? ISSUE_PATH : "/";

// Feature: provider-integration, Property 16: Source_Catalog host matching accepts the exact domain and true subdomains only
describe("Source_Catalog host matching", () => {
  for (const type of restricted) {
    for (const domain of SOURCE_CATALOG[type].domains) {
      const path = pathFor(type);
      const accepts = (url: string): boolean => isUrlInSourceType(new URL(url), type);

      describe(`${type}: ${domain}`, () => {
        it("accepts the exact domain, www., deeper subdomains and uppercase hostnames", () => {
          expect(accepts(`https://${domain}${path}`)).toBe(true);
          expect(accepts(`https://www.${domain}${path}`)).toBe(true);
          expect(accepts(`https://a.b.${domain}${path}`)).toBe(true);
          expect(accepts(`https://${domain.toUpperCase()}${path}`)).toBe(true);
          expect(hostMatchesDomain(domain.toUpperCase(), domain)).toBe(true);
        });

        it("rejects suffix and prefix lookalikes", () => {
          expect(accepts(`https://evil${domain}${path}`)).toBe(false);
          expect(accepts(`https://${domain}.evil.io${path}`)).toBe(false);
        });

        it("rejects the domain only in user info, path, query or fragment", () => {
          expect(accepts(`https://${domain}@evil.io${path}`)).toBe(false);
          expect(accepts(`https://evil.io/${domain}${path}`)).toBe(false);
          expect(accepts(`https://evil.io${path}?u=${domain}`)).toBe(false);
          expect(accepts(`https://evil.io${path}#${domain}`)).toBe(false);
        });

        it("rejects a trailing-period hostname", () => {
          const url = new URL(`https://${domain}.${path}`);
          expect(url.hostname.endsWith(".")).toBe(true);
          expect(isUrlInSourceType(url, type)).toBe(false);
          expect(hostMatchesDomain(url.hostname, domain)).toBe(false);
        });

        it("rejects non-http schemes on a matching host", () => {
          expect(accepts(`ftp://${domain}${path}`)).toBe(false);
          expect(accepts(`javascript://${domain}/%0aalert(1)`)).toBe(false);
        });
      });
    }
  }
});

describe("web source type", () => {
  it("accepts every http and https URL regardless of host", () => {
    for (const url of [
      "http://example.com/",
      "https://evil.io/x?y=1",
      "https://reddit.com@evil.io/",
    ]) {
      expect(isUrlInSourceType(new URL(url), "web")).toBe(true);
    }
  });

  it("rejects other schemes", () => {
    for (const url of [
      "ftp://example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/plain,hi",
    ]) {
      expect(isUrlInSourceType(new URL(url), "web")).toBe(false);
    }
  });
});

describe("developer_issues path rule", () => {
  const accepts = (url: string): boolean => isUrlInSourceType(new URL(url), "developer_issues");

  it("rejects repo root, README and other github.com paths", () => {
    expect(accepts("https://github.com/o/r")).toBe(false);
    expect(accepts("https://github.com/o/r/blob/main/README.md")).toBe(false);
    expect(accepts("https://github.com/o/r/pulls/1")).toBe(false);
    expect(accepts("https://github.com/")).toBe(false);
  });

  it("accepts /issues/ and /discussions/ paths", () => {
    expect(accepts("https://github.com/o/r/issues/12")).toBe(true);
    expect(accepts("https://github.com/o/r/discussions/3")).toBe(true);
    expect(isGithubIssueOrDiscussionPath(new URL("https://github.com/o/r/issues/1"))).toBe(true);
  });

  it("does not let a path or query on another host satisfy the host check", () => {
    expect(accepts("https://evil.io/github.com/o/r/issues/1")).toBe(false);
  });
});

describe("SOURCE_CATALOG contents", () => {
  it("lists the Requirement 2.2 domains", () => {
    expect(SOURCE_CATALOG.community.domains).toEqual([
      "reddit.com",
      "quora.com",
      "indiehackers.com",
    ]);
    expect(SOURCE_CATALOG.tech_community.domains).toEqual([
      "news.ycombinator.com",
      "lobste.rs",
      "stackoverflow.com",
    ]);
    expect(SOURCE_CATALOG.developer_issues.domains).toEqual(["github.com"]);
    expect(SOURCE_CATALOG.reviews.domains).toEqual([
      "g2.com",
      "capterra.com",
      "producthunt.com",
      "trustpilot.com",
      "apps.apple.com",
      "play.google.com",
    ]);
    expect(SOURCE_CATALOG.web.domains).toEqual([]);
    expect(Object.keys(SOURCE_CATALOG).sort()).toEqual([
      "community",
      "developer_issues",
      "reviews",
      "tech_community",
      "web",
    ]);
  });

  it("is frozen at every level", () => {
    expect(Object.isFrozen(SOURCE_CATALOG)).toBe(true);
    for (const entry of Object.values(SOURCE_CATALOG)) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.domains)).toBe(true);
    }
  });
});
