import type { Page, Request } from "@playwright/test";

export interface NetworkAuditOptions {
  /** Origins the page may contact: the Web_App and the Fake_Backend (Requirement 32.3). */
  readonly allowedOrigins: readonly string[];
}

export interface NetworkViolation {
  readonly url: string;
  readonly resourceType: string;
  readonly reason: "foreign-origin" | "functions-v1";
}

export interface NetworkAudit {
  /** Every request URL seen so far, in order. */
  readonly requests: () => readonly string[];
  readonly violations: () => readonly NetworkViolation[];
  /** Throws listing every violation; call at the end of a journey. */
  readonly assertClean: () => void;
}

// Schemes that never leave the browser.
const LOCAL_SCHEMES = new Set(["data:", "blob:", "about:"]);

function normalizeOrigin(origin: string): string {
  return new URL(origin).origin;
}

/** Classifies one request URL; returns null when it is allowed. */
export function classifyRequest(
  url: string,
  resourceType: string,
  allowedOrigins: readonly string[],
): NetworkViolation | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, resourceType, reason: "foreign-origin" };
  }
  if (LOCAL_SCHEMES.has(parsed.protocol)) return null;
  if (parsed.pathname.includes("/functions/v1/")) {
    return { url, resourceType, reason: "functions-v1" };
  }
  const allowed = allowedOrigins.map(normalizeOrigin);
  // Any non-allowed origin covers third-party scripts, fonts, images, and stylesheets.
  if (!allowed.includes(parsed.origin)) {
    return { url, resourceType, reason: "foreign-origin" };
  }
  return null;
}

/** Starts recording every request the page makes. Call before the first navigation. */
export function startNetworkAudit(page: Page, options: NetworkAuditOptions): NetworkAudit {
  const seen: string[] = [];
  const found: NetworkViolation[] = [];

  page.on("request", (request: Request) => {
    const url = request.url();
    seen.push(url);
    const violation = classifyRequest(url, request.resourceType(), options.allowedOrigins);
    if (violation) found.push(violation);
  });

  return {
    requests: () => seen,
    violations: () => found,
    assertClean: () => {
      if (found.length === 0) return;
      const lines = found.map((v) => `${v.reason} (${v.resourceType}): ${v.url}`);
      throw new Error(`Network audit found ${found.length} violation(s):\n${lines.join("\n")}`);
    },
  };
}
