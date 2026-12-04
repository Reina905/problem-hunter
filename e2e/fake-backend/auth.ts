/**
 * Minimal Supabase Auth subset of the Fake_Backend (Decision D15, DD19):
 * `signup`, `token` (password and refresh grants), `user`, and `logout` under `/auth/v1/`.
 * Users live in memory. Sign-up confirms at once and returns a session, so a journey can
 * register and save in one pass, unless confirmation is switched on (`setConfirmationRequired`):
 * then sign-up returns no session and `confirm` yields the PKCE code of the emailed link. Access tokens are unsigned-in-spirit JWTs with a fixed fake
 * secret: the browser client can decode them, and nothing real can be derived from them.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export interface HttpResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array | null;
}

export interface AuthUser {
  readonly id: string;
  readonly email: string;
}

interface StoredUser extends AuthUser {
  readonly password: string;
  readonly createdAt: string;
  /** False while an email confirmation is outstanding. */
  confirmed: boolean;
  /** PKCE challenge sent at sign-up, checked when the confirmation code is exchanged. */
  readonly codeChallenge: string | null;
}

const FAKE_JWT_SECRET = "e2e-fake-jwt-secret-not-a-real-key";
export const ACCESS_TOKEN_TTL_SECONDS = 3600;
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,128}\.[^\s@]{2,24}$/;
export const MIN_PASSWORD_LENGTH = 6;

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function sign(unsigned: string): string {
  return createHmac("sha256", FAKE_JWT_SECRET).update(unsigned).digest("base64url");
}

function json(status: number, body: unknown): HttpResult {
  return {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  };
}

function authError(status: number, errorCode: string, message: string): HttpResult {
  return json(status, { code: status, error_code: errorCode, msg: message });
}

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface Auth {
  /** The user behind a valid, unexpired, unrevoked access token, or null. */
  userFromToken(token: string): AuthUser | null;
  /** Answers a request under `/auth/v1/`, or null when the path is not an Auth endpoint. */
  handle(request: {
    readonly method: string;
    readonly path: string;
    readonly query: URLSearchParams;
    readonly authorization: string | null;
    readonly body: string;
  }): HttpResult | null;
  /** When true, sign-up leaves the user unconfirmed and returns no session. */
  setConfirmationRequired(required: boolean): void;
  /** Marks the user confirmed and returns the one-time code of the confirmation link, or null. */
  confirm(email: string): string | null;
  reset(): void;
}

export function createAuth(now: () => number): Auth {
  const users = new Map<string, StoredUser>();
  const refreshTokens = new Map<string, string>();
  const revokedAccessTokens = new Set<string>();
  /** One-time confirmation codes (PKCE auth codes) and the user each one signs in. */
  const authCodes = new Map<string, string>();
  let confirmationRequired = false;

  function issueSession(user: StoredUser): HttpResult {
    const issuedAt = Math.floor(now() / 1000);
    const expiresAt = issuedAt + ACCESS_TOKEN_TTL_SECONDS;
    const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = base64Url(
      JSON.stringify({
        aud: "authenticated",
        role: "authenticated",
        sub: user.id,
        email: user.email,
        iat: issuedAt,
        exp: expiresAt,
        session_id: randomUUID(),
      }),
    );
    const accessToken = `${header}.${payload}.${sign(`${header}.${payload}`)}`;
    const refreshToken = randomUUID().replace(/-/g, "");
    refreshTokens.set(refreshToken, user.id);
    return json(200, {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      expires_at: expiresAt,
      refresh_token: refreshToken,
      user: userBody(user),
    });
  }

  function userBody(user: StoredUser): Record<string, unknown> {
    return {
      id: user.id,
      aud: "authenticated",
      role: "authenticated",
      email: user.email,
      ...(user.confirmed
        ? {
            email_confirmed_at: user.createdAt,
            confirmed_at: user.createdAt,
            last_sign_in_at: user.createdAt,
          }
        : { confirmation_sent_at: user.createdAt }),
      phone: "",
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: {},
      identities: [],
      created_at: user.createdAt,
      updated_at: user.createdAt,
    };
  }

  function userFromToken(token: string): AuthUser | null {
    if (revokedAccessTokens.has(token)) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts as [string, string, string];
    const expected = Buffer.from(sign(`${header}.${payload}`));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    let claims: Record<string, unknown> | null;
    try {
      claims = parseObject(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (claims === null || typeof claims.exp !== "number" || claims.exp * 1000 <= now())
      return null;
    const user = typeof claims.sub === "string" ? users.get(claims.sub) : undefined;
    return user === undefined ? null : { id: user.id, email: user.email };
  }

  function signUp(body: Record<string, unknown>): HttpResult {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL_PATTERN.test(email)) {
      return authError(
        422,
        "validation_failed",
        "Unable to validate email address: invalid format",
      );
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return authError(
        422,
        "weak_password",
        `Password should be at least ${MIN_PASSWORD_LENGTH} characters.`,
      );
    }
    if ([...users.values()].some((user) => user.email === email)) {
      return authError(422, "user_already_exists", "User already registered");
    }
    const user: StoredUser = {
      id: randomUUID(),
      email,
      password,
      createdAt: new Date(now()).toISOString(),
      confirmed: !confirmationRequired,
      codeChallenge: typeof body.code_challenge === "string" ? body.code_challenge : null,
    };
    users.set(user.id, user);
    return user.confirmed ? issueSession(user) : json(200, userBody(user));
  }

  function exchangeCode(body: Record<string, unknown>): HttpResult {
    const code = typeof body.auth_code === "string" ? body.auth_code : "";
    const userId = authCodes.get(code);
    const user = userId === undefined ? undefined : users.get(userId);
    if (user === undefined) {
      return authError(400, "validation_failed", "invalid flow state, no valid flow state found");
    }
    const verifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (user.codeChallenge !== null && challenge !== user.codeChallenge) {
      return authError(
        400,
        "validation_failed",
        "code challenge does not match previously saved code verifier",
      );
    }
    authCodes.delete(code);
    return issueSession(user);
  }

  function token(grant: string | null, body: Record<string, unknown>): HttpResult {
    if (grant === "password") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const user = [...users.values()].find((item) => item.email === email);
      if (user === undefined || user.password !== body.password) {
        return authError(400, "invalid_credentials", "Invalid login credentials");
      }
      if (!user.confirmed) return authError(400, "email_not_confirmed", "Email not confirmed");
      return issueSession(user);
    }
    if (grant === "pkce") return exchangeCode(body);
    if (grant === "refresh_token") {
      const userId =
        typeof body.refresh_token === "string" ? refreshTokens.get(body.refresh_token) : undefined;
      const user = userId === undefined ? undefined : users.get(userId);
      if (user === undefined) {
        return authError(400, "refresh_token_not_found", "Invalid Refresh Token");
      }
      return issueSession(user);
    }
    return authError(400, "validation_failed", "Unsupported grant_type");
  }

  function bearer(authorization: string | null): string | null {
    const match = authorization === null ? null : /^Bearer (\S{1,4096})$/.exec(authorization);
    return match?.[1] ?? null;
  }

  return {
    userFromToken,
    setConfirmationRequired(required) {
      confirmationRequired = required;
    },
    confirm(email) {
      const user = [...users.values()].find((item) => item.email === email.trim().toLowerCase());
      if (user === undefined) return null;
      user.confirmed = true;
      const code = randomUUID();
      authCodes.set(code, user.id);
      return code;
    },
    reset() {
      users.clear();
      refreshTokens.clear();
      revokedAccessTokens.clear();
      authCodes.clear();
      confirmationRequired = false;
    },
    handle(request) {
      if (!request.path.startsWith("/auth/v1/")) return null;
      const endpoint = request.path.slice("/auth/v1/".length);
      const body = parseObject(request.body) ?? {};
      switch (endpoint) {
        case "signup":
          return request.method === "POST"
            ? signUp(body)
            : authError(405, "method_not_allowed", "Method not allowed");
        case "token":
          return request.method === "POST"
            ? token(request.query.get("grant_type"), body)
            : authError(405, "method_not_allowed", "Method not allowed");
        case "user": {
          const accessToken = bearer(request.authorization);
          const user = accessToken === null ? null : userFromToken(accessToken);
          const stored = user === null ? undefined : users.get(user.id);
          return stored === undefined
            ? authError(401, "bad_jwt", "invalid JWT")
            : json(200, userBody(stored));
        }
        case "logout": {
          const accessToken = bearer(request.authorization);
          if (accessToken !== null) revokedAccessTokens.add(accessToken);
          return { status: 204, headers: { "Cache-Control": "no-store" }, body: null };
        }
        default:
          return authError(404, "not_found", "Path not found");
      }
    },
  };
}
