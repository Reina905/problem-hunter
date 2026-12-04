/**
 * Same-origin check of the Credential_Proxy (Requirement 38.11).
 * `Sec-Fetch-Site` is the primary check, `Origin` the fallback. The Web_App origin
 * is the origin of the request URL, so no environment variable is needed.
 */
export function checkSameOrigin(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite === "same-origin";

  const origin = request.headers.get("origin");
  if (origin === null) return false;

  let requestOrigin: string;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }
  // Exact comparison of scheme, host, and port.
  return origin === requestOrigin;
}
