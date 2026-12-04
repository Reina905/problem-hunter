/**
 * Anonymous_Cookie helpers (Requirements 9.1, 38.8, 38.9).
 * Attributes: HttpOnly, Secure, SameSite=Strict, Path=/api/ph, no Domain.
 */
export const ANONYMOUS_COOKIE_NAME = "ph_anon";
export const ANONYMOUS_COOKIE_PATH = "/api/ph";

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

/** Reads the credential from the `Cookie` header by exact name; null if absent or malformed. */
export function readAnonymousCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== ANONYMOUS_COOKIE_NAME) continue;
    const value = part.slice(separator + 1).trim();
    return CREDENTIAL_PATTERN.test(value) ? value : null;
  }
  return null;
}

/**
 * `Set-Cookie` value for the credential, or null when the credential has another
 * shape or the credential is already expired (the proxy then answers 502, no cookie).
 */
export function setCookieHeader(credential: string, expiresAt: Date, nowMs: number): string | null {
  if (!CREDENTIAL_PATTERN.test(credential)) return null;
  const expiresMs = expiresAt.getTime();
  if (!Number.isFinite(expiresMs)) return null;
  const maxAge = Math.floor((expiresMs - nowMs) / 1000);
  if (maxAge <= 0) return null;
  return (
    `${ANONYMOUS_COOKIE_NAME}=${credential}; Path=${ANONYMOUS_COOKIE_PATH}; ` +
    `Expires=${expiresAt.toUTCString()}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`
  );
}

/** Expired `Set-Cookie` that repeats the same Path, Secure, HttpOnly, and SameSite attributes. */
export function clearCookieHeader(): string {
  return (
    `${ANONYMOUS_COOKIE_NAME}=; Path=${ANONYMOUS_COOKIE_PATH}; ` +
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; Secure; SameSite=Strict"
  );
}
